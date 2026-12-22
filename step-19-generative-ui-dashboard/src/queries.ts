// Every SQL query the tools run, in one place, so a test can check each one (test/query-check.test.ts).
// Rule: every query names its company with "org_id = $1", even though row-level security
// would hide other companies' rows anyway. Two guards are better than one.
import { questionNames, questionSql, SALES } from "./questions.ts"; // ".ts" so the Node scripts (the eval) can import this file too

// Tables, columns and keys. It reads Postgres's own records, so it always matches the real database.
export const DESCRIBE = `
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
export const COMPARE = `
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

export const TWO_CITIES = `
  SELECT f.customer_name AS customer, string_agg(DISTINCT f.customer_city, ' and ') AS spreadsheet_cities, c.city AS table_city
  FROM staging.flat_sales AS f
  JOIN customers AS c ON c.org_id = f.org_id AND c.email = f.customer_email
  WHERE f.org_id = $1
  GROUP BY f.customer_name, c.city
  HAVING count(DISTINCT f.customer_city) > 1`;

export const SEVERAL_PRODUCTS = `
  SELECT order_id, product_name AS products FROM staging.flat_sales
  WHERE org_id = $1 AND product_name LIKE '%;%' ORDER BY order_id`;

export const ONE_ORDER = `
  SELECT customer_name AS customer, min(order_id) AS only_order FROM staging.flat_sales
  WHERE org_id = $1 GROUP BY customer_name HAVING count(DISTINCT order_id) = 1`;

// One page of orders, newest first. $2 to $5 are optional filters (NULL means no filter).
// $6 and $7 are the cursor: the date and ID of the last order on the previous page.
// "Keyset" paging like this stays fast and never skips or repeats an order, unlike OFFSET.
// $8 is the page size plus one, so we can tell if another page exists.
export const LIST_ORDERS = `
  SELECT o.order_id, o.order_date::text AS date, c.name AS customer, c.city,
    count(*)::int AS lines, sum(i.quantity)::int AS units, sum(i.quantity * i.unit_price)::float8 AS total
  FROM orders AS o
  JOIN customers AS c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
  JOIN order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id
  WHERE o.org_id = $1
    AND ($2::date IS NULL OR o.order_date >= $2::date)
    AND ($3::date IS NULL OR o.order_date <= $3::date)
    AND ($4::text IS NULL OR c.name ILIKE '%' || $4::text || '%')
    AND ($5::text IS NULL OR EXISTS (
      SELECT 1 FROM order_items AS fi
      JOIN products AS fp ON fp.org_id = fi.org_id AND fp.product_id = fi.product_id
      WHERE fi.org_id = o.org_id AND fi.order_id = o.order_id AND fp.name ILIKE '%' || $5::text || '%'))
    AND ($6::date IS NULL OR (o.order_date, o.order_id) < ($6::date, $7::int))
  GROUP BY o.order_id, o.order_date, c.name, c.city
  ORDER BY o.order_date DESC, o.order_id DESC
  LIMIT $8`;

// One order and its lines. An order that doesn't exist and another company's order look exactly the same: no rows.
export const GET_ORDER = `
  SELECT o.order_id, o.order_date::text AS date, c.name AS customer, c.city,
    p.name AS product, i.quantity, i.unit_price::float8 AS unit_price, (i.quantity * i.unit_price)::float8 AS line_total
  FROM orders AS o
  JOIN customers AS c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
  JOIN order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id
  JOIN products AS p ON p.org_id = i.org_id AND p.product_id = i.product_id
  WHERE o.org_id = $1 AND o.order_id = $2
  ORDER BY p.name`;

// Totals grouped by month, product or customer. We wrote the three groupings, the model only picks one.
const GROUPS = {
  month: { label: "to_char(order_date, 'YYYY-MM')", order: "label" },
  product: { label: "product", order: "revenue DESC, label" },
  customer: { label: "customer", order: "revenue DESC, label" },
};
export type SummaryGroup = keyof typeof GROUPS;
export const summaryGroups = Object.keys(GROUPS) as [SummaryGroup, ...SummaryGroup[]];

export function summarySql(by: SummaryGroup) {
  const { label, order } = GROUPS[by];
  // Window functions add the grand totals to every row, so one query gives both.
  return `${SALES}
    SELECT ${label} AS label, sum(revenue)::float8 AS revenue, count(DISTINCT order_id)::int AS orders, sum(quantity)::int AS units,
      sum(sum(revenue)) OVER ()::float8 AS total_revenue, count(*) OVER ()::int AS groups
    FROM sales GROUP BY label ORDER BY ${order} LIMIT 24`;
}

// For create_order: the customer and products, found by name, in the caller's company only.
export const FIND_CUSTOMER = `SELECT customer_id, name FROM customers WHERE org_id = $1 AND lower(name) = lower($2)`;
export const FIND_PRODUCTS = `SELECT product_id, name, price::float8 AS price FROM products WHERE org_id = $1 AND lower(name) = ANY($2::text[])`;
export const INSERT_ORDER = `INSERT INTO orders (org_id, customer_id, order_date) VALUES ($1, $2, $3::date) RETURNING order_id`;
// unit_price is copied from today's catalog price (products.price), as designed in step 5,
// so the order keeps this price even if the catalog changes later.
export const INSERT_ITEMS = `
  INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
  SELECT $1, $2, p.product_id, x.quantity, p.price
  FROM unnest($3::int[], $4::int[]) AS x(product_id, quantity)
  JOIN products AS p ON p.org_id = $1 AND p.product_id = x.product_id`;

