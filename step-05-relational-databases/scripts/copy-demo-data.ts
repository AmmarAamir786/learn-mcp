import type { Client } from "pg";

// Every table with sales in it, in an order that keeps the links between them valid.
const TABLES = {
  "staging.flat_sales":
    "line_id, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity",
  customers: "customer_id, name, email, city",
  categories: "category_id, name",
  products: "product_id, category_id, name, price",
  orders: "order_id, customer_id, order_date",
  order_items: "order_id, product_id, quantity, unit_price",
};

// Copies the demo company's sales into another company. Rows it already has are left alone.
export async function copyDemoData(client: Client, orgId: string) {
  await client.query("BEGIN");
  try {
    for (const [table, columns] of Object.entries(TABLES)) {
      await client.query(
        `INSERT INTO ${table} (org_id, ${columns}) SELECT $1, ${columns} FROM ${table} WHERE org_id = 'demo' ON CONFLICT DO NOTHING`,
        [orgId],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
