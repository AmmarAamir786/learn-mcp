// The data matrix (book lesson 19.12): act as one company against every table and every tool,
// and find nothing of another company's. Company A and company B both have the demo sales,
// and B also has a customer, product and order that only B has, so a leak is easy to spot.
import { beforeAll, describe, expect, test } from "vitest";
import { asApp, asOwner } from "./database";
import { callTool, companyOf, connect, giveDemoSales } from "./helpers";
import { embedProducts, givePolicies } from "./policies";

const TABLES = ["customers", "categories", "products", "orders", "order_items", "staging.flat_sales", "tenants", "company_settings", "policy_documents", "policy_passages", "company_playbooks", "imports", "import_rows", "reports", "event_outbox", "audit_log"];
// The server may only read the old spreadsheet, so a write there is refused even before row-level security.
const READ_ONLY = ["staging.flat_sales", "tenants"];
// Tables the server may add to but never change (append-only), so an UPDATE is refused outright.
const NO_UPDATE = ["audit_log"];
const B_ONLY = "Rival Only Traders";

let tokenA: string;
let orgA: string;
let orgB: string;
let rivalOrder: number;

beforeAll(async () => {
  tokenA = (await connect("matrix-a@example.com")).token;
  orgA = await companyOf("matrix-a@example.com");
  await connect("matrix-b@example.com");
  orgB = await companyOf("matrix-b@example.com");
  await giveDemoSales(orgA);
  await giveDemoSales(orgB);
  await embedProducts(orgA);
  await givePolicies(tokenA, "a");
  await givePolicies((await connect("matrix-b@example.com")).token, "b");
  // Settings and a tenants row for both, so every table has rows of each company.
  await asOwner(async (client) => {
    for (const org of [orgA, orgB]) {
      await client.query("INSERT INTO company_settings (org_id, updated_by) VALUES ($1, 'test')", [org]);
      await client.query("INSERT INTO company_playbooks (org_id, updated_by) VALUES ($1, 'test')", [org]);
      const importId = crypto.randomUUID();
      await client.query("INSERT INTO imports (org_id, import_id, user_id, total_rows) VALUES ($1, $2, 'test', 1)", [org, importId]);
      await client.query("INSERT INTO event_outbox (org_id, name, data) VALUES ($1, 'order.created', '{}')", [org]);
      await client.query("INSERT INTO audit_log (org_id, user_id, tool, outcome, request_id) VALUES ($1, 'test', 'test', 'ok', gen_random_uuid())", [org]);
      await client.query("INSERT INTO reports (org_id, report_id, user_id, year, to_year) VALUES ($1, $2, 'test', 2026, 2026)", [org, crypto.randomUUID()]);
      await client.query("INSERT INTO import_rows (org_id, import_id, row_number, ok, reason) VALUES ($1, $2, 1, false, 'test')", [org, importId]);
      await client.query("INSERT INTO tenants (org_id, tier, database_binding) VALUES ($1, 'shared', 'HYPERDRIVE')", [org]);
    }
  });
  // Rows that only company B has.
  rivalOrder = await asOwner(async (client) => {
    await client.query("INSERT INTO customers (org_id, name, email, city) VALUES ($1, $2, 'rival@example.com', 'Quetta')", [orgB, B_ONLY]);
    await client.query("INSERT INTO categories (org_id, name) VALUES ($1, 'Rival Category')", [orgB]);
    await client.query(
      "INSERT INTO products (org_id, category_id, name, price) SELECT $1, category_id, 'Rival Only Product', 999 FROM categories WHERE org_id = $1 AND name = 'Rival Category'",
      [orgB],
    );
    const { rows } = await client.query(
      "INSERT INTO orders (org_id, customer_id, order_date) SELECT $1, customer_id, '2026-12-01' FROM customers WHERE org_id = $1 AND name = $2 RETURNING order_id",
      [orgB, B_ONLY],
    );
    await client.query(
      "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) SELECT $1, $2, product_id, 5, 999 FROM products WHERE org_id = $1 AND name = 'Rival Only Product'",
      [orgB, rows[0].order_id],
    );
    return rows[0].order_id as number;
  });
});

