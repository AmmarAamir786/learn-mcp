// Purchase orders: create, approve (Workflow), send, receive; the draft (Durable Object); cancelling.
import { introspectWorkflowInstance } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, expect, test as plainTest, vi } from "vitest";
import type { PoParams } from "../src/po-workflow";
import { asOwner } from "./database";
import { callTool, companyOf, connect, giveSampleInventory, open, readReply, userIdOf } from "./helpers";

const test = (name: string, fn: () => Promise<void>) => plainTest(name, fn, 180_000);
let manager: string;
let staff: string;
let orgId: string;
let staffId: string;
let managerId: string;

beforeAll(async () => {
  manager = (await connect("po-manager@example.com")).token;
  orgId = await companyOf("po-manager@example.com");
  managerId = (await userIdOf("po-manager@example.com"))!;
  await giveSampleInventory(orgId);
  await connect("po-staff@example.com");
  staffId = (await userIdOf("po-staff@example.com"))!;
  await env.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)").bind(crypto.randomUUID(), orgId, staffId, new Date().toISOString()).run();
  staff = (await connect("po-staff@example.com", orgId)).token;
}, 180_000);

const run = async (token: string, name: string, args: Record<string, unknown> = {}) => (await callTool(token, name, args)).result;
const statusOf = async (poId: number) => (await run(staff, "get_purchase_order", { po_id: poId })).structuredContent.status;
const becomes = (poId: number, wanted: string) =>
  vi.waitFor(async () => {
    const now = await statusOf(poId);
    if (now !== wanted) throw new Error(`still ${now}`);
  }, { timeout: 90_000, interval: 1000 });
const onHand = async (sku: string) => (await run(staff, "get_product", { product: sku })).structuredContent.on_hand;

test("staff create a PO; a manager approves it; it is sent; receiving it adds the stock", async () => {
  const po = (await run(staff, "create_purchase_order", { supplier: "Karachi Foods Wholesale", lines: [{ product: "OIL-1L", quantity: 120 }, { product: "Saffron", quantity: 1 }] }));
  expect(po.content[0].text).toContain('No product "Saffron"'); // a wrong name: nothing created
  const created = (await run(staff, "create_purchase_order", { supplier: "Karachi Foods Wholesale", lines: [{ product: "OIL-1L", quantity: 120 }] })).structuredContent;
  expect(created).toMatchObject({ status: "pending_approval", supplier: "Karachi Foods Wholesale", total: 120 * 560 });
  // Stock "on order" counts it already.
  const oil = (await run(staff, "list_stock", { search: "OIL-1L" })).structuredContent.products[0];
  expect(oil.on_order).toBe(120);

  expect((await run(staff, "approve_purchase_order", { po_id: created.po_id })).content[0].text).toContain("403");
  expect((await run(manager, "approve_purchase_order", { po_id: created.po_id })).isError).toBeFalsy();
  await becomes(created.po_id, "sent");

  const before = await onHand("OIL-1L");
  expect((await run(staff, "receive_purchase_order", { po_id: created.po_id })).isError).toBeFalsy();
  expect(await onHand("OIL-1L")).toBe(before + 120);
  expect(await statusOf(created.po_id)).toBe("received");
  // Receiving twice is refused.
  expect((await run(staff, "receive_purchase_order", { po_id: created.po_id })).content[0].text).toContain("Only a sent order");
});

test("an approval from someone who is no longer a manager is refused at run time", async () => {
  const { po_id } = (await run(staff, "create_purchase_order", { supplier: "Clean Home Supplies", lines: [{ product: "SOAP-1L", quantity: 36 }] })).structuredContent;
  await (await env.PO_APPROVAL.get(`${orgId}-${po_id}`)).sendEvent({ type: "approval", payload: { approverId: staffId } });
  await becomes(po_id, "cancelled");
  expect((await run(staff, "get_purchase_order", { po_id })).structuredContent.cancelled_reason).toContain("no longer a manager");
});

test("a sent PO that never arrives gets a reminder each time the lead time passes", async () => {
  const poId = await asOwner(async (client) => {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const supplier = (await client.query("SELECT supplier_id FROM suppliers WHERE org_id = $1 LIMIT 1", [orgId])).rows[0].supplier_id;
    const { rows } = await client.query("INSERT INTO purchase_orders (org_id, supplier_id, created_by) VALUES ($1, $2, $3) RETURNING po_id", [orgId, supplier, staffId]);
    await client.query("COMMIT");
    return rows[0].po_id as number;
  });
  const id = `${orgId}-${poId}`;
  await using instance = await introspectWorkflowInstance(env.PO_APPROVAL, id);
  await instance.modify(async (m) => {
    await m.mockEvent({ type: "approval", payload: { approverId: managerId } });
    for (const n of [1, 2, 3]) await m.forceEventTimeout({ name: `wait for delivery ${n}` });
  });
  const params: PoParams = { envelope: { orgId, userId: staffId, requestId: "t" }, poId };
  await env.PO_APPROVAL.create({ id, params });
  await instance.waitForStatus("complete");
  const po = (await run(staff, "get_purchase_order", { po_id: poId })).structuredContent;
  expect(po).toMatchObject({ status: "sent", reminders: 3 });
});

