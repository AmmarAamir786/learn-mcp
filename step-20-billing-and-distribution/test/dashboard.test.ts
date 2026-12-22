// The intent-driven dashboard: each intent gets the right blocks, filled with the company's own live data.
import { beforeAll, expect, test } from "vitest";
import { INTENTS } from "../src/dashboard";
import { asOwner } from "./database";
import { callTool, companyOf, connect, giveDemoSales } from "./helpers";

let token: string;
let orgId: string;
beforeAll(async () => {
  token = (await connect("dashboard@example.com")).token;
  orgId = await companyOf("dashboard@example.com");
  await giveDemoSales(orgId);
});

const show = async (args: Record<string, unknown>, as = token) => (await callTool(as, "show_dashboard", args)).result;

test.each(INTENTS)("the %s intent returns blocks for the widget", async (intent) => {
  const reply = await show({ intent, from: "2025-12-01", to: "2026-11-30" });
  expect(reply.isError).toBeFalsy();
  expect(reply.structuredContent.intent).toBe(intent);
  expect(reply.structuredContent.blocks.length).toBeGreaterThan(0);
  expect(reply.content[0].text.length).toBeGreaterThan(10); // a text version for clients without widgets
});

test("the overview's KPIs match the database for the same period", async () => {
  const { blocks } = (await show({ intent: "overview", from: "2026-01-01", to: "2026-11-30" })).structuredContent;
  const { rows } = await asOwner((client) =>
    client.query(
      `SELECT sum(i.quantity * i.unit_price)::float8 AS revenue, count(DISTINCT o.order_id)::int AS orders
       FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
       WHERE o.org_id = $1 AND o.order_date BETWEEN '2026-01-01' AND '2026-11-30'`,
      [orgId],
    ),
  );
  expect(blocks.find((b: { label?: string }) => b.label === "Revenue").value).toBe(rows[0].revenue);
  expect(blocks.find((b: { label?: string }) => b.label === "Orders").value).toBe(rows[0].orders);
  expect(blocks.some((b: { type: string }) => b.type === "chart")).toBe(true);
});

// Found testing in Claude: November compared with the 30 days before it (leaving out 1 October), and a
// year-to-date overview compared with a year that held only one month of data.
test("KPI changes compare whole months with whole months, and only over the company's history", async () => {
  const month = async (a: string, b: string) =>
    (await asOwner((client) => client.query(
      `SELECT sum(i.quantity * i.unit_price)::float8 AS revenue FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
       WHERE o.org_id = $1 AND o.order_date BETWEEN $2 AND $3`, [orgId, a, b]))).rows[0].revenue;
  const november = await month("2026-11-01", "2026-11-30"), october = await month("2026-10-01", "2026-10-31");
  const review = (await show({ intent: "month_review", from: "2026-11-01", to: "2026-11-30" })).structuredContent.blocks;
  const revenue = review.find((b: { label?: string }) => b.label === "Revenue");
  expect(revenue.change).toBeCloseTo(((november - october) / october) * 100, 6);
  const overview = (await show({ intent: "overview", from: "2026-01-01", to: "2026-12-22" })).structuredContent.blocks;
  expect(overview.find((b: { label?: string }) => b.label === "Revenue").change).toBeNull();
});

test("the monthly review compares with the playbook's target when one is set", async () => {
  const before = (await show({ intent: "month_review", from: "2026-11-01", to: "2026-11-30" })).structuredContent.blocks;
  expect(before.some((b: { type: string; text?: string }) => b.type === "note" && b.text?.includes("No monthly target"))).toBe(true);
  await callTool(token, "update_company_playbook", { monthly_sales_target: 100000 });
  const after = (await show({ intent: "month_review", from: "2026-11-01", to: "2026-11-30" })).structuredContent.blocks;
  expect(after.find((b: { label?: string }) => b.label === "% of monthly target").value).toBeGreaterThan(0);
});

test("another company's dashboard shows none of this company's data", async () => {
  const other = (await connect("dashboard-other@example.com")).token;
  const { blocks } = (await show({ intent: "overview", from: "2025-01-01", to: "2026-12-31" }, other)).structuredContent;
  expect(blocks.find((b: { label?: string }) => b.label === "Revenue").value).toBe(0);
  expect(JSON.stringify(blocks)).not.toContain("Zain Store");
});

test("a period that runs backwards is refused", async () => {
  expect((await show({ intent: "overview", from: "2026-12-01", to: "2026-01-01" })).isError).toBe(true);
});
