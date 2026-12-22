// Sales reports: the step 13 Workflow, now also exposed as a standard MCP task (the Tasks extension,
// io.modelcontextprotocol/tasks). A client that supports Tasks calls generate_sales_report and gets a
// task back at once; it then polls tasks/get, answers questions with tasks/update and can tasks/cancel.
// A client without Tasks support uses start_sales_report and get_report_status, as in step 13.
//
// The task ID IS the Workflow instance ID and the report_id of the row in Neon (the durable task store).
// Every task method finds the task through forTenant, so a task ID from another company is "not found".
import { env } from "cloudflare:workers";
import type { CallToolResult, McpServer, ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { companyUsage, planAllowsBulkWork, planOf, REPORT_COST_PER_YEAR } from "./billing";
import { requireConfirmation } from "./confirm";
import { forTenant } from "./db";
import { span } from "./observe";
import type { Report, ReportParams, SizeAnswer } from "./report-workflow";
import { envelopeOf, type TenantContext } from "./tenant";
import { widgetMeta } from "./widgets";

export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";
const TASK_TTL_MS = 7 * 24 * 60 * 60 * 1000; // a week, the same as the approval timeout
const POLL_MS = 3000;

function problem(text: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text }] };
}

type PendingInput = { key: string; message: string; orders: number };
type ReportRow = {
  report_id: string;
  user_id: string;
  year: number;
  to_year: number;
  status: string;
  report: Report | null;
  refused_reason: string | null;
  pending_input: PendingInput | null;
  created_at: string;
  updated_at: string;
};

// A report of the caller's own company only. The same answer for one that doesn't exist and another company's.
async function findReport(ctx: TenantContext, reportId: string | undefined) {
  const { rows } = await forTenant(ctx, (client) =>
    client.query<ReportRow>(
      `SELECT report_id::text, user_id, year, to_year, status, report, refused_reason, pending_input,
         to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
         to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS updated_at
       FROM reports WHERE org_id = $1 AND ($2::uuid IS NULL OR report_id = $2::uuid) ORDER BY created_at DESC LIMIT 1`,
      [ctx.orgId, reportId ?? null],
    ),
  );
  return rows[0] ?? null;
}

// Records the report and starts its Workflow run, with the tenant envelope as params.
async function startReport(ctx: TenantContext, year: number, toYear: number) {
  const reportId = crypto.randomUUID();
  await forTenant(ctx, (client) =>
    client.query("INSERT INTO reports (org_id, report_id, user_id, year, to_year) VALUES ($1, $2, $3, $4, $5)", [ctx.orgId, reportId, ctx.userId, year, toYear]),
  );
  const params: ReportParams = { envelope: envelopeOf(ctx), reportId, year, toYear };
  await span("workflow.create:sales-report", ctx.requestId, () => env.SALES_REPORT.create({ id: reportId, params }));
  return reportId;
}

const rupees = (n: number) => `Rs ${Math.round(n).toLocaleString("en-PK")}`;

function summaryText(report: Report) {
  const years = report.toYear > report.year ? `${report.year}-${report.toYear}` : `${report.year}`;
  return [
    `Sales report ${years}: revenue ${rupees(report.revenue)} from ${report.orders} orders.`,
    `Top products: ${report.topProducts.map(([name, value]) => `${name} ${rupees(value)}`).join(", ")}`,
    `Top customers: ${report.topCustomers.map(([name, value]) => `${name} ${rupees(value)}`).join(", ")}`,
  ].join("\n");
}

const STEP_MESSAGES: Record<string, string> = {
  queued: "Starting.",
  reading: "Reading the orders.",
  computing: "Adding up the totals.",
  input_required: "Waiting for you to confirm the report's size.",
};

