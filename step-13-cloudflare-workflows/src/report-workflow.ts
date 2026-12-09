// The generate_sales_report Workflow: one durable job with named steps.
//
// Durable execution: Cloudflare saves each step's result. If the Worker restarts or a step fails,
// the run resumes from the last finished step instead of starting over, and a failed step is retried
// on its own (with backoff). step.waitForEvent pauses the run, for days if need be, without using
// any CPU, until the approval arrives or the timeout passes.
//
// Every step is safe to run twice (idempotent), because a retry may repeat a step whose result was
// never saved:
//   * reading steps only read;
//   * "compute totals" is a pure calculation of the pages it is given;
//   * saving and status updates are UPDATEs keyed by (company, report ID), which give the same row twice.
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { getRole } from "./auth";
import { forTenant, readTier } from "./db";
import type { TenantEnvelope } from "./tenant";

export type ReportParams = { envelope: TenantEnvelope; reportId: string; year: number };
export type Approval = { approverId: string };

type Line = { order_id: number; product_id: number; month: string; customer: string; product: string; revenue: number };
type Totals = Record<string, number>;
export type Report = { year: number; revenue: number; orders: number; byMonth: Totals; topProducts: [string, number][]; topCustomers: [string, number][] };

const PAGE = 500;
export const APPROVAL_TIMEOUT = "7 days";

// One page of the year's order lines, after the given (order, product) pair: keyset paging.
const PAGE_SQL = `
  SELECT o.order_id, i.product_id, to_char(o.order_date, 'YYYY-MM') AS month, c.name AS customer, p.name AS product,
    (i.quantity * i.unit_price)::float8 AS revenue
  FROM orders AS o
  JOIN customers AS c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
  JOIN order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id
  JOIN products AS p ON p.org_id = i.org_id AND p.product_id = i.product_id
  WHERE o.org_id = $1 AND extract(year FROM o.order_date) = $2 AND (o.order_id, i.product_id) > ($3, $4)
  ORDER BY o.order_id, i.product_id
  LIMIT ${PAGE}`;

function add(totals: Totals, key: string, value: number) {
  totals[key] = Math.round(((totals[key] ?? 0) + value) * 100) / 100;
}

export function computeReport(year: number, lines: Line[]): Report {
  const byMonth: Totals = {};
  const byProduct: Totals = {};
  const byCustomer: Totals = {};
  for (const line of lines) {
    add(byMonth, line.month, line.revenue);
    add(byProduct, line.product, line.revenue);
    add(byCustomer, line.customer, line.revenue);
  }
  const top = (totals: Totals) => Object.entries(totals).sort((a, b) => b[1] - a[1]).slice(0, 5);
  return {
    year,
    revenue: Math.round(lines.reduce((sum, line) => sum + line.revenue, 0) * 100) / 100,
    orders: new Set(lines.map((line) => line.order_id)).size,
    byMonth,
    topProducts: top(byProduct),
    topCustomers: top(byCustomer),
  };
}

export class GenerateSalesReport extends WorkflowEntrypoint<Env, ReportParams> {
  async run(event: WorkflowEvent<ReportParams>, step: WorkflowStep) {
    const { envelope, reportId, year } = event.payload;
    const tier = (await readTier(envelope.orgId)) ?? { tier: "shared" as const, database: "HYPERDRIVE" as const };
    const ctx = { orgId: envelope.orgId, database: tier.database };
    const setStatus = (status: string, extra = "", values: unknown[] = []) =>
      forTenant(ctx, (client) =>
        client.query(`UPDATE reports SET status = $3, updated_at = now()${extra} WHERE org_id = $1 AND report_id = $2`, [envelope.orgId, reportId, status, ...values]),
      );

    // 1. The starter must still be a member of the company (they may have been removed since).
    const allowed = await step.do("check the starter", async () => Boolean(await getRole(this.env.DB, envelope.userId, envelope.orgId)));
    if (!allowed) {
      await step.do("refuse", () => setStatus("refused", ", refused_reason = $4", ["The person who started the report is no longer a member of the company."]).then(() => null));
      return { status: "refused" };
    }

    // 2. Read the year's orders, one page per step, so a failure only repeats one page.
    await step.do("mark reading", () => setStatus("reading").then(() => null));
    const lines: Line[] = [];
    let after = { order: 0, product: 0 };
    for (let page = 1; ; page++) {
      const rows = await step.do(`read orders page ${page}`, { retries: { limit: 3, delay: "5 seconds", backoff: "exponential" } }, async () => {
        const { rows } = await forTenant(ctx, (client) => client.query<Line>(PAGE_SQL, [envelope.orgId, year, after.order, after.product]));
        return rows;
      });
      lines.push(...rows);
      if (rows.length < PAGE) break;
      const last = rows[rows.length - 1];
      after = { order: last.order_id, product: last.product_id };
    }

    // 3. Totals by month, product and customer.
    const report = await step.do("compute totals", async () => computeReport(year, lines));

    // 4. Save the finished report, waiting for approval.
    await step.do("save the report", () => setStatus("waiting_approval", ", report = $4", [JSON.stringify(report)]).then(() => null));

    // 5. Wait for an admin's approval. The run sleeps here, using no CPU, until approve_report sends the event.
    let approval: Approval;
    try {
      const received = await step.waitForEvent<Approval>("wait for approval", { type: "approval", timeout: APPROVAL_TIMEOUT });
      approval = received.payload;
    } catch {
      await step.do("expire", () => setStatus("refused", ", refused_reason = $4", [`No admin approved it within ${APPROVAL_TIMEOUT}.`]).then(() => null));
      return { status: "refused" };
    }

    // 6. Right before publishing, re-check both people in the database: authority at run time.
    const verdict = await step.do("re-check before publishing", async () => {
      const approverRole = await getRole(this.env.DB, approval.approverId, envelope.orgId);
      const starterRole = await getRole(this.env.DB, envelope.userId, envelope.orgId);
      if (approverRole !== "admin") return "The approver is no longer an admin of the company.";
      if (!starterRole) return "The person who started the report is no longer a member of the company.";
      return null;
    });
    if (verdict) {
      await step.do("refuse after approval", () => setStatus("refused", ", refused_reason = $4", [verdict]).then(() => null));
      return { status: "refused" };
    }

    // 7. Publish.
    await step.do("publish", () => setStatus("published", ", approved_by = $4, published_at = now()", [approval.approverId]).then(() => null));
    return { status: "published" };
  }
}
