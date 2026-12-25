// Stockroom Inventory's core tools: products and stock, suppliers, purchase orders and the dashboard.
// Every query runs inside forTenant(ctx): the caller's company only, from the verified token.
// Roles: "admin" is a MANAGER (products, suppliers, approving and cancelling orders); "member" is STAFF.
import { env } from "cloudflare:workers";
import type { CallToolResult, McpServer, ServerContext } from "@modelcontextprotocol/server";
import type { Client } from "pg";
import { z } from "zod";
import { confirmationTokenField, requireConfirmation } from "./confirm";
import { forTenant } from "./db";
import { span } from "./observe";
import type { PoParams } from "./po-workflow";
import {
  DASHBOARD_TOTALS,
  FIND_PRODUCT,
  FIND_SUPPLIER,
  GET_PO,
  LIST_POS,
  LIST_SUPPLIERS,
  LOCK_PRODUCTS,
  ON_HAND,
  PO_LINES,
  OPEN_POS_FOR_PRODUCTS,
  PRODUCT_MOVEMENTS,
  STOCK_LEVELS,
  TOP_SELLERS,
} from "./queries";
import { envelopeOf, type TenantContext } from "./tenant";
import { widgetMeta } from "./widgets";

const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const write = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const MANAGERS_ONLY = "403 Forbidden: only a manager (company admin) can do this. Ask a manager of your company.";

function problem(text: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text }] };
}

// Unexpected failures become a short, safe message; the log keeps only the tool name and an error code.
function safely<Args>(tool: string, work: (args: Args, request: ServerContext) => Promise<CallToolResult>) {
  return async (args: Args, request: ServerContext): Promise<CallToolResult> => {
    try {
      return await work(args, request);
    } catch (error) {
      console.error(JSON.stringify({ tool, error: "tool_failed", code: (error as { code?: string }).code ?? "unknown" }));
      return problem("Something went wrong on the server, so nothing was changed. Please try again in a moment.");
    }
  };
}

type StockRow = { product_id: number; sku: string; name: string; unit: string; reorder_level: number; reorder_qty: number; unit_cost: number; supplier: string | null; on_hand: number; on_order: number };
type PoLine = { sku: string; product: string; quantity: number; unit_cost: number; line_total: number; product_id: number };
const productRef = z.string().trim().min(2).max(100).describe("The product's SKU (such as OIL-1L), its name, or a part of its name that matches only one product (such as 'cooking oil' or 'black tea'). No need to look it up first.");

// One purchase order, as the PO card widget shows it. Null when it isn't this company's.
async function readPo(client: Client, orgId: string, poId: number) {
  const { rows } = await client.query(GET_PO, [orgId, poId]);
  if (!rows.length) return null;
  const lines = (await client.query<PoLine>(PO_LINES, [orgId, poId])).rows;
  return { ...rows[0], lines: lines.map(({ product_id: _id, ...line }) => line), total: lines.reduce((sum, l) => sum + l.line_total, 0) };
}

// Who made each stock change, by name. Names live in the sign-in database (D1), not Neon. Only members of this
// company are looked up, so a name from another company can never appear here.
async function namesOf(orgId: string, userIds: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(userIds)].filter((id) => id !== "seed");
  if (!ids.length) return new Map();
  const { results } = await env.DB.prepare(
    `SELECT user.id, user.name FROM member JOIN user ON user.id = member.userId WHERE member.organizationId = ? AND user.id IN (${ids.map(() => "?").join(", ")})`,
  ).bind(orgId, ...ids).all<{ id: string; name: string }>();
  return new Map(results.map((r) => [r.id, r.name]));
}

function poText(po: { po_id: number; status: string; supplier: string; expected?: string | null; lines: { product: string; quantity: number }[]; total: number }) {
  const due = po.expected ? ` (expected ${po.expected})` : "";
  return `PO #${po.po_id} to ${po.supplier}: ${po.status}${due}\n${po.lines.map((l) => `- ${l.product}: ${l.quantity}`).join("\n")}\nTotal: Rs ${Math.round(po.total)}`;
}