describe.each(TABLES)("table %s, as company A", (table) => {
  const refusal = READ_ONLY.includes(table) || NO_UPDATE.includes(table) ? "permission denied" : "row-level security";

  test("reads only A's rows, and does see them", async () => {
    const { rows } = await asApp(orgA, (client) => client.query(`SELECT DISTINCT org_id FROM ${table}`));
    expect(rows).toEqual([{ org_id: orgA }]);
  });

  test("can't write a row for company B", async () => {
    // Copy one of A's rows and relabel it as B's. WITH CHECK must refuse it.
    const insert = asApp(orgA, (client) =>
      client.query(`INSERT INTO ${table} SELECT (json_populate_record(t, json_build_object('org_id', $1::text))).* FROM ${table} AS t LIMIT 1`, [orgB]),
    );
    // A table whose ID column is GENERATED ALWAYS refuses the copied ID even before row-level security.
    await expect(insert).rejects.toThrow(READ_ONLY.includes(table) ? refusal : /row-level security|cannot insert a non-DEFAULT value/);
  });

  test("can't move its own row to company B", async () => {
    await expect(asApp(orgA, (client) => client.query(`UPDATE ${table} SET org_id = $1`, [orgB]))).rejects.toThrow(refusal);
  });

  test("can't change or delete B's rows", async () => {
    // Each statement either changes nothing (row-level security hides B's rows)
    // or is refused outright (the server's role may not UPDATE or DELETE this table at all).
    for (const sql of [`UPDATE ${table} SET org_id = org_id WHERE org_id = $1`, `DELETE FROM ${table} WHERE org_id = $1`]) {
      const changed = await asApp(orgA, (client) => client.query(sql, [orgB])).then(
        (result) => result.rowCount,
        (error: Error) => (error.message.includes("permission denied") ? 0 : Promise.reject(error)),
      );
      expect(changed, sql).toBe(0);
    }
  });
});

// Every tool, called as company A. Each must show A's own data (so a query that skipped forTenant,
// and so saw nothing, is caught) and nothing that only B has.
// "any" on purpose: every tool returns its own shape, and each check below reads the fields it needs.
type Result = { isError?: boolean; structuredContent?: any };
const TOOL_CALLS: [string, Record<string, unknown>, (result: Result) => boolean][] = [
  ["describe_schema", {}, (r) => r.structuredContent.tables.every((t: { rows: number }) => t.rows > 0)],
  ["explain_old_spreadsheet", {}, (r) => r.structuredContent.revenueByCity.length > 0],
  ["list_orders", { limit: 50 }, (r) => r.structuredContent.orders.length === 50],
  ["list_orders", { customer: "Rival" }, (r) => r.structuredContent.orders.length === 0],
  ["get_order", { order_id: 1147 }, (r) => r.structuredContent.lines.length > 0],
  ["get_sales_summary", { by: "customer" }, (r) => r.structuredContent.groups.length > 0],
  ["get_sales_summary", { by: "product" }, (r) => r.structuredContent.groups.length > 0],
  ["get_sales_summary", { by: "month" }, (r) => r.structuredContent.groups.length > 0],
  ["answer_business_question", { question: "best_customers" }, (r) => r.structuredContent.rows.length > 0],
  ["answer_business_question", { question: "slowest_products" }, (r) => r.structuredContent.rows.length > 0],
  ["list_company_members", {}, (r) => r.structuredContent.members.length === 1],
  ["list_my_companies", {}, (r) => r.structuredContent.companies.length === 1 && r.structuredContent.companies[0].current],
  ["get_company_settings", {}, (r) => r.structuredContent.currency === "PKR"],
  ["search_sales_policy", { question: "How big a discount can I give without asking my manager?" }, (r) => r.structuredContent.passages.length > 0],
  ["find_products", { need: "rice for biryani" }, (r) => r.structuredContent.products.length > 0],
  ["list_policy_documents", {}, (r) => r.structuredContent.documents.length === 3],
  ["open_order_form", {}, (r) => r.structuredContent.customers.includes("Zain Store")],
  ["show_dashboard", { intent: "customers", from: "2025-01-01", to: "2026-12-31" }, (r) => r.structuredContent.blocks.length > 0],
];

test.each(TOOL_CALLS)("tool %s %j as company A shows A's data and nothing of B's", async (name, args, showsMine) => {
  const reply = (await callTool(tokenA, name, args)).result;
  const everything = JSON.stringify(reply);
  expect(everything).not.toContain("Rival Only");
  // Only company B's policies mention Ramadan.
  expect(everything).not.toContain("Ramadan");
  expect(everything).not.toContain("matrix-b@");
  expect(everything).not.toContain(orgB);
  expect(reply.isError ?? false, `${name} should answer without an error`).toBe(false);
  expect(showsMine(reply), `${name} should show company A's own data`).toBe(true);
});

test("A's tools see all of A's orders, no more and no fewer", async () => {
  const { rows } = await asOwner((client) => client.query("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [orgA]));
  const summary = (await callTool(tokenA, "get_sales_summary", { by: "month" })).result.structuredContent;
  const orders = summary.groups.reduce((sum: number, group: { orders: number }) => sum + group.orders, 0);
  expect(orders).toBe(rows[0].n);
});

test("A can't open B's own order, or order for B's customer", async () => {
  expect((await callTool(tokenA, "get_order", { order_id: rivalOrder })).result.isError).toBe(true);
  const reply = (await callTool(tokenA, "create_order", { customer: B_ONLY, items: [{ product: "Rival Only Product", quantity: 1 }] })).result;
  expect(reply.isError).toBe(true);
  expect(reply.content[0].text).toContain("No customer");
});
