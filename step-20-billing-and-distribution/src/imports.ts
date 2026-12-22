// Bulk order imports through Cloudflare Queues.
//
//   bulk_import_orders (tool) ──► queue learn-mcp-step-12-order-imports ──► consumer (this Worker) ──► Neon
//                                        │ after 3 failed tries
//                                        ▼
//                              queue learn-mcp-step-12-order-imports-dlq ──► dead-letter consumer: marks rows failed
//
// The tool only checks the CSV, records the import and sends batches of 50 rows; it answers at once
// with an import ID. The consumer does the slow part in the background. Delivery is "at least once":
// a message can arrive twice, so every write is keyed by (company, import, row number) and a row that
// already has a result is skipped.
import { env } from "cloudflare:workers";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getRole } from "./auth";
import { span } from "./observe";
import { forTenant, readTier } from "./db";
import { planAllowsBulkWork } from "./billing";
import { announce } from "./events";
import { checkOrder, createOrderIn } from "./sales";
import { envelopeOf, type TenantContext, type TenantEnvelope } from "./tenant";

export const IMPORT_LIMITS = { rows: 500, characters: 50_000, batch: 50 };
const HEADER = ["order_date", "customer", "product", "quantity"];

export type ImportRow = { row: number; cells: string[] };
export type ImportMessage = { envelope: TenantEnvelope; importId: string; rows: ImportRow[] };

function problem(text: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text }] };
}

// Splits one CSV line into cells. Handles "quoted, cells" and "" inside quotes.
export function csvCells(line: string) {
  const cells: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const character = line[i];
    if (quoted && character === '"' && line[i + 1] === '"') {
      cell += '"';
      i++;
    } else if (character === '"') quoted = !quoted;
    else if (character === "," && !quoted) {
      cells.push(cell.trim());
      cell = "";
    } else cell += character;
  }
  cells.push(cell.trim());
  return cells;
}

// One CSV row as an order, or the reason it can't be one. Checked again by the consumer, never trusted.
const rowSchema = z.object({
  order_date: z.iso.date(),
  customer: z.string().min(1).max(80),
  product: z.string().min(1).max(80),
  quantity: z.coerce.number().int().min(1).max(10_000),
});
export function parseRow(cells: string[]) {
  if (cells.length !== HEADER.length) return { error: `It has ${cells.length} cells, not ${HEADER.length}.` };
  const parsed = rowSchema.safeParse(Object.fromEntries(HEADER.map((name, i) => [name, cells[i]])));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { error: `${String(issue.path[0] ?? "row")}: ${issue.message}` };
  }
  return { order: parsed.data };
}

