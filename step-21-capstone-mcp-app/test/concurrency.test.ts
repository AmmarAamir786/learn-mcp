// Several people acting at the same moment. Each test sends its requests together with Promise.all, then checks the
// client's rules: stock never goes below zero, a delivery is added once, and the same product isn't ordered twice by mistake.
import { env } from "cloudflare:workers";
import { beforeAll, expect, test } from "vitest";
import { asOwner } from "./database";
import { callTool, companyOf, connect, giveSampleInventory, userIdOf } from "./helpers";

let manager: string;
let staff: string;
let orgId: string;

beforeAll(async () => {
  manager = (await connect("race-manager@example.com")).token;
  orgId = await companyOf("race-manager@example.com");
  await giveSampleInventory(orgId);
  await connect("race-staff@example.com");
  await env.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)")
    .bind(crypto.randomUUID(), orgId, await userIdOf("race-staff@example.com"), new Date().toISOString())
    .run();
  staff = (await connect("race-staff@example.com", orgId)).token;
});

const run = async (token: string, name: string, args: Record<string, unknown> = {}) => (await callTool(token, name, args)).result;
const onHand = async (sku: string) => (await run(staff, "get_product", { product: sku })).structuredContent.on_hand;
const succeeded = (results: { isError?: boolean }[]) => results.filter((r) => !r.isError).length;

// An order that was already sent to the supplier, written straight to the database (no approval Workflow behind it).
async function sentOrder(sku: string, quantity: number) {
  return asOwner(async (client) => {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const product = (await client.query("SELECT product_id, supplier_id, unit_cost FROM products WHERE org_id = $1 AND sku = $2", [orgId, sku])).rows[0];
    const { rows } = await client.query("INSERT INTO purchase_orders (org_id, supplier_id, status, created_by, sent_at) VALUES ($1, $2, 'sent', 'seed', now()) RETURNING po_id", [orgId, product.supplier_id]);
    await client.query("INSERT INTO po_lines (org_id, po_id, product_id, quantity, unit_cost) VALUES ($1, $2, $3, $4, $5)", [orgId, rows[0].po_id, product.product_id, quantity, product.unit_cost]);
    await client.query("COMMIT");
    return rows[0].po_id as number;
  });
}

test("four sales of the last 10 bags at once: one is recorded, and stock stops at 0", async () => {
  expect(await onHand("RICE-5KG")).toBe(10);
  const sales = await Promise.all([staff, manager, staff, manager].map((who) => run(who, "record_stock_movement", { product: "RICE-5KG", reason: "sale", quantity: 10 })));
  expect(await onHand("RICE-5KG")).toBe(0);
  expect(succeeded(sales)).toBe(1);
  expect(sales.find((r) => r.isError).content[0].text).toContain("There are only 0");
});

test("two people enter the same shelf count at once: the difference is applied once", async () => {
  await Promise.all([staff, manager].map((who) => run(who, "record_stock_movement", { product: "MASALA-100", reason: "count", quantity: 48 })));
  expect(await onHand("MASALA-100")).toBe(48);
});

test("the same delivery received three times at once is added once", async () => {
  const poId = await sentOrder("OIL-1L", 100);
  const before = await onHand("OIL-1L");
  const received = await Promise.all([staff, manager, staff].map((who) => run(who, "receive_purchase_order", { po_id: poId })));
  expect(await onHand("OIL-1L")).toBe(before + 100);
  // Also: a delivery that was saved must never be reported as an error, even with no Workflow left to tell.
  expect(succeeded(received)).toBe(1);
});

test("three orders for the same product at once: one is created, the others are shown it", async () => {
  const orders = await Promise.all([staff, manager, staff].map((who) =>
    run(who, "create_purchase_order", { supplier: "Clean Home Supplies", lines: [{ product: "SOAP-1L", quantity: 36 }] })));
  const created = orders.filter((r) => !r.isError);
  expect(created).toHaveLength(1);
  for (const refused of orders.filter((r) => r.isError)) {
    expect(refused.structuredContent.already_ordered[0].po_id).toBe(created[0].structuredContent.po_id);
  }
});

test("two orders naming the same two products in opposite order don't block each other", async () => {
  const lines = [{ product: "FLOUR-10KG", quantity: 5 }, { product: "LENTIL-1KG", quantity: 5 }];
  const orders = await Promise.all([
    run(staff, "create_purchase_order", { supplier: "Punjab Grain Traders", lines }),
    run(manager, "create_purchase_order", { supplier: "Punjab Grain Traders", lines: [...lines].reverse() }),
  ]);
  expect(succeeded(orders)).toBe(1);
  expect(orders.find((r) => r.isError).structuredContent.already_ordered).toHaveLength(2);
});

test("cancelling an order while it is being received: either it is cancelled or the stock is added, never both", async () => {
  for (let round = 0; round < 3; round++) {
    const poId = await sentOrder("BLEACH-1L", 24);
    const before = await onHand("BLEACH-1L");
    const reason = "Ordered by mistake";
    // The manager has already confirmed by typing the number, so only the final step races with the delivery.
    const asked = await run(manager, "cancel_purchase_order", { po_id: poId, reason });
    const token = asked.structuredContent.confirmation_token;
    const [cancelled, received] = await Promise.all([
      run(manager, "cancel_purchase_order", { po_id: poId, reason, confirmation_token: token }),
      run(staff, "receive_purchase_order", { po_id: poId }),
    ]);
    const { status } = (await run(staff, "get_purchase_order", { po_id: poId })).structuredContent;
    expect(await onHand("BLEACH-1L")).toBe(status === "received" ? before + 24 : before);
    expect(succeeded([cancelled, received])).toBe(1);
  }
});
