import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { withDatabase } from "./db";
import { questionNames, questionSql } from "./questions";

const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

// One row of an answer, such as { month: "2026-11", revenue: 1000 }.
const rowSchema = z.record(z.string(), z.union([z.string(), z.number()]));

function rowsAsText(rows: z.infer<typeof rowSchema>[]) {
  return rows.map((row) => `- ${Object.entries(row).map(([name, value]) => `${name}: ${value}`).join(", ")}`).join("\n");
}

// Tables, columns and keys. It reads Postgres's own records, so it always matches the real database.
const DESCRIBE = `
  SELECT t.name AS table,
    ARRAY(SELECT attname || ' ' || format_type(atttypid, atttypmod) FROM pg_attribute
      WHERE attrelid = t.name::regclass AND attnum > 0 AND NOT attisdropped ORDER BY attnum) AS columns,
    ARRAY(SELECT pg_get_constraintdef(oid) FROM pg_constraint
      WHERE conrelid = t.name::regclass AND contype IN ('p', 'f', 'u', 'c') ORDER BY contype DESC, conname) AS rules,
    t.rows
  FROM (
    SELECT 1 AS place, 'customers' AS name, count(*)::int AS rows FROM customers WHERE org_id = $1
    UNION ALL SELECT 2, 'categories', count(*)::int FROM categories WHERE org_id = $1
    UNION ALL SELECT 3, 'products', count(*)::int FROM products WHERE org_id = $1
    UNION ALL SELECT 4, 'orders', count(*)::int FROM orders WHERE org_id = $1
    UNION ALL SELECT 5, 'order_items', count(*)::int FROM order_items WHERE org_id = $1
    UNION ALL SELECT 6, 'staging.flat_sales', count(*)::int FROM staging.flat_sales WHERE org_id = $1
  ) AS t
  ORDER BY t.place`;

// Revenue by city, worked out from the spreadsheet and from the tidy tables, side by side.
// The spreadsheet can't add up a cell such as "15; 7", so those rows are missed.
const COMPARE = `
  WITH spreadsheet AS (
    SELECT customer_city AS city,
      sum(unit_price::numeric * quantity::numeric) FILTER (WHERE product_name NOT LIKE '%;%') AS revenue
    FROM staging.flat_sales
    WHERE org_id = $1
    GROUP BY customer_city
  ), tables AS (
    SELECT c.city, sum(i.quantity * i.unit_price) AS revenue
    FROM orders AS o
    JOIN customers AS c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
    JOIN order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id
    WHERE o.org_id = $1
    GROUP BY c.city
  )
  SELECT city, coalesce(s.revenue, 0)::float8 AS spreadsheet, coalesce(t.revenue, 0)::float8 AS tables
  FROM spreadsheet AS s FULL JOIN tables AS t USING (city)
  ORDER BY tables DESC, city`;

const TWO_CITIES = `
  SELECT f.customer_name AS customer, string_agg(DISTINCT f.customer_city, ' and ') AS spreadsheet_cities, c.city AS table_city
  FROM staging.flat_sales AS f
  JOIN customers AS c ON c.org_id = f.org_id AND c.email = f.customer_email
  WHERE f.org_id = $1
  GROUP BY f.customer_name, c.city
  HAVING count(DISTINCT f.customer_city) > 1`;

const SEVERAL_PRODUCTS = `
  SELECT order_id, product_name AS products FROM staging.flat_sales
  WHERE org_id = $1 AND product_name LIKE '%;%' ORDER BY order_id`;

const ONE_ORDER = `
  SELECT customer_name AS customer, min(order_id) AS only_order FROM staging.flat_sales
  WHERE org_id = $1 GROUP BY customer_name HAVING count(DISTINCT order_id) = 1`;

// Adds the three sales tools. orgId is the signed-in person's company, and every query is limited to it.
export function registerSalesTools(server: McpServer, orgId: string) {
  const noSales = {
    isError: true,
    content: [{ type: "text" as const, text: "Your company has no sales data yet. Ask the person who runs this server to add it." }],
  };

  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Show the sales database's tables, columns and keys, and how many rows the user's company has in each. Use it when the user asks how the data is organised or how the tables connect. For sales figures, use answer_business_question.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        tables: z.array(z.object({ table: z.string(), columns: z.array(z.string()), rules: z.array(z.string()), rows: z.number() })),
      }),
      annotations: readOnly,
    },
    async () => {
      const { rows: tables } = await withDatabase((client) =>
        client.query<{ table: string; columns: string[]; rules: string[]; rows: number }>(DESCRIBE, [orgId]),
      );
      const text = tables.map((t) => `${t.table} (${t.rows} rows)\n  Columns: ${t.columns.join(", ")}\n  Rules: ${t.rules.join("; ")}`);
      return {
        content: [{ type: "text", text: `${text.join("\n")}\nstaging.flat_sales is the old messy spreadsheet, kept to compare with.` }],
        structuredContent: { tables },
      };
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a sales question",
      description:
        "Answer one of ten set questions about the user's company's sales. Use it for questions about revenue, products, customers, cities or prices. For a period such as last month, set from and to. Lists show at most 10 rows, and money is in Pakistani rupees.",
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
    async ({ question, from, to }) => {
      const { rows } = await withDatabase((client) => client.query(questionSql(question), [orgId, from ?? null, to ?? null]));
      return {
        content: [{ type: "text", text: rowsAsText(rows) || "Nothing found. Try a longer period, or check with describe_schema that your company has sales." }],
        structuredContent: { question, rows },
      };
    },
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare the spreadsheet with the tables",
      description:
        "Work out revenue by city from the old messy spreadsheet and from the tidy tables, and show where they differ and why. Use it when the user asks what was wrong with the spreadsheet, why a customer had two cities, or why the tables are designed this way.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        revenueByCity: z.array(rowSchema),
        customersWithTwoCities: z.array(rowSchema),
        cellsWithSeveralProducts: z.array(rowSchema),
        customersWithOneOrder: z.array(rowSchema),
      }),
      annotations: readOnly,
    },
    async () => {
      const result = await withDatabase(async (client) => ({
        revenueByCity: (await client.query(COMPARE, [orgId])).rows,
        customersWithTwoCities: (await client.query(TWO_CITIES, [orgId])).rows,
        cellsWithSeveralProducts: (await client.query(SEVERAL_PRODUCTS, [orgId])).rows,
        customersWithOneOrder: (await client.query(ONE_ORDER, [orgId])).rows,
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
    },
  );
}
