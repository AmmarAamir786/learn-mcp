// Tools that drive the generate_sales_report Workflow: start a run, check on it, approve it.
import { env } from "cloudflare:workers";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "./db";
import type { Report, ReportParams } from "./report-workflow";
import { envelopeOf, type TenantContext } from "./tenant";

function problem(text: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text }] };
}

type ReportRow = { report_id: string; year: number; status: string; report: Report | null; refused_reason: string | null; approved_by: string | null };

// A run of the caller's own company only. The same answer for a run that doesn't exist and another company's.
async function findReport(ctx: TenantContext, reportId: string | undefined) {
  const { rows } = await forTenant(ctx, (client) =>
    client.query<ReportRow>(
      `SELECT report_id::text, year, status, report, refused_reason, approved_by FROM reports
       WHERE org_id = $1 AND ($2::uuid IS NULL OR report_id = $2::uuid) ORDER BY created_at DESC LIMIT 1`,
      [ctx.orgId, reportId ?? null],
    ),
  );
  return rows[0] ?? null;
}

const rupees = (n: number) => `Rs ${Math.round(n).toLocaleString("en-PK")}`;

export function registerReportTools(server: McpServer, ctx: TenantContext) {
  server.registerTool(
    "start_sales_report",
    {
      title: "Start a yearly sales report",
      description:
        "Start building the user's company's sales report for one year, in the background. It reads the year's orders, totals them by month, product and customer, saves the report, then waits for a company admin to approve it with approve_report before it is published. Returns a report ID at once; check on it with get_report_status.",
      inputSchema: z.object({ year: z.number().int().min(2000).max(2100).optional().describe("The year to report on. Leave out for the current year.") }),
      outputSchema: z.object({ report_id: z.string(), year: z.number() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ year }) => {
      const reportYear = year ?? new Date().getUTCFullYear();
      const reportId = crypto.randomUUID();
      await forTenant(ctx, (client) =>
        client.query("INSERT INTO reports (org_id, report_id, user_id, year) VALUES ($1, $2, $3, $4)", [ctx.orgId, reportId, ctx.userId, reportYear]),
      );
      // The Workflow's params carry the tenant envelope; every step re-checks it before touching data.
      const params: ReportParams = { envelope: envelopeOf(ctx), reportId, year: reportYear };
      await env.SALES_REPORT.create({ id: reportId, params });
      const text = `Started the ${reportYear} sales report (${reportId}). Check on it with get_report_status.`;
      return { content: [{ type: "text", text }], structuredContent: { report_id: reportId, year: reportYear } };
    },
  );

  server.registerTool(
    "get_report_status",
    {
      title: "Get a sales report's status",
      description:
        "Show where one of the company's sales reports is: queued, reading, computing, saving, waiting_approval, published, refused or failed, with any error, and a short summary once it has been computed. Leave report_id out for the latest report.",
      inputSchema: z.object({ report_id: z.uuid().optional().describe("The ID start_sales_report returned.") }),
      outputSchema: z.object({
        report_id: z.string(),
        year: z.number(),
        status: z.string(),
        workflow: z.string(),
        error: z.string().nullable(),
        summary: z.object({ revenue: z.number(), orders: z.number(), byMonth: z.record(z.string(), z.number()), topProducts: z.array(z.tuple([z.string(), z.number()])), topCustomers: z.array(z.tuple([z.string(), z.number()])) }).nullable(),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async ({ report_id }) => {
      const row = await findReport(ctx, report_id);
      if (!row) return problem(report_id ? `Report ${report_id} was not found.` : "Your company has no reports yet. Start one with start_sales_report.");
      // The Workflow's own view: running, waiting, complete or errored, and any error message.
      const instance = await env.SALES_REPORT.get(row.report_id).then((i) => i.status()).catch(() => null);
      const error = instance?.error?.message ?? (row.status === "refused" ? row.refused_reason : null);
      const summary = row.report
        ? { revenue: row.report.revenue, orders: row.report.orders, byMonth: row.report.byMonth, topProducts: row.report.topProducts, topCustomers: row.report.topCustomers }
        : null;
      const lines = [`Report ${row.report_id} (${row.year}): ${row.status}${error ? ` - ${error}` : ""}`];
      if (summary) {
        lines.push(`Revenue ${rupees(summary.revenue)} from ${summary.orders} orders.`);
        lines.push(`Top products: ${summary.topProducts.map(([name, value]) => `${name} ${rupees(value)}`).join(", ")}`);
        lines.push(`Top customers: ${summary.topCustomers.map(([name, value]) => `${name} ${rupees(value)}`).join(", ")}`);
      }
      if (row.status === "waiting_approval") lines.push("It needs a company admin to approve it with approve_report.");
      return {
        content: [{ type: "text", text: lines.join("\n") }],
        structuredContent: { report_id: row.report_id, year: row.year, status: row.status, workflow: instance?.status ?? "unknown", error: error ?? null, summary },
      };
    },
  );

  server.registerTool(
    "approve_report",
    {
      title: "Approve a sales report",
      description: "Approve one of the company's sales reports that is waiting for approval, so it is published. Only company admins can. Only call it when the user clearly asked to approve it.",
      inputSchema: z.object({ report_id: z.uuid().describe("The report to approve.") }),
      outputSchema: z.object({ report_id: z.string(), sent: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ report_id }) => {
      if (ctx.role !== "admin") return problem("403 Forbidden: only company admins can approve reports. Ask an admin of your company.");
      const row = await findReport(ctx, report_id);
      if (!row) return problem(`Report ${report_id} was not found.`);
      if (row.status !== "waiting_approval") return problem(`Report ${report_id} is ${row.status}, not waiting for approval.`);
      // The run re-checks, right before publishing, that this approver is still an admin.
      await (await env.SALES_REPORT.get(report_id)).sendEvent({ type: "approval", payload: { approverId: ctx.userId } });
      const text = `Approval sent for report ${report_id}. It will be published in a moment: check with get_report_status.`;
      return { content: [{ type: "text", text }], structuredContent: { report_id, sent: true } };
    },
  );
}
