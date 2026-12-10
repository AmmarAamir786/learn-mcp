import { introspectWorkflowInstance } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, expect, test, vi } from "vitest";
import type { ReportParams } from "../src/report-workflow";
import { asOwner } from "./database";
import { callTool, companyOf, connect, giveDemoSales, userIdOf } from "./helpers";

let admin: string;
let member: string;
let orgId: string;
let adminId: string;
let memberId: string;

beforeAll(async () => {
  admin = (await connect("reports@example.com")).token;
  orgId = await companyOf("reports@example.com");
  adminId = (await userIdOf("reports@example.com"))!;
  await giveDemoSales(orgId);
  await connect("reports-member@example.com");
  memberId = (await userIdOf("reports-member@example.com"))!;
  await env.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)")
    .bind(crypto.randomUUID(), orgId, memberId, new Date().toISOString())
    .run();
  member = (await connect("reports-member@example.com", orgId)).token;
});

const run = async (token: string, name: string, args: Record<string, unknown> = {}) => (await callTool(token, name, args)).result;

function statusBecomes(token: string, reportId: string, wanted: string) {
  return vi.waitFor(
    async () => {
      const status = (await run(token, "get_report_status", { report_id: reportId })).structuredContent;
      if (status.status !== wanted) throw new Error(`still ${status.status}`);
      return status;
    },
    { timeout: 90_000, interval: 1000 },
  );
}

test("a report runs in steps, waits for an admin's approval, then is published", async () => {
  const { report_id } = (await run(member, "start_sales_report", { year: 2026 })).structuredContent;
  const waiting = await statusBecomes(member, report_id, "waiting_approval");

  const { rows } = await asOwner((client) =>
    client.query(
      `SELECT sum(i.quantity * i.unit_price)::float8 AS revenue, count(DISTINCT o.order_id)::int AS orders
       FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
       WHERE o.org_id = $1 AND extract(year FROM o.order_date) = 2026`,
      [orgId],
    ),
  );
  expect(waiting.summary.revenue).toBe(rows[0].revenue);
  expect(waiting.summary.orders).toBe(rows[0].orders);
  // The Workflow itself is paused on step.waitForEvent ("waiting" when deployed; the local runtime may say "running").
  expect(["waiting", "running"]).toContain(waiting.workflow);

  // A member can't approve. An admin can.
  expect((await run(member, "approve_report", { report_id })).content[0].text).toContain("403");
  expect((await run(admin, "approve_report", { report_id })).isError).toBeFalsy();
  const published = await statusBecomes(member, report_id, "published");
  expect(published.workflow).toBe("complete");
});

test("a run is refused when the approver is no longer an admin at publishing time", async () => {
  const { report_id } = (await run(member, "start_sales_report", { year: 2026 })).structuredContent;
  await statusBecomes(member, report_id, "waiting_approval");
  // An approval from someone who is only a member (as if they had been demoted after approving).
  await (await env.SALES_REPORT.get(report_id)).sendEvent({ type: "approval", payload: { approverId: memberId } });
  const refused = await statusBecomes(member, report_id, "refused");
  expect(refused.error).toContain("no longer an admin");
});

test("a failed step is retried on its own, and the run still finishes", async () => {
  const reportId = crypto.randomUUID();
  await asOwner(async (client) => {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    await client.query("INSERT INTO reports (org_id, report_id, user_id, year, to_year) VALUES ($1, $2, $3, 2026, 2026)", [orgId, reportId, adminId]);
    await client.query("COMMIT");
  });
  await using instance = await introspectWorkflowInstance(env.SALES_REPORT, reportId);
  await instance.modify(async (m) => {
    // The first page's read fails twice (as if the database were briefly down), then works.
    await m.mockStepError({ name: "read orders page 1" }, new Error("Database briefly unreachable"), 2);
    await m.disableRetryDelays();
    await m.mockEvent({ type: "approval", payload: { approverId: adminId } });
  });
  const params: ReportParams = { envelope: { orgId, userId: adminId, requestId: "test" }, reportId, year: 2026, toYear: 2026 };
  await env.SALES_REPORT.create({ id: reportId, params });
  await instance.waitForStatus("complete");
  expect(await instance.getOutput()).toEqual({ status: "published" });
});

test("another company can't see or approve the report", async () => {
  const other = (await connect("reports-other@example.com")).token;
  const { report_id } = (await run(admin, "get_report_status")).structuredContent;
  expect((await run(other, "get_report_status", { report_id })).content[0].text).toBe(`Report ${report_id} was not found.`);
  expect((await run(other, "approve_report", { report_id })).content[0].text).toBe(`Report ${report_id} was not found.`);
});
