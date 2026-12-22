// The MCP Apps widgets: each widget tool names its ui:// resource, the resource is a self-contained
// HTML page with the MCP Apps MIME type, and the order form only ever offers the caller's own data.
import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { beforeAll, expect, test } from "vitest";
import { asOwner } from "./database";
import { callTool, companyOf, connect, giveDemoSales, readReply, send } from "./helpers";

let token: string;
beforeAll(async () => {
  token = (await connect("widgets@example.com")).token;
  await giveDemoSales(await companyOf("widgets@example.com"));
});

const WIDGET_TOOLS = { list_orders: "orders-table", get_sales_summary: "sales-chart", open_order_form: "order-form", generate_sales_report: "task-status", show_dashboard: "dashboard", get_my_plan: "plan" };

test("each widget tool names its widget, and only those tools do", async () => {
  const { tools } = (await readReply(await send(token, "tools/list"))).result;
  for (const tool of tools) {
    const widget = WIDGET_TOOLS[tool.name as keyof typeof WIDGET_TOOLS];
    expect(tool._meta?.ui?.resourceUri, tool.name).toBe(widget ? `ui://stockroom/${widget}.html` : undefined);
  }
});

test("each widget is one self-contained HTML page with the MCP Apps type", async () => {
  for (const widget of Object.values(WIDGET_TOOLS)) {
    const uri = `ui://stockroom/${widget}.html`;
    const { contents } = (await readReply(await send(token, "resources/read", { uri }, uri))).result;
    expect(contents[0].mimeType).toBe(RESOURCE_MIME_TYPE);
    expect(contents[0].text).toContain('<div id="root">');
    // Nothing is loaded from elsewhere: the host's sandbox would block it.
    expect(contents[0].text).not.toMatch(/<script[^>]+src=|<link[^>]+href=/);
  }
});

test("the order form offers the company's own customers and products, and pre-selects only a real one", async () => {
  const other = (await connect("widgets-other@example.com")).token;
  const otherOrg = await companyOf("widgets-other@example.com");
  await giveDemoSales(otherOrg);
  await asOwner(async (client) => {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [otherOrg]);
    await client.query("INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Only In Other Company', 'other@example.com', 'Sukkur')", [otherOrg]);
    await client.query("COMMIT");
  });
  const form = (await callTool(token, "open_order_form", { customer: "zain store" })).result.structuredContent;
  expect(form.customer).toBe("Zain Store");
  expect(form.customers).not.toContain("Only In Other Company");
  expect(form.products).toContainEqual({ name: "Cooking Oil 1L", price: 640 });
  const guessed = (await callTool(token, "open_order_form", { customer: "Only In Other Company" })).result.structuredContent;
  expect(guessed.customer).toBeNull();
  expect((await callTool(other, "open_order_form")).result.structuredContent.customers).toContain("Only In Other Company");
});