// Creates a purchase order (pending approval) in one transaction and starts its approval Workflow.
// Used by create_purchase_order, the reorder form and submit_po_draft.
export async function createPurchaseOrder(
  ctx: TenantContext,
  input: { supplier: string; lines: { product: string; quantity: number }[]; note?: string; even_if_already_ordered?: boolean },
): Promise<CallToolResult> {
  const keys = input.lines.map((l) => l.product.toLowerCase());
  if (new Set(keys).size !== keys.length) return problem("Each product may appear only once. Add the quantities together.");
  const outcome = await forTenant(ctx, async (client) => {
    const supplier = (await client.query<{ supplier_id: number; name: string }>(FIND_SUPPLIER, [ctx.orgId, input.supplier])).rows[0];
    if (!supplier) return { error: `No supplier named "${input.supplier}" was found. Check with list_suppliers.` };
    const products = [];
    for (const line of input.lines) {
      const product = (await client.query<{ product_id: number; unit_cost: number; name: string }>(FIND_PRODUCT, [ctx.orgId, line.product])).rows[0];
      if (!product) return { error: `No product "${line.product}" was found (or the name matches more than one product). Check with list_stock.` };
      products.push({ ...product, quantity: line.quantity });
    }
    // One order at a time per product: a second request waits here, then sees the order the first one saved.
    await client.query(LOCK_PRODUCTS, [ctx.orgId, products.map((p) => p.product_id)]);
    // The client's double-rice problem: if any of these products is already on an open order, show that order first
    // and create nothing, unless the user has seen it and still wants a second one.
    if (!input.even_if_already_ordered) {
      const open = (await client.query<{ po_id: number; status: string; supplier: string; product: string; quantity: number }>(
        OPEN_POS_FOR_PRODUCTS, [ctx.orgId, products.map((p) => p.product_id)],
      )).rows;
      if (open.length) return { alreadyOrdered: open };
    }
    const { rows } = await client.query<{ po_id: number }>(
      "INSERT INTO purchase_orders (org_id, supplier_id, note, created_by) VALUES ($1, $2, $3, $4) RETURNING po_id",
      [ctx.orgId, supplier.supplier_id, input.note ?? "", ctx.userId],
    );
    for (const p of products) {
      // The order keeps today's cost, even if the product's cost changes later.
      await client.query("INSERT INTO po_lines (org_id, po_id, product_id, quantity, unit_cost) VALUES ($1, $2, $3, $4, $5)", [ctx.orgId, rows[0].po_id, p.product_id, p.quantity, p.unit_cost]);
    }
    return { poId: rows[0].po_id };
  });
  if ("error" in outcome) return problem(outcome.error!);
  if ("alreadyOrdered" in outcome) {
    const list = outcome.alreadyOrdered!.map((o) => `- PO #${o.po_id} to ${o.supplier} (${o.status}): ${o.product} ${o.quantity}`).join("\n");
    return {
      content: [{ type: "text", text: `Nothing was created, because some of these products are already on an open order:\n${list}\nShow this to the user. Only if they still want a second order, call again with even_if_already_ordered: true.` }],
      structuredContent: { already_ordered: outcome.alreadyOrdered },
      isError: true,
    };
  }
  // The approval Workflow carries the tenant envelope; every step checks it again.
  const params: PoParams = { envelope: envelopeOf(ctx), poId: outcome.poId };
  await span("workflow.create:po-approval", ctx.requestId, () => env.PO_APPROVAL.create({ id: `${ctx.orgId}-${outcome.poId}`, params }));
  const po = (await forTenant(ctx, (client) => readPo(client, ctx.orgId, outcome.poId)))!;
  return {
    content: [{ type: "text", text: `${poText(po)}\nIt now waits for a manager's approval (approve_purchase_order).` }],
    structuredContent: po as unknown as Record<string, unknown>,
  };
}

