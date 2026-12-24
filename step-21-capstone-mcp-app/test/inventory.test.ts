// Stockroom Inventory's core tools, as staff and as a manager.
import { env } from "cloudflare:workers";
import { beforeAll, expect, test } from "vitest";
import { callTool, companyOf, connect, giveSampleInventory, readReply, send, userIdOf } from "./helpers";

let manager: string;
let staff: string;
let orgId: string;
beforeAll(async () => {
  manager = (await connect("inv-manager@example.com")).token;
  orgId = await companyOf("inv-manager@example.com");
  await giveSampleInventory(orgId);
  await connect("inv-staff@example.com");
  await env.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)")
    .bind(crypto.randomUUID(), orgId, await userIdOf("inv-staff@example.com"), new Date().toISOString())
    .run();
  staff = (await connect("inv-staff@example.com", orgId)).token;
});

const run = async (token: string, name: string, args: Record<string, unknown> = {}) => (await callTool(token, name, args)).result;

test("the server offers the inventory tools, with the right annotations", async () => {
  const { tools } = (await readReply(await send(manager, "tools/list"))).result;
  const names = tools.map((t: { name: string }) => t.name).sort();
  expect(names).toEqual([
    "add_to_po_draft", "approve_purchase_order", "cancel_purchase_order", "clear_po_draft", "create_purchase_order",
    "get_company_settings", "get_product", "get_purchase_order", "invite_member", "list_audit_log", "list_company_members",
    "list_my_companies", "list_purchase_orders", "list_stock", "list_suppliers", "open_reorder_form", "receive_purchase_order",
    "record_stock_movement", "remove_member", "save_product", "save_supplier", "show_inventory_dashboard", "submit_po_draft",
    "update_company_settings", "view_po_draft",
  ]);
  for (const tool of tools) {
    expect(typeof tool.annotations.readOnlyHint, tool.name).toBe("boolean");
    expect(tool.annotations.title, tool.name).toBeTruthy();
  }
  expect(tools.find((t: { name: string }) => t.name === "cancel_purchase_order").annotations.destructiveHint).toBe(true);
});

test("list_stock shows stock on hand and marks what's running low", async () => {
  const { products, low } = (await run(staff, "list_stock")).structuredContent;
  expect(products).toHaveLength(10);
  const oil = products.find((p: { sku: string }) => p.sku === "OIL-1L");
  expect(oil.on_hand).toBe(25); // 150 counted, 125 sold
  expect(low).toBeGreaterThan(0);
  const lowOnly = (await run(staff, "list_stock", { low_only: true })).structuredContent.products;
  expect(lowOnly.every((p: { on_hand: number; reorder_level: number }) => p.on_hand <= p.reorder_level)).toBe(true);
});

test("stock movements: a sale, an adjustment and a count, and no stock below zero", async () => {
  expect((await run(staff, "record_stock_movement", { product: "TEA-500G", reason: "sale", quantity: 4 })).isError).toBeFalsy();
  const tea = (await run(staff, "get_product", { product: "tea-500g" })).structuredContent;
  expect(tea.on_hand).toBe(70 - 30 + 24 - 4);
  // Found in the browser check: "order from its usual supplier" needs the supplier's name, not only its ID.
  expect(tea.supplier).toBe("Karachi Foods Wholesale");
  // The client's acceptance test 8: the history says who made the change, what, how much and when.
  expect(tea.movements[0]).toMatchObject({ by: "inv-staff", reason: "sale", quantity: -4, time: expect.stringMatching(/^\d\d:\d\d$/) });
  expect(tea.movements.at(-1).by).toBe("sample data");
  expect(tea.movements[0].user_id).toBeUndefined(); // the name, not the internal ID
  await run(staff, "record_stock_movement", { product: "Black Tea 500g", reason: "count", quantity: 55 });
  expect((await run(staff, "get_product", { product: "TEA-500G" })).structuredContent.on_hand).toBe(55);
  const tooMany = await run(staff, "record_stock_movement", { product: "TEA-500G", reason: "sale", quantity: 999 });
  expect(tooMany.content[0].text).toContain("There are only 55");
});

// Found by the evals: the model looked up the exact name first, because only "Cooking Oil 1L" worked.
test("a product can be named by part of its name, but only when that part matches one product", async () => {
  expect((await run(staff, "get_product", { product: "cooking oil" })).structuredContent.sku).toBe("OIL-1L");
  expect((await run(staff, "get_product", { product: "BLACK TEA" })).structuredContent.sku).toBe("TEA-500G");
  const ambiguous = await run(staff, "get_product", { product: "oil" }); // Cooking Oil 1L and Olive Oil 500ml
  expect(ambiguous.isError).toBe(true);
  expect(ambiguous.content[0].text).toContain("more than one product");
});

test("staff can't change products or suppliers; a manager can", async () => {
  const product = { sku: "SUGAR-1KG", name: "Sugar 1kg", unit: "bag", reorder_level: 10, reorder_qty: 30, unit_cost: 150, supplier: "Punjab Grain Traders" };
  expect((await run(staff, "save_product", product)).content[0].text).toContain("403");
  expect((await run(manager, "save_product", product)).isError).toBeFalsy();
  expect((await run(staff, "save_supplier", { name: "New Supplier" })).content[0].text).toContain("403");
  expect((await run(manager, "save_supplier", { name: "New Supplier", lead_days: 2 })).isError).toBeFalsy();
  expect((await run(staff, "list_suppliers")).structuredContent.suppliers.map((s: { name: string }) => s.name)).toContain("New Supplier");
});

test("the reorder form suggests what's low, less what's already on order", async () => {
  const { items } = (await run(staff, "open_reorder_form")).structuredContent;
  const oil = items.find((i: { sku: string }) => i.sku === "OIL-1L");
  expect(oil).toMatchObject({ supplier: "Karachi Foods Wholesale", suggested: 120 });
});

test("the dashboard shows stock value, low items, open orders and best sellers", async () => {
  const { blocks } = (await run(manager, "show_inventory_dashboard")).structuredContent;
  expect(blocks.find((b: { label?: string }) => b.label === "Stock value").value).toBeGreaterThan(0);
  expect(blocks.some((b: { type: string }) => b.type === "chart")).toBe(true);
});

test("invalid input is refused before any code runs", async () => {
  for (const [name, args] of [
    ["save_product", { sku: "bad sku", name: "x", reorder_level: 1, reorder_qty: 1, unit_cost: 1 }],
    ["record_stock_movement", { product: "OIL-1L", reason: "sale", quantity: 0 }],
    ["record_stock_movement", { product: "OIL-1L", reason: "theft", quantity: 1 }],
    ["create_purchase_order", { supplier: "Karachi Foods Wholesale", lines: [] }],
    ["list_stock", { search: "x".repeat(200) }],
  ] as const) {
    const reply = await callTool(manager, name, args);
    expect(reply.error ?? reply.result.isError, name).toBeTruthy();
  }
});
