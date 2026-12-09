import type { Client } from "pg";

// Every table with sales in it, in an order that keeps the links between them valid.
const TABLES = {
  "staging.flat_sales":
    "line_id, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity",
  customers: "customer_id, name, email, city",
  categories: "category_id, name",
  products: "product_id, category_id, name, price, description",
  orders: "order_id, customer_id, order_date",
  order_items: "order_id, product_id, quantity, unit_price",
};

// Runs work with one company set, the same way the server does (see forTenant in src/db.ts).
// Row-level security is forced on every business table, so even this script must say which company it means.
async function asCompany<Result>(client: Client, orgId: string, work: () => Promise<Result>) {
  await client.query("BEGIN");
  try {
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await work();
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

// Copies the demo company's sales into another company. Rows it already has are left alone.
// Step 1 reads the demo rows as the demo company. Step 2 writes them as the new company.
// It never needs to see two companies at once, so it works even for a role without BYPASSRLS.
export async function copyDemoData(client: Client, orgId: string) {
  const demo = await asCompany(client, "demo", async () => {
    const rows: Record<string, unknown> = {};
    for (const [table, columns] of Object.entries(TABLES)) {
      const result = await client.query(`SELECT coalesce(json_agg(t), '[]') AS rows FROM (SELECT ${columns} FROM ${table} WHERE org_id = 'demo') AS t`);
      rows[table] = result.rows[0].rows;
    }
    return rows;
  });
  await asCompany(client, orgId, async () => {
    for (const [table, columns] of Object.entries(TABLES)) {
      // json_populate_recordset turns the JSON rows back into rows of the table's own types.
      await client.query(
        `INSERT INTO ${table} (org_id, ${columns})
         SELECT $1, ${columns} FROM json_populate_recordset(NULL::${table}, $2::json)
         ON CONFLICT DO NOTHING`,
        [orgId, JSON.stringify(demo[table])],
      );
    }
  });
}