test("a PO draft is built over several messages and submitted as one order", async () => {
  await run(staff, "add_to_po_draft", { product: "RICE-5KG", quantity: 30, supplier: "Punjab Grain Traders" });
  await run(staff, "add_to_po_draft", { product: "Wheat Flour 10kg", quantity: 20 });
  await run(staff, "add_to_po_draft", { product: "RICE-5KG", quantity: 30 });
  expect((await run(staff, "view_po_draft")).structuredContent).toEqual({
    supplier: "Punjab Grain Traders",
    lines: [{ product: "Basmati Rice 5kg", quantity: 60 }, { product: "Wheat Flour 10kg", quantity: 20 }],
  });
  const po = (await run(staff, "submit_po_draft")).structuredContent;
  expect(po.lines).toHaveLength(2);
  expect((await run(staff, "view_po_draft")).structuredContent.lines).toEqual([]);
  // The manager's draft is separate from the staff member's.
  expect((await run(manager, "view_po_draft")).structuredContent.lines).toEqual([]);
});

test("a draft with no supplier is submitted by naming one, and is empty afterwards", async () => {
  await run(manager, "add_to_po_draft", { product: "SOAP-1L", quantity: 12 });
  const refused = await run(manager, "submit_po_draft");
  expect(refused.isError).toBe(true);
  expect(refused.content[0].text).toContain("no supplier yet");
  // A supplier that doesn't exist orders nothing and keeps the draft.
  expect((await run(manager, "submit_po_draft", { supplier: "Nobody Ltd" })).isError).toBe(true);
  expect((await run(manager, "view_po_draft")).structuredContent.lines).toEqual([{ product: "Dish Soap 1L", quantity: 12 }]);
  const po = (await run(manager, "submit_po_draft", { supplier: "Clean Home Supplies" })).structuredContent;
  expect(po).toMatchObject({ supplier: "Clean Home Supplies", lines: [{ product: "Dish Soap 1L", quantity: 12 }] });
  expect((await run(manager, "view_po_draft")).structuredContent.lines).toEqual([]);
});

test("cancelling a PO needs a manager who types the PO number", async () => {
  const { po_id } = (await run(staff, "create_purchase_order", { supplier: "Clean Home Supplies", lines: [{ product: "BLEACH-1L", quantity: 24 }] })).structuredContent;
  expect((await run(staff, "cancel_purchase_order", { po_id, reason: "x" })).content[0].text).toContain("403");
  // A client with forms: round 1 asks, round 2 with the PO number cancels.
  const call = async (extra: Record<string, unknown>) =>
    readReply(await open("/mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${manager}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "tools/call", "Mcp-Name": "cancel_purchase_order" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "cancel_purchase_order", arguments: { po_id, reason: "Ordered by mistake" }, ...extra, _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "t", version: "1" }, "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {} } } } } }),
    }));
  const first = (await call({})).result;
  expect(first.resultType).toBe("input_required");
  expect(await statusOf(po_id)).toBe("pending_approval");
  const second = (await call({ requestState: first.requestState, inputResponses: { confirm: { action: "accept", content: { confirm_text: String(po_id) } } } })).result;
  expect(second.isError).toBeFalsy();
  expect(await statusOf(po_id)).toBe("cancelled");
});

// The client's acceptance tests 6 and 7 (CLIENT.md): no double orders by mistake, and the day an order should arrive.
test("an open order for the same product is shown before a second one is created", async () => {
  const first = (await run(staff, "create_purchase_order", { supplier: "Karachi Foods Wholesale", lines: [{ product: "TEA-500G", quantity: 10 }] })).structuredContent;
  const again = await run(staff, "create_purchase_order", { supplier: "Karachi Foods Wholesale", lines: [{ product: "black tea", quantity: 10 }] });
  expect(again.isError).toBe(true);
  expect(again.content[0].text).toContain(`PO #${first.po_id}`);
  expect(again.structuredContent.already_ordered).toEqual([expect.objectContaining({ po_id: first.po_id, product: "Black Tea 500g", quantity: 10 })]);
  const open = (await run(staff, "list_purchase_orders")).structuredContent.purchase_orders;
  expect(open.filter((p: { po_id: number }) => p.po_id > first.po_id)).toHaveLength(0); // nothing new was created
  // The user has seen it and still wants a second order: now it is created.
  const second = await run(staff, "create_purchase_order", { supplier: "Karachi Foods Wholesale", lines: [{ product: "TEA-500G", quantity: 5 }], even_if_already_ordered: true });
  expect(second.isError).toBeFalsy();
  expect(second.structuredContent.po_id).toBeGreaterThan(first.po_id);
});

test("an open order shows when it should arrive: the supplier's delivery days after it is placed", async () => {
  const po = (await run(staff, "create_purchase_order", { supplier: "Karachi Foods Wholesale", lines: [{ product: "MASALA-100", quantity: 10 }] })).structuredContent;
  const due = new Date(`${po.created}T00:00:00Z`);
  due.setUTCDate(due.getUTCDate() + 3); // Karachi Foods delivers in 3 days in the sample data
  const expected = due.toISOString().slice(0, 10);
  expect(po.expected).toBe(expected);
  const listed = (await run(staff, "list_purchase_orders")).structuredContent.purchase_orders.find((p: { po_id: number }) => p.po_id === po.po_id);
  expect(listed.expected).toBe(expected);
  // A received order no longer has an expected date.
  const received = (await run(staff, "list_purchase_orders", { status: "received" })).structuredContent.purchase_orders;
  expect(received.every((p: { expected: string | null }) => p.expected === null)).toBe(true);
});