export function registerImportTools(server: McpServer, ctx: TenantContext) {
  server.registerTool(
    "bulk_import_orders",
    {
      title: "Import orders from CSV",
      description: `Import many orders at once from CSV text. The first line must be exactly: ${HEADER.join(",")}. Each later line is one order of one product, such as 2026-11-30,Zain Store,Cooking Oil 1L,5. At most ${IMPORT_LIMITS.rows} rows and ${IMPORT_LIMITS.characters} characters. The import runs in the background: this returns an import ID at once, and get_import_status reports progress and any rows that failed. Only call it when the user gave the CSV and asked to import it.`,
      inputSchema: z.object({ csv: z.string().min(1).max(IMPORT_LIMITS.characters).describe("The CSV text, header line first.") }),
      outputSchema: z.object({ import_id: z.string(), rows: z.number(), batches: z.number() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ csv }) => {
      if (!(await planAllowsBulkWork(ctx.orgId))) return problem("Bulk imports are part of the Pro and Business plans. Check get_my_plan, or add the orders one by one.");
      const lines = csv.replace(/\r\n/g, "\n").split("\n").filter((line) => line.trim());
      const header = csvCells(lines[0] ?? "").map((cell) => cell.toLowerCase());
      if (header.join(",") !== HEADER.join(",")) return problem(`The first line must be exactly "${HEADER.join(",")}". It was "${lines[0] ?? ""}".`);
      const rows: ImportRow[] = lines.slice(1).map((line, i) => ({ row: i + 1, cells: csvCells(line) }));
      if (!rows.length) return problem("The CSV has a header but no rows.");
      if (rows.length > IMPORT_LIMITS.rows) return problem(`The CSV has ${rows.length} rows; the most is ${IMPORT_LIMITS.rows}. Split it into smaller imports.`);

      const importId = crypto.randomUUID();
      await forTenant(ctx, (client) =>
        client.query("INSERT INTO imports (org_id, import_id, user_id, total_rows) VALUES ($1, $2, $3, $4)", [ctx.orgId, importId, ctx.userId, rows.length]),
      );
      // Every message carries the tenant envelope. The consumer checks it again before touching data.
      const messages: { body: ImportMessage }[] = [];
      for (let start = 0; start < rows.length; start += IMPORT_LIMITS.batch) {
        messages.push({ body: { envelope: envelopeOf(ctx), importId, rows: rows.slice(start, start + IMPORT_LIMITS.batch) } });
      }
      await span("queue.send:order-imports", ctx.requestId, () => env.ORDER_IMPORTS.sendBatch(messages));
      const text = `Import ${importId} started: ${rows.length} rows in ${messages.length} batches. Check on it with get_import_status.`;
      return { content: [{ type: "text", text }], structuredContent: { import_id: importId, rows: rows.length, batches: messages.length } };
    },
  );

  server.registerTool(
    "get_import_status",
    {
      title: "Get an import's status",
      description: "Show how one of the user's own imports is going: rows done, rows failed with their reasons (at most 10 shown), and whether it has finished or was refused. Leave import_id out for the user's latest import.",
      inputSchema: z.object({ import_id: z.uuid().optional().describe("The ID bulk_import_orders returned.") }),
      outputSchema: z.object({
        import_id: z.string(),
        status: z.string(),
        total: z.number(),
        done: z.number(),
        failed: z.number(),
        waiting: z.number(),
        failures: z.array(z.object({ row: z.number(), reason: z.string() })),
        refused_reason: z.string().nullable(),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async ({ import_id }) => {
      const status = await forTenant(ctx, async (client) => {
        // Only this user's own imports, in this company.
        const found = await client.query<{ import_id: string; status: string; total_rows: number; refused_reason: string | null }>(
          `SELECT import_id::text, status, total_rows, refused_reason FROM imports
           WHERE org_id = $1 AND user_id = $2 AND ($3::uuid IS NULL OR import_id = $3::uuid)
           ORDER BY created_at DESC LIMIT 1`,
          [ctx.orgId, ctx.userId, import_id ?? null],
        );
        const header = found.rows[0];
        if (!header) return null;
        const counts = await client.query<{ done: number; failed: number }>(
          "SELECT count(*) FILTER (WHERE ok)::int AS done, count(*) FILTER (WHERE NOT ok)::int AS failed FROM import_rows WHERE org_id = $1 AND import_id = $2",
          [ctx.orgId, header.import_id],
        );
        const failures = await client.query<{ row: number; reason: string }>(
          "SELECT row_number AS row, reason FROM import_rows WHERE org_id = $1 AND import_id = $2 AND NOT ok ORDER BY row_number LIMIT 10",
          [ctx.orgId, header.import_id],
        );
        const { done, failed } = counts.rows[0];
        return {
          import_id: header.import_id,
          status: header.status,
          total: header.total_rows,
          done,
          failed,
          waiting: header.status === "refused" ? 0 : header.total_rows - done - failed,
          failures: failures.rows,
          refused_reason: header.refused_reason,
        };
      });
      // The same words whether the import doesn't exist or is someone else's.
      if (!status) return problem(import_id ? `Import ${import_id} was not found.` : "You have no imports yet.");
      const more = status.failed > status.failures.length ? `\n(and ${status.failed - status.failures.length} more)` : "";
      const text = [
        `Import ${status.import_id}: ${status.status}${status.refused_reason ? ` (${status.refused_reason})` : ""}`,
        `${status.done} of ${status.total} rows imported, ${status.failed} failed, ${status.waiting} waiting.`,
        ...status.failures.map((f) => `- Row ${f.row}: ${f.reason}`),
      ].join("\n");
      return { content: [{ type: "text", text: text + more }], structuredContent: status };
    },
  );
}

// Marks an import finished once every row has a result. Safe to run any number of times.
const FINISH = `
  UPDATE imports SET status = 'finished', finished_at = now()
  WHERE org_id = $1 AND import_id = $2 AND status = 'running'
    AND total_rows <= (SELECT count(*) FROM import_rows WHERE org_id = $1 AND import_id = $2)`;

// The queue consumer: handles one message (up to 50 rows) for one company.
// Throwing means "try this message again later" (a temporary problem, such as the database being down).
// A bad row is NOT thrown: it is recorded as failed, because retrying would fail the same way.
export async function handleImportMessage(message: ImportMessage) {
  const { envelope, importId, rows } = message;
  // Authority at run time: the person may have been removed since they started the import.
  // Re-check their membership and role now, in the database, before touching any data.
  const role = await getRole(env.DB, envelope.userId, envelope.orgId);
  // Step 20: imports are a paid feature. A plan canceled while this waited in the queue stops it here.
  const planOk = await planAllowsBulkWork(envelope.orgId);
  const tier = (await readTier(envelope.orgId)) ?? { tier: "shared" as const, database: "HYPERDRIVE" as const };
  const ctx = { orgId: envelope.orgId, database: tier.database };

  await forTenant(ctx, async (client) => {
    // The import must belong to this company and to the person in the envelope.
    const { rows: found } = await client.query<{ status: string }>("SELECT status FROM imports WHERE org_id = $1 AND import_id = $2 AND user_id = $3", [
      envelope.orgId,
      importId,
      envelope.userId,
    ]);
    if (!found.length) throw new ImportRefused("The import doesn't belong to this company and person.");
    if (found[0].status !== "running") return;
    if (!role || !planOk) {
      const reason = !role
        ? "The person who started it is no longer a member of the company, so the rest was not imported."
        : "The company's plan no longer includes bulk imports, so the rest was not imported.";
      await client.query("UPDATE imports SET status = 'refused', refused_reason = $3, finished_at = now() WHERE org_id = $1 AND import_id = $2", [envelope.orgId, importId, reason]);
    }
  });
  if (!role || !planOk) return;

  for (const { row, cells } of rows) {
    // One transaction per row: the order and the row's result are saved together, or not at all.
    await forTenant(ctx, async (client) => {
      const done = await client.query("SELECT 1 FROM import_rows WHERE org_id = $1 AND import_id = $2 AND row_number = $3", [envelope.orgId, importId, row]);
      if (done.rows.length) return; // already handled by an earlier delivery of this message
      const parsed = parseRow(cells);
      let result: CallToolResult | null = "error" in parsed ? { isError: true, content: [{ type: "text", text: parsed.error ?? "" }] } : null;
      if (!result && "order" in parsed && parsed.order) {
        const input = { customer: parsed.order.customer, items: [{ product: parsed.order.product, quantity: parsed.order.quantity }], order_date: parsed.order.order_date };
        result = checkOrder(input) ?? (await createOrderIn(client, ctx, input));
      }
      const ok = !result?.isError;
      const reason = ok ? null : (result?.content?.[0] as { text?: string } | undefined)?.text?.slice(0, 300) ?? "Unknown problem.";
      const orderId = ok ? (result?.structuredContent as { order_id: number }).order_id : null;
      await client.query("INSERT INTO import_rows (org_id, import_id, row_number, ok, reason, order_id) VALUES ($1, $2, $3, $4, $5, $6)", [
        envelope.orgId,
        importId,
        row,
        ok,
        reason,
        orderId,
      ]);
    });
  }
  await forTenant(ctx, (client) => client.query(FINISH, [envelope.orgId, importId]));
  // Imported orders created events too (in their own transactions): publish them.
  await announce(envelope.orgId);
}

// For messages that failed every retry: record their rows as failed, so the import still finishes.
export async function handleDeadImportMessage(message: ImportMessage) {
  const { envelope, importId, rows } = message;
  const tier = (await readTier(envelope.orgId)) ?? { tier: "shared" as const, database: "HYPERDRIVE" as const };
  const ctx = { orgId: envelope.orgId, database: tier.database };
  await forTenant(ctx, async (client) => {
    for (const { row } of rows) {
      await client.query(
        `INSERT INTO import_rows (org_id, import_id, row_number, ok, reason) VALUES ($1, $2, $3, false, $4)
         ON CONFLICT DO NOTHING`,
        [envelope.orgId, importId, row, "This row could not be processed after several tries. Check it and import it again."],
      );
    }
    await client.query(FINISH, [envelope.orgId, importId]);
  });
}

// An envelope that doesn't match its import is never retried: it would fail the same way every time.
export class ImportRefused extends Error {}

export async function consumeImports(batch: MessageBatch<ImportMessage>) {
  for (const message of batch.messages) {
    try {
      if (batch.queue.endsWith("-dlq")) await handleDeadImportMessage(message.body);
      else await handleImportMessage(message.body);
      message.ack();
    } catch (error) {
      if (error instanceof ImportRefused) {
        console.error(JSON.stringify({ queue: batch.queue, error: "import_refused", requestId: message.body.envelope?.requestId }));
        message.ack();
      } else {
        // A temporary problem: try again later, with a growing delay.
        console.error(JSON.stringify({ queue: batch.queue, error: "import_retry", attempt: message.attempts, code: (error as { code?: string }).code }));
        message.retry({ delaySeconds: Math.min(60, 5 * message.attempts) });
      }
    }
  }
}