// The task as the Tasks extension describes it, worked out from the report row.
// Saved, waiting for approval, published or refused after approval all count as "completed": the
// task's job is to build the report; approving it is a separate step for an admin (approve_report).
function taskOf(row: ReportRow) {
  const base = { taskId: row.report_id, createdAt: row.created_at, lastUpdatedAt: row.updated_at, ttlMs: TASK_TTL_MS, pollIntervalMs: POLL_MS };
  if (row.status === "cancelled") return { ...base, status: "cancelled" as const, statusMessage: row.refused_reason ?? "Cancelled." };
  if (row.status === "failed") return { ...base, status: "failed" as const, statusMessage: row.refused_reason ?? "The report failed." };
  if (row.status === "refused" && !row.report) {
    return { ...base, status: "failed" as const, statusMessage: row.refused_reason ?? "Refused.", error: { code: -32603, message: row.refused_reason ?? "Refused." } };
  }
  if (row.report) {
    const after = row.status === "waiting_approval" ? " It now needs a company admin's approval (approve_report) to be published." : ` Status: ${row.status}.`;
    return {
      ...base,
      status: "completed" as const,
      statusMessage: `The report is ready.${after}`,
      result: { content: [{ type: "text", text: summaryText(row.report) + "\n" + after.trim() }], structuredContent: row.report as unknown as Record<string, unknown>, isError: false },
    };
  }
  if (row.status === "input_required" && row.pending_input) {
    return {
      ...base,
      status: "input_required" as const,
      statusMessage: row.pending_input.message,
      inputRequests: {
        [row.pending_input.key]: {
          method: "elicitation/create",
          params: {
            mode: "form",
            message: row.pending_input.message,
            requestedSchema: {
              type: "object",
              properties: { confirm: { type: "boolean", title: "Build the report", description: `About ${row.pending_input.orders} orders.` } },
              required: ["confirm"],
            },
          },
        },
      },
    };
  }
  return { ...base, status: "working" as const, statusMessage: STEP_MESSAGES[row.status] ?? "Working." };
}

// True when the client said, in this request's _meta, that it supports the Tasks extension.
function clientSupportsTasks(request: ServerContext) {
  // The SDK moves the request's "io.modelcontextprotocol/..." _meta keys into mcpReq.envelope.
  const envelope = request.mcpReq.envelope as Record<string, { extensions?: Record<string, unknown> } | undefined> | undefined;
  return Boolean(envelope?.["io.modelcontextprotocol/clientCapabilities"]?.extensions?.[TASKS_EXTENSION]);
}

// The JSON-RPC "invalid params" error the extension asks for when a task ID isn't found.
function notFound(taskId: string) {
  return Object.assign(new Error(`Task ${taskId} was not found.`), { code: -32602 });
}

const yearSchema = z.number().int().min(2000).max(2100);