export function registerInventoryTools(server: McpServer, ctx: TenantContext) {
  server.registerTool(
    "list_stock",
    {
      title: "List stock",
      description:
        "Show the company's products with stock on hand, what's already on order, reorder level and supplier, in an interactive stock table. Use it for 'what do we have', 'show stock', 'what's running low' (set low_only). Search by part of a name or SKU.",
      inputSchema: z.object({
        search: z.string().trim().min(1).max(60).optional().describe("Part of a product name or SKU."),
        low_only: z.boolean().default(false).describe("Only products at or below their reorder level."),
      }),
      outputSchema: z.object({ products: z.array(z.record(z.string(), z.unknown())), low: z.number() }),
      annotations: readOnly,
      _meta: widgetMeta("stock-table"),
    },
    safely("list_stock", async ({ search, low_only }) => {
      const { rows } = await forTenant(ctx, (client) => client.query<StockRow>(STOCK_LEVELS, [ctx.orgId, search ?? null, low_only]));
      const low = rows.filter((r) => r.on_hand <= r.reorder_level).length;
      const text = rows.length
        ? rows.map((r) => `- ${r.sku} ${r.name}: ${r.on_hand} ${r.unit} on hand${r.on_order ? `, ${r.on_order} on order` : ""}${r.on_hand <= r.reorder_level ? " (LOW)" : ""}`).join("\n")
        : "No products match.";
      return { content: [{ type: "text", text }], structuredContent: { products: rows, low } };
    }),
  );

  server.registerTool(
    "get_product",
    {
      title: "Get a product",
      description: "Show one product: stock on hand, reorder settings, cost, its usual supplier (by name, for ordering) and its last 10 stock movements, each with who made it and when.",
      inputSchema: z.object({ product: productRef }),
      annotations: readOnly,
    },
    safely("get_product", async ({ product }) => {
      const found = await forTenant(ctx, async (client) => {
        const p = (await client.query(FIND_PRODUCT, [ctx.orgId, product])).rows[0];
        if (!p) return null;
        const onHand = (await client.query<{ on_hand: number }>(ON_HAND, [ctx.orgId, p.product_id])).rows[0].on_hand;
        const movements = (await client.query(PRODUCT_MOVEMENTS, [ctx.orgId, p.product_id])).rows;
        return { ...p, on_hand: onHand, movements };
      });
      if (!found) return problem(`No product "${product}" was found (or the name matches more than one product). Check with list_stock.`);
      // The client's acceptance test 8: every change shows who made it, what, how much and when.
      type Movement = { date: string; time: string; quantity: number; reason: string; note: string; user_id: string; by?: string };
      const names = await namesOf(ctx.orgId, found.movements.map((m: Movement) => m.user_id));
      found.movements = found.movements.map(({ user_id, ...m }: Movement) => ({ ...m, by: user_id === "seed" ? "sample data" : names.get(user_id) ?? "a former member" }));
      const lines = found.movements.map((m: Movement) => `- ${m.date} ${m.time} UTC, ${m.by}: ${m.reason} ${m.quantity > 0 ? "+" : ""}${m.quantity} ${m.note}`);
      return { content: [{ type: "text", text: `${found.sku} ${found.name}: ${found.on_hand} ${found.unit} on hand (reorder at ${found.reorder_level}). Usual supplier: ${found.supplier ?? "none set"}.\n${lines.join("\n")}` }], structuredContent: found };
    }),
  );

  server.registerTool(
    "save_product",
    {
      title: "Add or update a product",
      description: "Add a product, or update the one with the same SKU. Only managers can. Only call it when the user asked.",
      inputSchema: z.object({
        sku: z.string().regex(/^[A-Z0-9-]{2,20}$/).describe("Upper-case letters, digits and dashes, such as OIL-1L."),
        name: z.string().trim().min(1).max(100),
        unit: z.string().trim().min(1).max(20).default("each").describe("bag, bottle, pack, each…"),
        reorder_level: z.number().int().min(0).max(100000).describe("Reorder when stock falls to this."),
        reorder_qty: z.number().int().min(1).max(100000).describe("How many to order then."),
        unit_cost: z.number().min(0).max(10_000_000).describe("Cost per unit, Pakistani rupees."),
        supplier: z.string().trim().min(1).max(100).optional().describe("The supplier's exact name."),
      }),
      annotations: { ...write, idempotentHint: true },
    },
    safely("save_product", async (p) => {
      if (ctx.role !== "admin") return problem(MANAGERS_ONLY);
      const result = await forTenant(ctx, async (client) => {
        const supplier = p.supplier ? (await client.query<{ supplier_id: number }>(FIND_SUPPLIER, [ctx.orgId, p.supplier])).rows[0] : null;
        if (p.supplier && !supplier) return `No supplier named "${p.supplier}" was found.`;
        await client.query(
          `INSERT INTO products (org_id, sku, name, unit, reorder_level, reorder_qty, unit_cost, supplier_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (org_id, sku) DO UPDATE SET name = $3, unit = $4, reorder_level = $5, reorder_qty = $6, unit_cost = $7, supplier_id = coalesce($8, products.supplier_id)`,
          [ctx.orgId, p.sku, p.name, p.unit, p.reorder_level, p.reorder_qty, p.unit_cost, supplier?.supplier_id ?? null],
        );
        return null;
      });
      if (result) return problem(result);
      return { content: [{ type: "text", text: `Saved ${p.sku} ${p.name}.` }] };
    }),
  );

  server.registerTool(
    "record_stock_movement",
    {
      title: "Record a stock movement",
      description:
        "Record stock going out or in: a sale (quantity sold), an adjustment (+/- for damage, returns, found stock) or a count (the TOTAL counted on the shelf; the server works out the difference). Deliveries from a purchase order use receive_purchase_order instead.",
      inputSchema: z.object({
        product: productRef,
        reason: z.enum(["sale", "adjustment", "count"]),
        quantity: z.number().int().min(-100000).max(100000).refine((n) => n !== 0, "Quantity can't be 0.").describe("sale: units sold (positive). adjustment: +/- change. count: the total counted."),
        note: z.string().trim().max(200).optional(),
      }),
      annotations: write,
    },
    safely("record_stock_movement", async ({ product, reason, quantity, note }) => {
      const result = await forTenant(ctx, async (client) => {
        const p = (await client.query<{ product_id: number; name: string; unit: string }>(FIND_PRODUCT, [ctx.orgId, product])).rows[0];
        if (!p) return { error: `No product "${product}" was found (or the name matches more than one product). Check with list_stock.` };
        // One change at a time per product: a second request waits here, then reads the stock the first one left.
        await client.query(LOCK_PRODUCTS, [ctx.orgId, [p.product_id]]);
        const onHand = (await client.query<{ on_hand: number }>(ON_HAND, [ctx.orgId, p.product_id])).rows[0].on_hand;
        const change = reason === "sale" ? -Math.abs(quantity) : reason === "count" ? quantity - onHand : quantity;
        if (reason === "count" && quantity < 0) return { error: "A count is the total on the shelf, so it can't be negative." };
        if (change === 0) return { done: `${p.name}: the count matches the records (${onHand}). Nothing to change.` };
        if (onHand + change < 0) return { error: `That would leave ${onHand + change} ${p.unit} of ${p.name}. There are only ${onHand}. Record a count first if the records are wrong.` };
        await client.query("INSERT INTO stock_movements (org_id, product_id, quantity, reason, note, user_id) VALUES ($1, $2, $3, $4, $5, $6)", [ctx.orgId, p.product_id, change, reason, note ?? "", ctx.userId]);
        return { done: `${p.name}: ${change > 0 ? "+" : ""}${change}. Now ${onHand + change} ${p.unit} on hand.` };
      });
      if (result.error) return problem(result.error);
      return { content: [{ type: "text", text: result.done! }] };
    }),
  );

  server.registerTool(
    "list_suppliers",
    {
      title: "List suppliers",
      description: "List the company's suppliers with email, lead time in days, their terms and how many products each supplies.",
      inputSchema: z.object({}),
      annotations: readOnly,
    },
    safely("list_suppliers", async () => {
      const { rows } = await forTenant(ctx, (client) => client.query(LIST_SUPPLIERS, [ctx.orgId]));
      const text = rows.map((s: { name: string; lead_days: number; products: number; terms: string }) => `- ${s.name}: ${s.lead_days} days, ${s.products} products. Terms: "${s.terms}"`).join("\n") || "No suppliers yet.";
      return { content: [{ type: "text", text }], structuredContent: { suppliers: rows } };
    }),
  );

  server.registerTool(
    "save_supplier",
    {
      title: "Add or update a supplier",
      description: "Add a supplier, or update the one with the same name. Only managers can. Only call it when the user asked.",
      inputSchema: z.object({
        name: z.string().trim().min(1).max(100),
        email: z.email().max(254).optional(),
        lead_days: z.number().int().min(0).max(120).default(7),
        terms: z.string().trim().max(500).default("").describe("The supplier's payment and delivery terms, as they wrote them."),
      }),
      annotations: { ...write, idempotentHint: true },
    },
    safely("save_supplier", async (s) => {
      if (ctx.role !== "admin") return problem(MANAGERS_ONLY);
      await forTenant(ctx, (client) =>
        client.query(
          `INSERT INTO suppliers (org_id, name, email, lead_days, terms) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (org_id, name) DO UPDATE SET email = coalesce($3, suppliers.email), lead_days = $4, terms = $5`,
          [ctx.orgId, s.name, s.email ?? null, s.lead_days, s.terms],
        ),
      );
      return { content: [{ type: "text", text: `Saved supplier ${s.name}.` }] };
    }),
  );

  server.registerTool(
    "create_purchase_order",
    {
      title: "Create a purchase order",
      description:
        "Create a purchase order to one supplier, with each product and quantity, at today's unit costs. It waits for a manager's approval, then is sent to the supplier. Only call it when the user named the supplier, products and quantities; to choose interactively, use open_reorder_form; to build one over several messages, use add_to_po_draft.",
      inputSchema: z.object({
        supplier: z.string().trim().min(1).max(100).describe("The supplier's exact name."),
        lines: z.array(z.object({ product: productRef, quantity: z.number().int().min(1).max(100000) })).min(1).max(30),
        note: z.string().trim().max(300).optional(),
        even_if_already_ordered: z.boolean().optional().describe("Leave out. Set to true only after the user has seen that a product is already on an open order and still wants a second one."),
      }),
      annotations: write,
      _meta: widgetMeta("po-card"),
    },
    safely("create_purchase_order", async (input) => createPurchaseOrder(ctx, input)),
  );

  server.registerTool(
    "list_purchase_orders",
    {
      title: "List purchase orders",
      description: "List the company's purchase orders: open ones by default (waiting for approval, approved, sent), or those with one status. Open orders show the date they are expected to arrive.",
      inputSchema: z.object({ status: z.enum(["pending_approval", "approved", "sent", "received", "cancelled"]).optional() }),
      annotations: readOnly,
    },
    safely("list_purchase_orders", async ({ status }) => {
      const { rows } = await forTenant(ctx, (client) => client.query(LIST_POS, [ctx.orgId, status ?? null]));
      const text = rows.map((p: { po_id: number; supplier: string; status: string; total: number; created: string; expected: string | null }) =>
        `- PO #${p.po_id} ${p.created} ${p.supplier}: ${p.status}, Rs ${Math.round(p.total)}${p.expected ? `, expected ${p.expected}` : ""}`).join("\n") || "No purchase orders match.";
      return { content: [{ type: "text", text }], structuredContent: { purchase_orders: rows } };
    }),
  );

  server.registerTool(
    "get_purchase_order",
    {
      title: "Show a purchase order",
      description: "Show one purchase order as a card: supplier, status, lines, total, who created and approved it, and reminders sent.",
      inputSchema: z.object({ po_id: z.number().int().positive() }),
      annotations: readOnly,
      _meta: widgetMeta("po-card"),
    },
    safely("get_purchase_order", async ({ po_id }) => {
      const po = await forTenant(ctx, (client) => readPo(client, ctx.orgId, po_id));
      if (!po) return problem(`Purchase order ${po_id} was not found.`);
      return { content: [{ type: "text", text: poText(po) }], structuredContent: po as unknown as Record<string, unknown> };
    }),
  );

  server.registerTool(
    "approve_purchase_order",
    {
      title: "Approve a purchase order",
      description: "Approve a purchase order that is waiting for approval, so it is sent to the supplier. Only managers can. Only call it when the user clearly asked to approve it.",
      inputSchema: z.object({ po_id: z.number().int().positive() }),
      annotations: { ...write, idempotentHint: true },
    },
    safely("approve_purchase_order", async ({ po_id }) => {
      if (ctx.role !== "admin") return problem(MANAGERS_ONLY);
      const po = await forTenant(ctx, (client) => readPo(client, ctx.orgId, po_id));
      if (!po) return problem(`Purchase order ${po_id} was not found.`);
      if (po.status !== "pending_approval") return problem(`Purchase order ${po_id} is ${po.status}, not waiting for approval.`);
      // The Workflow checks again, right before sending, that this person is still a manager.
      await (await env.PO_APPROVAL.get(`${ctx.orgId}-${po_id}`)).sendEvent({ type: "approval", payload: { approverId: ctx.userId } });
      return { content: [{ type: "text", text: `Approval sent for PO #${po_id}. It will be sent to ${po.supplier} in a moment.` }] };
    }),
  );

  server.registerTool(
    "receive_purchase_order",
    {
      title: "Receive a delivery",
      description: "Record that a sent purchase order was delivered: adds every line to stock and marks it received. Call it directly when the user says the delivery for an order arrived; no need to look the order up first, because it refuses an order that wasn't sent.",
      inputSchema: z.object({ po_id: z.number().int().positive() }),
      annotations: write,
    },
    safely("receive_purchase_order", async ({ po_id }) => {
      const result = await forTenant(ctx, async (client) => {
        const po = await readPo(client, ctx.orgId, po_id);
        if (!po) return { error: `Purchase order ${po_id} was not found.` };
        // Change the status first, and only from "sent". If two people receive the same delivery at once, or a manager
        // cancels it at the same moment, only one change works, and the stock is added only when it was this one.
        const moved = await client.query("UPDATE purchase_orders SET status = 'received', received_at = now() WHERE org_id = $1 AND po_id = $2 AND status = 'sent'", [ctx.orgId, po_id]);
        if (!moved.rowCount) {
          const now = (await readPo(client, ctx.orgId, po_id))!;
          return { error: `Purchase order ${po_id} is ${now.status}. Only a sent order can be received.` };
        }
        const lines = (await client.query<PoLine>(PO_LINES, [ctx.orgId, po_id])).rows;
        for (const line of lines) {
          await client.query("INSERT INTO stock_movements (org_id, product_id, quantity, reason, note, po_id, user_id) VALUES ($1, $2, $3, 'receive', 'Delivery', $4, $5)", [ctx.orgId, line.product_id, line.quantity, po_id, ctx.userId]);
        }
        return { po };
      });
      if (result.error) return problem(result.error);
      // Tell the Workflow, so it stops sending reminders. The delivery is already saved, so a Workflow that has
      // ended (get() fails once Cloudflare has removed it) must not turn this into an error.
      await env.PO_APPROVAL.get(`${ctx.orgId}-${po_id}`).then((run) => run.sendEvent({ type: "delivery", payload: { userId: ctx.userId } })).catch(() => {});
      return { content: [{ type: "text", text: `Received PO #${po_id}: ${result.po!.lines.map((l: { quantity: number; product: string }) => `+${l.quantity} ${l.product}`).join(", ")}.` }] };
    }),
  );

  server.registerTool(
    "cancel_purchase_order",
    {
      title: "Cancel a purchase order",
      description: "Cancel a purchase order that hasn't been received. Only managers can, and they confirm by typing the PO number. Only call it when the user asked.",
      inputSchema: z.object({ po_id: z.number().int().positive(), reason: z.string().trim().min(1).max(200), confirmation_token: confirmationTokenField }),
      annotations: { ...write, destructiveHint: true, idempotentHint: true },
    },
    safely("cancel_purchase_order", async ({ po_id, reason, confirmation_token }, request) => {
      if (ctx.role !== "admin") return problem(MANAGERS_ONLY);
      const po = await forTenant(ctx, (client) => readPo(client, ctx.orgId, po_id));
      if (!po) return problem(`Purchase order ${po_id} was not found.`);
      if (po.status === "received" || po.status === "cancelled") return problem(`Purchase order ${po_id} is already ${po.status}.`);
      const asked = await requireConfirmation(ctx, request, "cancel_purchase_order", { po_id, reason, confirmation_token }, {
        summary: `This cancels PO #${po_id} to ${po.supplier} (Rs ${Math.round(po.total)}).${po.status === "sent" ? " It was already sent: tell the supplier yourself." : ""}`,
        word: String(po_id),
      });
      if (asked) return asked;
      // Only an order that is still open: it may have been received since the check above, and then its stock is already in.
      const now = await forTenant(ctx, async (client) => {
        const { rowCount } = await client.query(
          "UPDATE purchase_orders SET status = 'cancelled', cancelled_reason = $3 WHERE org_id = $1 AND po_id = $2 AND status IN ('pending_approval', 'approved', 'sent')",
          [ctx.orgId, po_id, reason],
        );
        return rowCount ? null : (await readPo(client, ctx.orgId, po_id))!.status;
      });
      if (now) return problem(`Purchase order ${po_id} is already ${now}, so it was not cancelled.`);
      await env.PO_APPROVAL.get(`${ctx.orgId}-${po_id}`).then((run) => run.terminate()).catch(() => {});
      return { content: [{ type: "text", text: `Cancelled PO #${po_id}.` }] };
    }),
  );

  server.registerTool(
    "open_reorder_form",
    {
      title: "Open the reorder form",
      description:
        "Show a reorder form listing every product at or below its reorder level, grouped by supplier, with suggested quantities the user can change before creating the purchase orders. Use it for 'what should we reorder?' or 'let's restock'.",
      inputSchema: z.object({}),
      annotations: readOnly,
      _meta: widgetMeta("reorder-form"),
    },
    safely("open_reorder_form", async () => {
      const { rows } = await forTenant(ctx, (client) => client.query<StockRow>(STOCK_LEVELS, [ctx.orgId, null, true]));
      // Suggest the reorder quantity, less what is already on order.
      const items = rows.map((r) => ({ sku: r.sku, name: r.name, supplier: r.supplier, on_hand: r.on_hand, on_order: r.on_order, suggested: Math.max(0, r.reorder_qty - r.on_order) }));
      const text = items.length ? `${items.length} products need reordering. The form groups them by supplier.` : "Nothing is below its reorder level.";
      return { content: [{ type: "text", text }], structuredContent: { items } };
    }),
  );

  server.registerTool(
    "show_inventory_dashboard",
    {
      title: "Inventory dashboard",
      description: "Show the inventory dashboard: stock value, products running low, open and waiting purchase orders, units sold in 30 days, and the best sellers. Use it for 'how is our stock?' or an overview.",
      inputSchema: z.object({}),
      annotations: readOnly,
      _meta: widgetMeta("dashboard"),
    },
    safely("show_inventory_dashboard", async () => {
      const { totals, sellers, low } = await forTenant(ctx, async (client) => ({
        totals: (await client.query(DASHBOARD_TOTALS, [ctx.orgId])).rows[0],
        sellers: (await client.query<{ label: string; value: number }>(TOP_SELLERS, [ctx.orgId])).rows,
        low: (await client.query<StockRow>(STOCK_LEVELS, [ctx.orgId, null, true])).rows,
      }));
      const blocks = [
        { type: "kpi", label: "Stock value", value: Math.round(totals.stock_value), money: true },
        { type: "kpi", label: "Products running low", value: totals.low_items },
        { type: "kpi", label: "Open purchase orders", value: totals.open_pos },
        { type: "kpi", label: "Waiting for approval", value: totals.awaiting_approval },
        { type: "chart", title: "Best sellers, last 30 days (units)", groups: sellers, money: false },
        {
          type: "table",
          title: "Running low",
          columns: [{ key: "sku", label: "SKU" }, { key: "name", label: "Product" }, { key: "on_hand", label: "On hand", numeric: true }, { key: "on_order", label: "On order", numeric: true }],
          rows: low.map(({ sku, name, on_hand, on_order }) => ({ sku, name, on_hand, on_order })),
        },
      ];
      const text = `Stock value Rs ${Math.round(totals.stock_value)}; ${totals.low_items} products low; ${totals.open_pos} open POs (${totals.awaiting_approval} waiting for approval); ${totals.units_sold_30d} units sold in 30 days.`;
      return { content: [{ type: "text", text }], structuredContent: { title: "Inventory", blocks } };
    }),
  );
}
