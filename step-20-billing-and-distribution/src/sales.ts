import type { Client } from "./db";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "./db";
import { announce, recordOrderEvents } from "./events";
import type { TenantContext } from "./tenant";
import {
  COMPARE,
  DESCRIBE,
  FIND_CUSTOMER,
  FIND_PRODUCTS,
  FORM_CUSTOMERS,
  FORM_PRODUCTS,
  GET_ORDER,
  INSERT_ITEMS,
  INSERT_ORDER,
  LIST_ORDERS,
  ONE_ORDER,
  SEVERAL_PRODUCTS,
  summaryGroups,
  summarySql,
  TWO_CITIES,
} from "./queries";
import { questionNames, questionSql } from "./questions";
import { widgetMeta } from "./widgets";

const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

// One row of an answer, such as { month: "2026-11", revenue: 1000 }.
const rowSchema = z.record(z.string(), z.union([z.string(), z.number()]));

function rowsAsText(rows: z.infer<typeof rowSchema>[]) {
  return rows.map((row) => `- ${Object.entries(row).map(([name, value]) => `${name}: ${value}`).join(", ")}`).join("\n");
}

// A clear error the model can read and act on, such as "this customer doesn't exist, check the name".
function problem(text: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text }] };
}

// Runs a tool's work. If something unexpected fails (the database is down, say), the model gets a short,
// safe message. The log keeps only the tool's name and the error code: never rows, names or parameters.
function safely<Args>(tool: string, work: (args: Args) => Promise<CallToolResult>) {
  return async (args: Args): Promise<CallToolResult> => {
    try {
      return await work(args);
    } catch (error) {
      const code = (error as { code?: string }).code ?? "unknown";
      console.error(JSON.stringify({ tool, error: "tool_failed", code }));
      return problem("Something went wrong on the server, so nothing was changed. Please try again in a moment.");
    }
  };
}

// Escapes % and _ so a name like "50%" is searched for as written, not as a pattern.
function likeText(text: string | undefined) {
  return text === undefined ? null : text.replace(/[\\%_]/g, (character) => `\\${character}`);
}

// A page cursor is the date and ID of the last order the model saw, packed into one short string.
const cursorSchema = z.object({ date: z.iso.date(), id: z.number().int().positive() });
function makeCursor(date: string, id: number) {
  return btoa(JSON.stringify({ date, id })).replace(/=+$/, "");
}
function readCursor(cursor: string) {
  try {
    return cursorSchema.parse(JSON.parse(atob(cursor)));
  } catch {
    return null;
  }
}

const orderSchema = z.object({
  order_id: z.number(),
  date: z.string(),
  customer: z.string(),
  city: z.string(),
  lines: z.number(),
  units: z.number(),
  total: z.number(),
});

