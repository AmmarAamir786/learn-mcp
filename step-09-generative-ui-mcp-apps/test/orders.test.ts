import { beforeAll, expect, test } from "vitest";
import { asOwner } from "./database";
import { callTool as callToolAs, companyOf, connect, giveDemoSales } from "./helpers";

// One person whose company has the demo sales. This file creates orders, so it uses its own company.
let token: string;
let orgId: string;
beforeAll(async () => {
  token = (await connect("orders@example.com")).token;
  orgId = await companyOf("orders@example.com");
  await giveDemoSales(orgId);
});

async function callTool(name: string, args: Record<string, unknown> = {}) {
  return (await callToolAs(token, name, args)).result;
}

async function countOrders() {
  const { rows } = await asOwner((client) => client.query("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [orgId]));
  return rows[0].n as number;
}

test("list_orders pages through every order once, newest first", async () => {
  const seen: number[] = [];
  const dates: string[] = [];
  let cursor: string | undefined;
  let pages = 0;
  do {
    const page = (await callTool("list_orders", { limit: 25, ...(cursor ? { cursor } : {}) })).structuredContent;
    expect(page.orders.length).toBeLessThanOrEqual(25);
    for (const order of page.orders) {
      seen.push(order.order_id);
      dates.push(order.date);
    }
    cursor = page.nextCursor ?? undefined;
    pages++;
  } while (cursor && pages < 50);
  expect(seen.length).toBe(await countOrders());
  expect(new Set(seen).size).toBe(seen.length);
  expect([...dates].sort().reverse()).toEqual(dates);
});

// Some clients only read the text, so the text must carry the cursor too (found testing in Claude).
test("list_orders puts the cursor in the text, for clients that only read text", async () => {
  const result = await callTool("list_orders", { limit: 5 });
  const text = result.content.map((c: { text?: string }) => c.text ?? "").join(" ");
  expect(result.structuredContent.nextCursor).toBeTruthy();
  expect(text).toContain(result.structuredContent.nextCursor);
});

test("list_orders filters by date, customer and product", async () => {
  const { orders } = (await callTool("list_orders", { from: "2026-11-01", to: "2026-11-30", limit: 50 })).structuredContent;
  expect(orders.length).toBeGreaterThan(0);
  for (const order of orders) expect(order.date.startsWith("2026-11")).toBe(true);

  const zain = (await callTool("list_orders", { customer: "zain", limit: 50 })).structuredContent.orders;
  expect(zain.length).toBeGreaterThan(0);
  for (const order of zain) expect(order.customer).toBe("Zain Store");

  const oil = (await callTool("list_orders", { product: "Cooking Oil", limit: 5 })).structuredContent.orders;
  const first = (await callTool("get_order", { order_id: oil[0].order_id })).structuredContent;
  expect(first.lines.map((line: { product: string }) => line.product)).toContain("Cooking Oil 1L");
});

test("a broken cursor gets a clear error, not a crash", async () => {
  const reply = await callTool("list_orders", { cursor: "not-a-real-cursor" });
  expect(reply.isError).toBe(true);
  expect(reply.content[0].text).toContain("cursor");
});

test("get_sales_summary totals match the database", async () => {
  const { rows } = await asOwner((client) =>
    client.query("SELECT sum(quantity * unit_price)::float8 AS total FROM order_items WHERE org_id = $1", [orgId]),
  );
  for (const by of ["month", "product", "customer"]) {
    const summary = (await callTool("get_sales_summary", { by })).structuredContent;
    expect(summary.totalRevenue).toBe(rows[0].total);
    expect(summary.groups.length).toBeLessThanOrEqual(24);
  }
});

test("create_order saves the order and copies today's price", async () => {
  const before = await countOrders();
  const reply = await callTool("create_order", {
    customer: "zain store",
    items: [
      { product: "Cooking Oil 1L", quantity: 3 },
      { product: "basmati rice 5kg", quantity: 1 },
    ],
  });
  expect(reply.isError).toBeFalsy();
  const created = reply.structuredContent;
  expect(created.customer).toBe("Zain Store");
  expect(created.lines).toContainEqual({ product: "Cooking Oil 1L", quantity: 3, unit_price: 640, line_total: 1920 });
  expect(await countOrders()).toBe(before + 1);

  // The saved order reads back the same, with the price copied into order_items.
  const saved = (await callTool("get_order", { order_id: created.order_id })).structuredContent;
  expect(saved.total).toBe(created.total);
});

test("create_order refuses bad input clearly and saves nothing", async () => {
  const before = await countOrders();
  const cases: [Record<string, unknown>, string][] = [
    [{ customer: "Nobody Traders", items: [{ product: "Cooking Oil 1L", quantity: 1 }] }, "No customer"],
    [{ customer: "Zain Store", items: [{ product: "Cooking Oil 1L", quantity: 1 }, { product: "Gold Bar", quantity: 1 }] }, "Gold Bar"],
    [{ customer: "Zain Store", items: [{ product: "Cooking Oil 1L", quantity: 1 }, { product: "cooking oil 1l", quantity: 2 }] }, "only once"],
    [{ customer: "Zain Store", items: [{ product: "Cooking Oil 1L", quantity: 1 }], order_date: "2999-01-01" }, "future"],
  ];
  for (const [args, words] of cases) {
    const reply = await callTool("create_order", args);
    expect(reply.isError).toBe(true);
    expect(reply.content[0].text).toContain(words);
  }
  // Schema checks: no items, a zero quantity and a huge quantity are refused before any code runs.
  for (const items of [[], [{ product: "Cooking Oil 1L", quantity: 0 }], [{ product: "Cooking Oil 1L", quantity: 1e9 }]]) {
    const reply = await callToolAs(token, "create_order", { customer: "Zain Store", items });
    expect(reply.error ?? reply.result.isError).toBeTruthy();
  }
  expect(await countOrders()).toBe(before);
});

test("an order that doesn't exist and another company's order get the same answer", async () => {
  const other = (await connect("other-orders@example.com")).token;
  await giveDemoSales(await companyOf("other-orders@example.com"));
  const missing = await callToolAs(other, "get_order", { order_id: 999999 });
  // Both companies have the demo orders, so make a new order that only this company has.
  const created = (await callTool("create_order", { customer: "Zain Store", items: [{ product: "Cooking Oil 1L", quantity: 1 }] })).structuredContent;
  const guessed = await callToolAs(other, "get_order", { order_id: created.order_id });
  expect(guessed.result.isError).toBe(true);
  expect(guessed.result.content[0].text.replace(String(created.order_id), "N")).toBe(
    missing.result.content[0].text.replace("999999", "N"),
  );
});