export function registerReportTools(server: McpServer, ctx: TenantContext) {
  server.registerTool(
    "generate_sales_report",
    {
      title: "Generate a sales report",
      description:
        "Build the user's company's sales report for one year, or a range of up to 5 years, as a background task, and show its progress and then the report in a widget. It reads the orders, totals them by month, product and customer, and saves the report; a range over more than one year first asks the user to confirm the size. A company admin then approves it with approve_report to publish it.",
      inputSchema: z.object({
        year: yearSchema.optional().describe("The first (or only) year. Leave out for the current year."),
        to_year: yearSchema.optional().describe("The last year, for a range. Leave out for one year."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      _meta: widgetMeta("task-status"),
    },
    async ({ year, to_year }, request) => {
      const from = year ?? new Date().getUTCFullYear();
      const to = to_year ?? from;
      if (to < from || to - from >= 5) return problem("The range must run forward and cover at most 5 years, such as 2024 to 2026.");
      if (!(await planAllowsBulkWork(ctx.orgId))) return problem("Yearly reports are part of the Pro and Business plans. Check get_my_plan.");
      // Before a report that uses a large share of the plan, the user confirms the cost (step 20).
      // (The meter reserved the count; while this only asks, the count is given back.)
      const plan = await planOf(ctx.orgId);
      const cost = REPORT_COST_PER_YEAR * (to - from + 1);
      if (cost > plan.monthly_tool_calls * 0.02) {
        const used = await companyUsage(ctx.orgId).used();
        const asked = await requireConfirmation(ctx, request, "generate_sales_report", { year: from, to_year: to }, {
          summary: `This report covers ${to - from + 1} years and uses ${cost} of your ${plan.monthly_tool_calls} monthly tool calls (${used} used so far).`,
          word: "REPORT",
        });
        if (asked) return asked;
      }
      const reportId = await startReport(ctx, from, to);
      if (clientSupportsTasks(request)) {
        // The task is already durable (its row is saved and its run created), so tasks/get will find it.
        const row = (await findReport(ctx, reportId))!;
        return { resultType: "task", ...taskOf(row) } as unknown as CallToolResult;
      }
      // A client without Tasks support gets the step 13 behaviour: an ID to check with get_report_status.
      const text = `Started the sales report ${reportId}. Check on it with get_report_status.`;
      return { content: [{ type: "text", text }], structuredContent: { report_id: reportId, year: from, to_year: to } };
    },
  );

  server.registerTool(
    "start_sales_report",
    {
      title: "Start a yearly sales report",
      description:
        "Start building the user's company's sales report for one year, in the background, for clients without task support. Prefer generate_sales_report. Returns a report ID at once; check on it with get_report_status.",
      inputSchema: z.object({ year: yearSchema.optional().describe("The year to report on. Leave out for the current year.") }),
      outputSchema: z.object({ report_id: z.string(), year: z.number() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ year }) => {
      if (!(await planAllowsBulkWork(ctx.orgId))) return problem("Yearly reports are part of the Pro and Business plans. Check get_my_plan.");
      const reportYear = year ?? new Date().getUTCFullYear();
      const reportId = await startReport(ctx, reportYear, reportYear);
      const text = `Started the ${reportYear} sales report (${reportId}). Check on it with get_report_status.`;
      return { content: [{ type: "text", text }], structuredContent: { report_id: reportId, year: reportYear } };
    },
  );

  server.registerTool(
    "get_report_status",
    {
      title: "Get a sales report's status",
      description:
        "Show where one of the company's sales reports is: queued, reading, input_required, waiting_approval, published, refused, cancelled or failed, with any error, and a short summary once it has been computed. Leave report_id out for the latest report.",
      inputSchema: z.object({ report_id: z.uuid().optional().describe("The report's ID.") }),
      outputSchema: z.object({
        report_id: z.string(),
        year: z.number(),
        to_year: z.number(),
        status: z.string(),
        workflow: z.string(),
        error: z.string().nullable(),
        question: z.string().nullable(),
        summary: z.object({ revenue: z.number(), orders: z.number(), byMonth: z.record(z.string(), z.number()), topProducts: z.array(z.tuple([z.string(), z.number()])), topCustomers: z.array(z.tuple([z.string(), z.number()])) }).nullable(),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async ({ report_id }) => {
      const row = await findReport(ctx, report_id);
      if (!row) return problem(report_id ? `Report ${report_id} was not found.` : "Your company has no reports yet. Start one with generate_sales_report.");
      const instance = await env.SALES_REPORT.get(row.report_id).then((i) => i.status()).catch(() => null);
      const error = instance?.error?.message ?? (["refused", "cancelled"].includes(row.status) ? row.refused_reason : null);
      const summary = row.report
        ? { revenue: row.report.revenue, orders: row.report.orders, byMonth: row.report.byMonth, topProducts: row.report.topProducts, topCustomers: row.report.topCustomers }
        : null;
      const lines = [`Report ${row.report_id} (${row.year}${row.to_year > row.year ? `-${row.to_year}` : ""}): ${row.status}${error ? ` - ${error}` : ""}`];
      if (row.pending_input) lines.push(`Question for the user: ${row.pending_input.message} Ask the user, then send their answer with confirm_sales_report.`);
      if (row.report) lines.push(summaryText(row.report));
      if (row.status === "waiting_approval") lines.push("It needs a company admin to approve it with approve_report.");
      return {
        content: [{ type: "text", text: lines.join("\n") }],
        structuredContent: {
          report_id: row.report_id,
          year: row.year,
          to_year: row.to_year,
          status: row.status,
          workflow: instance?.status ?? "unknown",
          error: error ?? null,
          question: row.pending_input?.message ?? null,
          summary,
        },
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
      await (await env.SALES_REPORT.get(report_id)).sendEvent({ type: "approval", payload: { approverId: ctx.userId } });
      const text = `Approval sent for report ${report_id}. It will be published in a moment: check with get_report_status.`;
      return { content: [{ type: "text", text }], structuredContent: { report_id, sent: true } };
    },
  );

  // The plain fallback for a report's size question, for clients that show the question but can't answer
  // a task (tasks/update) themselves, and for clients without Tasks. Same rules as tasks/update.
  server.registerTool(
    "confirm_sales_report",
    {
      title: "Answer a sales report's size question",
      description:
        "Send the user's answer to a sales report that is waiting for them to confirm its size (status input_required, for example \"This report covers 2 years and 147 orders. Build it?\"). build true builds it, false cancels it. Only call it after the user answered the question in the chat; never answer it for them.",
      inputSchema: z.object({
        report_id: z.uuid().describe("The report that asked the question."),
        build: z.boolean().describe("true if the user said to build it, false if they said no."),
      }),
      outputSchema: z.object({ report_id: z.string(), build: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ report_id, build }) => {
      const row = await findReport(ctx, report_id);
      if (!row) return problem(`Report ${report_id} was not found.`);
      if (row.user_id !== ctx.userId) return problem("Only the person who started this report can answer its question.");
      if (row.status !== "input_required") return problem(`Report ${report_id} is ${row.status}, so it has no open question.`);
      const answer: SizeAnswer = { accept: build, userId: ctx.userId };
      await (await env.SALES_REPORT.get(report_id)).sendEvent({ type: "size-answer", payload: answer });
      const text = build
        ? `Sent: build report ${report_id}. Check on it with get_report_status.`
        : `Sent: don't build report ${report_id}. It will be cancelled.`;
      return { content: [{ type: "text", text }], structuredContent: { report_id, build } };
    },
  );

  // ---- The Tasks extension's three methods ----
  const taskIdParams = z.object({ taskId: z.string().max(100) }).loose();
  const low = server.server;

  // tasks/get: the task's current state, with its result once completed and its question when input_required.
  low.setRequestHandler("tasks/get" as never, { params: taskIdParams } as never, (async (params: { taskId: string }) => {
    const row = z.uuid().safeParse(params.taskId).success ? await findReport(ctx, params.taskId) : null;
    if (!row) throw notFound(params.taskId);
    return { resultType: "complete", ...taskOf(row) };
  }) as never);

  // tasks/update: the client's answers to the task's open questions.
  low.setRequestHandler(
    "tasks/update" as never,
    { params: taskIdParams } as never,
    (async (params: { taskId: string }, request: ServerContext) => {
      // The SDK lifts inputResponses out of the params (as for every multi-round-trip answer) into mcpReq.
      const inputResponses = (request.mcpReq.inputResponses ?? {}) as Record<string, { action?: string; content?: { confirm?: boolean } }>;
      const row = z.uuid().safeParse(params.taskId).success ? await findReport(ctx, params.taskId) : null;
      if (!row) throw notFound(params.taskId);
      // Only the person who started the task may answer it. (Membership was checked for this request
      // already; the Workflow checks it once more when the answer arrives.)
      if (row.user_id !== ctx.userId) throw Object.assign(new Error("Only the person who started this report can answer its question."), { code: -32602 });
      const key = row.pending_input?.key;
      const response = key ? inputResponses[key] : undefined;
      // Answers to questions that aren't open are ignored, as the extension asks.
      if (row.status === "input_required" && response) {
        const answer: SizeAnswer = { accept: response.action === "accept" && response.content?.confirm === true, userId: ctx.userId };
        await (await env.SALES_REPORT.get(row.report_id)).sendEvent({ type: "size-answer", payload: answer });
      }
      return { resultType: "complete" };
    }) as never,
  );

  // tasks/cancel: stops the Workflow run and marks the report cancelled.
  low.setRequestHandler("tasks/cancel" as never, { params: taskIdParams } as never, (async (params: { taskId: string }) => {
    const row = z.uuid().safeParse(params.taskId).success ? await findReport(ctx, params.taskId) : null;
    if (!row) throw notFound(params.taskId);
    if (!["cancelled", "published", "refused", "failed"].includes(row.status) && !row.report) {
      await (await env.SALES_REPORT.get(row.report_id)).terminate().catch(() => {});
      await forTenant(ctx, (client) =>
        client.query("UPDATE reports SET status = 'cancelled', pending_input = NULL, refused_reason = $3, updated_at = now() WHERE org_id = $1 AND report_id = $2", [
          ctx.orgId,
          row.report_id,
          "Cancelled by the user.",
        ]),
      );
    }
    return { resultType: "complete" };
  }) as never);

  low.registerCapabilities({ extensions: { [TASKS_EXTENSION]: {} } } as never);
}