// Adds the sales tools. ctx is the signed-in person's company, and every query runs inside forTenant(ctx).
export function registerSalesTools(server: McpServer, ctx: TenantContext) {
  const noSales = problem("Your company has no sales data yet. Ask the person who runs this server to add it.");

  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Show the sales database's tables, columns and keys, and how many rows the user's company has in each. Use it when the user asks how the data is organised or how the tables connect. For sales figures, use get_sales_summary or answer_business_question.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        tables: z.array(z.object({ table: z.string(), columns: z.array(z.string()), rules: z.array(z.string()), rows: z.number() })),
      }),
      annotations: readOnly,
    },
    safely("describe_schema", async () => {
      const { rows: tables } = await forTenant(ctx, (client) =>
        client.query<{ table: string; columns: string[]; rules: string[]; rows: number }>(DESCRIBE, [ctx.orgId]),
      );
      const text = tables.map((t) => `${t.table} (${t.rows} rows)\n  Columns: ${t.columns.join(", ")}\n  Rules: ${t.rules.join("; ")}`);
      return {
        content: [{ type: "text", text: `${text.join("\n")}\nstaging.flat_sales is the old messy spreadsheet, kept to compare with.` }],
        structuredContent: { tables },
      };
    }),
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a sales question",
      description:
        "Answer one of ten set questions about the user's company's sales. Use it for questions about best customers, slow products, quiet customers, cities or price changes. For plain totals by month, product or customer, prefer get_sales_summary. For a period such as last month, set from and to. Lists show at most 10 rows, and money is in Pakistani rupees.",
      inputSchema: z.object({
        question: z
          .enum(questionNames)
          .describe(
            "Which question to answer. quiet_customers lists who has gone longest without ordering. average_order is the average value of an order. price_changes lists products sold at different prices over time.",
          ),
        from: z.iso.date().optional().describe("First day to include, for example 2026-11-01. Leave out for no limit."),
        to: z.iso.date().optional().describe("Last day to include, for example 2026-11-30. Leave out for no limit."),
      }),
      outputSchema: z.object({ question: z.string(), rows: z.array(rowSchema) }),
      annotations: readOnly,
    },
    safely("answer_business_question", async ({ question, from, to }) => {
      const { rows } = await forTenant(ctx, (client) => client.query(questionSql(question), [ctx.orgId, from ?? null, to ?? null]));
      return {
        content: [{ type: "text", text: rowsAsText(rows) || "Nothing found. Try a longer period, or check with describe_schema that your company has sales." }],
        structuredContent: { question, rows },
      };
    }),
  );

  server.registerTool(
    "explain_old_spreadsheet",
    {
      title: "Compare the spreadsheet with the tables",
      description:
        "Explain what was wrong with the old sales spreadsheet, such as why a customer like Zain Store appears in two cities, by comparing it with the tidy tables (revenue by city from each, where they differ and why). Use it when the user asks about the old spreadsheet, a customer with two cities, or why the tables are designed this way. For revenue by city from the current data alone, use answer_business_question.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        revenueByCity: z.array(rowSchema),
        customersWithTwoCities: z.array(rowSchema),
        cellsWithSeveralProducts: z.array(rowSchema),
        customersWithOneOrder: z.array(rowSchema),
      }),
      annotations: readOnly,
    },
    safely("explain_old_spreadsheet", async () => {
      const result = await forTenant(ctx, async (client) => ({
        revenueByCity: (await client.query(COMPARE, [ctx.orgId])).rows,
        customersWithTwoCities: (await client.query(TWO_CITIES, [ctx.orgId])).rows,
        cellsWithSeveralProducts: (await client.query(SEVERAL_PRODUCTS, [ctx.orgId])).rows,
        customersWithOneOrder: (await client.query(ONE_ORDER, [ctx.orgId])).rows,
      }));
      if (!result.revenueByCity.length) return noSales;
      const text = [
        "Revenue by city, from the spreadsheet and from the tables:",
        rowsAsText(result.revenueByCity),
        "Update problem: the spreadsheet repeats a customer's city on every row, so some rows kept the old one:",
        rowsAsText(result.customersWithTwoCities),
        "Several products in one cell, which the spreadsheet can't add up:",
        rowsAsText(result.cellsWithSeveralProducts),
        "Delete problem: deleting this customer's only order from the spreadsheet would erase the customer too:",
        rowsAsText(result.customersWithOneOrder),
        "Insert problem: the spreadsheet can't hold a new customer until they order something.",
      ];
      return { content: [{ type: "text", text: text.join("\n") }], structuredContent: result };
    }),
  );

  server.registerTool(
    "list_orders",
    {
      title: "List orders",
      description:
        "List the user's company's orders, newest first, one page at a time, and show them in an interactive table with a Next page button. Each order has its customer, city, number of lines, units and total in Pakistani rupees. Use it when the user wants to see, browse or page through orders. Filter by date range, customer name or product name. If nextCursor is not null, there are more orders: call again with that cursor and the same filters. Use get_order for one order's lines.",
      inputSchema: z.object({
        from: z.iso.date().optional().describe("First order date to include, for example 2026-11-01."),
        to: z.iso.date().optional().describe("Last order date to include, for example 2026-11-30."),
        customer: z.string().trim().min(1).max(80).optional().describe("Part of a customer's name, for example Zain."),
        product: z.string().trim().min(1).max(80).optional().describe("Part of a product's name. Only orders containing it are listed."),
        limit: z.number().int().min(1).max(50).default(10).describe("Orders per page, 1 to 50. Default 10."),
        cursor: z.string().max(200).optional().describe("The nextCursor from the previous page. Leave out for the first page."),
      }),
      outputSchema: z.object({ orders: z.array(orderSchema), nextCursor: z.string().nullable() }),
      annotations: readOnly,
      _meta: widgetMeta("orders-table"),
    },
    safely("list_orders", async ({ from, to, customer, product, limit, cursor }) => {
      const after = cursor ? readCursor(cursor) : null;
      if (cursor && !after) return problem("That cursor isn't valid. Start again from the first page by leaving out cursor.");
      const { rows } = await forTenant(ctx, (client) =>
        client.query<z.infer<typeof orderSchema>>(LIST_ORDERS, [
          ctx.orgId,
          from ?? null,
          to ?? null,
          likeText(customer),
          likeText(product),
          after?.date ?? null,
          after?.id ?? null,
          limit + 1,
        ]),
      );
      // We asked for one more than a page. If it came back, there is a next page.
      const orders = rows.slice(0, limit);
      const last = orders.at(-1);
      const nextCursor = rows.length > limit && last ? makeCursor(last.date, last.order_id) : null;
      const lines = orders.map((o) => `- #${o.order_id} ${o.date} ${o.customer} (${o.city}): ${o.lines} lines, ${o.units} units, Rs ${o.total}`);
      const text = orders.length
        ? `${lines.join("\n")}\n${nextCursor ? `More orders: call list_orders again with cursor "${nextCursor}" and the same filters.` : "That is the last page."}`
        : "No orders match. Try fewer filters or a longer period.";
      return { content: [{ type: "text", text }], structuredContent: { orders, nextCursor } };
    }),
  );

  server.registerTool(
    "get_order",
    {
      title: "Get one order",
      description: "Show one of the user's company's orders by its number, with each product, quantity, the price it was sold at, and the total.",
      inputSchema: z.object({ order_id: z.number().int().positive().describe("The order number, for example 1147.") }),
      outputSchema: z.object({
        order_id: z.number(),
        date: z.string(),
        customer: z.string(),
        city: z.string(),
        lines: z.array(z.object({ product: z.string(), quantity: z.number(), unit_price: z.number(), line_total: z.number() })),
        total: z.number(),
      }),
      annotations: readOnly,
    },
    safely("get_order", async ({ order_id }) => {
      const { rows } = await forTenant(ctx, (client) => client.query(GET_ORDER, [ctx.orgId, order_id]));
      // The same words whether the order doesn't exist or belongs to another company, so nothing leaks.
      if (!rows.length) return problem(`Order ${order_id} was not found. Check the number with list_orders.`);
      const lines = rows.map(({ product, quantity, unit_price, line_total }) => ({ product, quantity, unit_price, line_total }));
      const total = lines.reduce((sum, line) => sum + line.line_total, 0);
      const { date, customer, city } = rows[0];
      const text = [`Order #${order_id}, ${date}, ${customer} (${city})`, ...lines.map((l) => `- ${l.product}: ${l.quantity} x Rs ${l.unit_price} = Rs ${l.line_total}`), `Total: Rs ${total}`];
      return { content: [{ type: "text", text: text.join("\n") }], structuredContent: { order_id, date, customer, city, lines, total } };
    }),
  );

  server.registerTool(
    "get_sales_summary",
    {
      title: "Sales summary",
      description:
        "Total revenue (Pakistani rupees), orders and units for the user's company, grouped by month, product or customer, with the grand total, shown as a bar chart the user can switch between groupings. Use it when the user wants a chart, a trend or a comparison: 'sales by month', 'which products sell most', 'how much did each customer buy'. Shows at most 24 groups. For a period such as this year, set from and to.",
      inputSchema: z.object({
        by: z.enum(summaryGroups).describe("How to group the totals: month, product or customer."),
        from: z.iso.date().optional().describe("First day to include, for example 2026-01-01."),
        to: z.iso.date().optional().describe("Last day to include, for example 2026-12-31."),
      }),
      outputSchema: z.object({
        by: z.string(),
        groups: z.array(z.object({ label: z.string(), revenue: z.number(), orders: z.number(), units: z.number() })),
        totalRevenue: z.number(),
        groupCount: z.number(),
      }),
      annotations: readOnly,
      _meta: widgetMeta("sales-chart"),
    },
    safely("get_sales_summary", async ({ by, from, to }) => {
      const { rows } = await forTenant(ctx, (client) => client.query(summarySql(by), [ctx.orgId, from ?? null, to ?? null]));
      if (!rows.length) return { content: [{ type: "text", text: "No sales in that period." }], structuredContent: { by, groups: [], totalRevenue: 0, groupCount: 0 } };
      const groups = rows.map(({ label, revenue, orders, units }) => ({ label, revenue, orders, units }));
      const { total_revenue: totalRevenue, groups: groupCount } = rows[0];
      const more = groupCount > groups.length ? `\nShowing the top ${groups.length} of ${groupCount}.` : "";
      const text = `${groups.map((g) => `- ${g.label}: Rs ${g.revenue} (${g.orders} orders, ${g.units} units)`).join("\n")}\nTotal: Rs ${totalRevenue}${more}`;
      return { content: [{ type: "text", text }], structuredContent: { by, groups, totalRevenue, groupCount } };
    }),
  );

  server.registerTool(
    "open_order_form",
    {
      title: "Open the order form",
      description:
        "Show an order form where the user picks a customer, products and quantities and sees the total before creating the order themselves. Use it when the user wants to enter, place or fill in an order but hasn't given every detail, or asks for a form. If they already named the customer, products and quantities, use create_order directly.",
      inputSchema: z.object({
        customer: z.string().trim().max(80).optional().describe("A customer to choose in advance, if the user named one."),
      }),
      outputSchema: z.object({
        customers: z.array(z.string()),
        products: z.array(z.object({ name: z.string(), price: z.number() })),
        customer: z.string().nullable(),
      }),
      annotations: readOnly,
      _meta: widgetMeta("order-form"),
    },
    safely("open_order_form", async ({ customer }) => {
      const { customers, products } = await forTenant(ctx, async (client) => ({
        customers: (await client.query<{ name: string }>(FORM_CUSTOMERS, [ctx.orgId])).rows.map((row) => row.name),
        products: (await client.query<{ name: string; price: number }>(FORM_PRODUCTS, [ctx.orgId])).rows,
      }));
      // Only pre-select a customer the company really has.
      const chosen = customers.find((name) => name.toLowerCase() === customer?.toLowerCase()) ?? null;
      const text = `The order form is open, with ${customers.length} customers and ${products.length} products to choose from. The user fills it in and creates the order from the form.`;
      return { content: [{ type: "text", text }], structuredContent: { customers, products, customer: chosen } };
    }),
  );

  server.registerTool(
    "create_order",
    {
      title: "Create an order",
      description:
        "Record a new sales order for an existing customer of the user's company. Each product is charged at today's catalog price. Only call it when the user clearly asked to create the order and named the customer, products and quantities; if they want to fill it in themselves, use open_order_form instead. Names must match exactly (letter case doesn't matter): if unsure, check with list_orders or answer_business_question first.",
      inputSchema: z.object({
        customer: z.string().trim().min(1).max(80).describe("The customer's exact name, for example Zain Store."),
        items: z
          .array(
            z.object({
              product: z.string().trim().min(1).max(80).describe("The product's exact name, for example Cooking Oil 1L."),
              quantity: z.number().int().min(1).max(10000).describe("How many units, 1 to 10,000."),
            }),
          )
          .min(1)
          .max(20)
          .describe("The products in the order, 1 to 20, each product once."),
        order_date: z.iso.date().optional().describe("The order's date. Leave out for today. Can't be in the future."),
      }),
      outputSchema: z.object({
        order_id: z.number(),
        date: z.string(),
        customer: z.string(),
        lines: z.array(z.object({ product: z.string(), quantity: z.number(), unit_price: z.number(), line_total: z.number() })),
        total: z.number(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    safely("create_order", (input) => createOrder(ctx, input)),
  );
}

// Creates one order in one transaction, with the same checks for every caller: the create_order tool,
// submit_draft (step 11) and the import queue's consumer (step 12). Nothing here comes from another company.
export type OrderInput = { customer: string; items: { product: string; quantity: number }[]; order_date?: string };

export async function createOrder(ctx: TenantContext, input: OrderInput): Promise<CallToolResult> {
  const invalid = checkOrder(input);
  if (invalid) return invalid;
  // Everything below is one transaction: the order, all its lines and its events are saved, or nothing is.
  const result = await forTenant(ctx, (client) => createOrderIn(client, ctx, input));
  // After the commit: ask the queue to publish the new events. A rolled-back order never gets here.
  if (!result.isError) await announce(ctx.orgId);
  return result;
}

// Checks that need no database.
export function checkOrder({ items, order_date }: OrderInput): CallToolResult | null {
  const names = items.map((item) => item.product.toLowerCase());
  if (new Set(names).size !== names.length) return problem("Each product may appear only once. Add the quantities together and try again.");
  const today = new Date().toISOString().slice(0, 10);
  if (order_date && order_date > today) return problem(`The order date ${order_date} is in the future. Use today (${today}) or an earlier day.`);
  return null;
}

// Writes the order inside a transaction the caller already opened (with forTenant), so the caller can
// add more to the same transaction: the import consumer records the CSV row's result with it.
export async function createOrderIn(client: Client, ctx: Pick<TenantContext, "orgId">, { customer, items, order_date }: OrderInput): Promise<CallToolResult> {
  const names = items.map((item) => item.product.toLowerCase());
  const date = order_date ?? new Date().toISOString().slice(0, 10);
  const found = await client.query<{ customer_id: number; name: string }>(FIND_CUSTOMER, [ctx.orgId, customer]);
  // The same words whether the customer doesn't exist or belongs to another company.
  if (!found.rows.length) return problem(`No customer named "${customer}" was found. Check the exact name, then try again.`);
  const products = await client.query<{ product_id: number; name: string; price: number }>(FIND_PRODUCTS, [ctx.orgId, names]);
  const byName = new Map(products.rows.map((p) => [p.name.toLowerCase(), p]));
  const missing = items.filter((item) => !byName.has(item.product.toLowerCase())).map((item) => item.product);
  if (missing.length) return problem(`These products were not found: ${missing.join(", ")}. Check the exact names, then try again.`);

  const { rows } = await client.query<{ order_id: number }>(INSERT_ORDER, [ctx.orgId, found.rows[0].customer_id, date]);
  const orderId = rows[0].order_id;
  const productIds = items.map((item) => byName.get(item.product.toLowerCase())!.product_id);
  await client.query(INSERT_ITEMS, [ctx.orgId, orderId, productIds, items.map((item) => item.quantity)]);

  const lines = items.map((item) => {
    const product = byName.get(item.product.toLowerCase())!;
    return { product: product.name, quantity: item.quantity, unit_price: product.price, line_total: Math.round(product.price * item.quantity * 100) / 100 };
  });
  const total = lines.reduce((sum, line) => sum + line.line_total, 0);
  // The events go into the outbox in this same transaction (step 15).
  await recordOrderEvents(client, ctx.orgId, { order_id: orderId, customer: found.rows[0].name, total, date });
  const text = [`Created order #${orderId} for ${found.rows[0].name} on ${date}:`, ...lines.map((l) => `- ${l.product}: ${l.quantity} x Rs ${l.unit_price}`), `Total: Rs ${total}`];
  return {
    content: [{ type: "text", text: text.join("\n") }],
    structuredContent: { order_id: orderId, date, customer: found.rows[0].name, lines, total },
  };
}
