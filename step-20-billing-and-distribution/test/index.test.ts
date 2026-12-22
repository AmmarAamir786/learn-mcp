import { beforeAll, expect, test } from "vitest";
import { asOwner } from "./database";
import { questionNames } from "../src/questions";
import { callTool as callToolAs, companyOf, connect, giveDemoSales, readReply, send } from "./helpers";

// One person whose company has the demo sales.
let token: string;
let orgId: string;
beforeAll(async () => {
  token = (await connect("sales@example.com")).token;
  orgId = await companyOf("sales@example.com");
  await giveDemoSales(orgId);
});

async function callTool(name: string, args: Record<string, unknown> = {}) {
  return (await callToolAs(token, name, args)).result;
}

async function ask(question: string, period: { from?: string; to?: string } = {}) {
  return (await callTool("answer_business_question", { question, ...period })).structuredContent.rows;
}

const WRITES = ["create_order", "update_company_settings", "invite_member", "remove_member", "add_policy_document", "update_company_playbook", "add_to_draft", "clear_draft", "submit_draft", "bulk_import_orders", "start_sales_report", "approve_report", "generate_sales_report", "confirm_sales_report", "upgrade_plan"];

test("the server offers its tools, and only the write tools are marked as writing", async () => {
  const { tools } = (await readReply(await send(token, "tools/list"))).result;
  expect(tools.map((tool: { name: string }) => tool.name).sort()).toEqual([
    "add_policy_document",
    "add_to_draft",
    "answer_business_question",
    "approve_report",
    "bulk_import_orders",
    "clear_draft",
    "confirm_sales_report",
    "create_order",
    "describe_schema",
    "explain_old_spreadsheet",
    "find_products",
    "generate_sales_report",
    "get_company_settings",
    "get_import_status",
    "get_my_plan",
    "get_order",
    "get_report_status",
    "get_sales_summary",
    "invite_member",
    "list_audit_log",
    "list_company_members",
    "list_my_companies",
    "list_orders",
    "list_policy_documents",
    "list_recent_events",
    "open_order_form",
    "remove_member",
    "search_sales_policy",
    "show_dashboard",
    "start_sales_report",
    "submit_draft",
    "update_company_playbook",
    "update_company_settings",
    "upgrade_plan",
    "view_draft",
  ]);
  for (const tool of tools) expect(tool.annotations.readOnlyHint, tool.name).toBe(!WRITES.includes(tool.name));
  expect(tools.find((tool: { name: string }) => tool.name === "remove_member").annotations.destructiveHint).toBe(true);
});

test("describe_schema shows the tables and how they connect", async () => {
  const { tables } = (await callTool("describe_schema")).structuredContent;
  const items = tables.find((table: { table: string }) => table.table === "order_items");
  expect(items.columns).toContain("unit_price numeric(10,2)");
  expect(items.rules).toContain("PRIMARY KEY (org_id, order_id, product_id)");
  expect(items.rules).toContain("FOREIGN KEY (org_id, order_id) REFERENCES orders(org_id, order_id)");
  expect(items.rows).toBe(286);
});

test.each(questionNames)("the question %s has an answer", async (question) => {
  expect((await ask(question)).length).toBeGreaterThan(0);
});

test("a period limits the answer", async () => {
  const months = await ask("monthly_revenue", { from: "2026-10-01", to: "2026-11-30" });
  expect(months.map((row: { month: string }) => row.month)).toEqual(["2026-10", "2026-11"]);
});

test("the monthly totals add up to every order line in the database", async () => {
  const months: { revenue: number }[] = await ask("monthly_revenue");
  const total = await asOwner((client) =>
    client.query("SELECT sum(quantity * unit_price)::float8 AS total FROM order_items WHERE org_id = $1", [orgId]),
  );
  expect(months.reduce((sum, month) => sum + month.revenue, 0)).toBe(total.rows[0].total);
});

test("old sales keep their old price", async () => {
  expect(await ask("price_changes")).toContainEqual({ product: "Cooking Oil 1L", lowest_sold_at: 590, highest_sold_at: 640, price_now: 640 });
});

test("explain_old_spreadsheet finds the customer with two cities", async () => {
  const result = (await callTool("explain_old_spreadsheet")).structuredContent;
  expect(result.customersWithTwoCities).toEqual([{ customer: "Zain Store", spreadsheet_cities: "Karachi and Lahore", table_city: "Lahore" }]);
  expect(result.cellsWithSeveralProducts).toHaveLength(3);
  expect(result.customersWithOneOrder.map((row: { customer: string }) => row.customer)).toContain("Murree Tea House");
  const lahore = result.revenueByCity.find((row: { city: string }) => row.city === "Lahore");
  expect(lahore.tables).toBeGreaterThan(lahore.spreadsheet);
});

test("SQL and unknown questions are refused", async () => {
  for (const args of [{ question: "SELECT * FROM customers" }, { question: "top_products", from: "2026-01-01'; DROP TABLE orders" }]) {
    const reply = await callToolAs(token, "answer_business_question", args);
    expect(reply.error ?? reply.result.isError).toBeTruthy();
  }
});

test("another company sees none of these sales", async () => {
  const rival = (await connect("rival-sales@example.com")).token;
  for (const question of questionNames) {
    const reply = await callToolAs(rival, "answer_business_question", { question });
    expect(reply.result.structuredContent.rows).toEqual([]);
  }
  expect((await callToolAs(rival, "explain_old_spreadsheet")).result.isError).toBe(true);
  const { tables } = (await callToolAs(rival, "describe_schema")).result.structuredContent;
  expect(tables.every((table: { rows: number }) => table.rows === 0)).toBe(true);
});

test("an order can't point at another company's customer", async () => {
  const insert = asOwner((client) =>
    client.query("INSERT INTO orders (org_id, customer_id, order_date) SELECT 'rival', customer_id, '2026-12-01' FROM customers WHERE org_id = $1 LIMIT 1", [orgId]),
  );
  await expect(insert).rejects.toThrow("foreign key");
});