// Search by meaning (step 8). $2 is the question's embedding. "<=>" is cosine distance:
// 0 means the same direction (same meaning), so similarity = 1 - distance.
export const SEARCH_POLICY = `
  SELECT p.document_id AS document, d.title, p.line, p.content, (1 - (p.embedding <=> $2::vector))::float8 AS similarity
  FROM policy_passages AS p
  JOIN policy_documents AS d ON d.org_id = p.org_id AND d.document_id = p.document_id
  WHERE p.org_id = $1
  ORDER BY p.embedding <=> $2::vector, p.document_id, p.line
  LIMIT 3`;

export const FIND_PRODUCTS_BY_MEANING = `
  SELECT name, description, price::float8 AS price, (1 - (description_embedding <=> $2::vector))::float8 AS similarity
  FROM products
  WHERE org_id = $1 AND description_embedding IS NOT NULL
  ORDER BY description_embedding <=> $2::vector, name
  LIMIT 5`;

export const POLICY_DOCUMENTS = `
  SELECT d.document_id AS document, d.title, d.version, count(p.line)::int AS rules
  FROM policy_documents AS d
  LEFT JOIN policy_passages AS p ON p.org_id = d.org_id AND p.document_id = d.document_id
  WHERE d.org_id = $1
  GROUP BY d.document_id, d.title, d.version
  ORDER BY d.document_id`;

// For the order form widget: the company's customers and products to choose from.
export const FORM_CUSTOMERS = `SELECT name FROM customers WHERE org_id = $1 ORDER BY name LIMIT 200`;
export const FORM_PRODUCTS = `SELECT name, price::float8 AS price FROM products WHERE org_id = $1 ORDER BY name LIMIT 200`;

// For the dashboard (step 19): totals for a period, and the company's monthly target.
export const PERIOD_TOTALS = `${SALES}
  SELECT coalesce(sum(revenue), 0)::float8 AS revenue, count(DISTINCT order_id)::int AS orders, coalesce(sum(quantity), 0)::int AS units FROM sales`;
// The company's first order date: a KPI change is shown only when the whole previous period is inside its history.
export const FIRST_ORDER = `SELECT min(order_date)::text AS first FROM orders WHERE org_id = $1`;
export const MONTHLY_TARGET = `SELECT monthly_sales_target::float8 AS target FROM company_playbooks WHERE org_id = $1`;

// A vector with every number the same, only for the query check below.
const SAMPLE_VECTOR = `[${new Array(1024).fill(0.03).join(",")}]`;

// Every read query, with sample parameters, for the query check.
export const READ_QUERIES: Record<string, { sql: string; params: (orgId: string) => unknown[] }> = {
  describe_schema: { sql: DESCRIBE, params: (orgId) => [orgId] },
  explain_old_spreadsheet: { sql: COMPARE, params: (orgId) => [orgId] },
  two_cities: { sql: TWO_CITIES, params: (orgId) => [orgId] },
  several_products: { sql: SEVERAL_PRODUCTS, params: (orgId) => [orgId] },
  one_order: { sql: ONE_ORDER, params: (orgId) => [orgId] },
  list_orders: { sql: LIST_ORDERS, params: (orgId) => [orgId, null, null, null, null, null, null, 1000] },
  list_orders_filtered: { sql: LIST_ORDERS, params: (orgId) => [orgId, "2026-01-01", null, "a", "a", "2027-01-01", 99999, 1000] },
  get_order: { sql: GET_ORDER, params: (orgId) => [orgId, 1147] },
  find_customer: { sql: FIND_CUSTOMER, params: (orgId) => [orgId, "Zain Store"] },
  find_products: { sql: FIND_PRODUCTS, params: (orgId) => [orgId, ["cooking oil 1l", "basmati rice 5kg"]] },
  search_policy: { sql: SEARCH_POLICY, params: (orgId) => [orgId, SAMPLE_VECTOR] },
  find_products_by_meaning: { sql: FIND_PRODUCTS_BY_MEANING, params: (orgId) => [orgId, SAMPLE_VECTOR] },
  policy_documents: { sql: POLICY_DOCUMENTS, params: (orgId) => [orgId] },
  period_totals: { sql: PERIOD_TOTALS, params: (orgId) => [orgId, "2026-01-01", "2026-12-31"] },
  monthly_target: { sql: MONTHLY_TARGET, params: (orgId) => [orgId] },
  first_order: { sql: FIRST_ORDER, params: (orgId) => [orgId] },
  form_customers: { sql: FORM_CUSTOMERS, params: (orgId) => [orgId] },
  form_products: { sql: FORM_PRODUCTS, params: (orgId) => [orgId] },
  ...Object.fromEntries(summaryGroups.map((by) => [`summary_by_${by}`, { sql: summarySql(by), params: (orgId: string) => [orgId, null, null] }])),
  ...Object.fromEntries(questionNames.map((q) => [`question_${q}`, { sql: questionSql(q), params: (orgId: string) => [orgId, null, null] }])),
};
