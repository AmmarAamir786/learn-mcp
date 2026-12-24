// Sample inventory for one company: 3 suppliers, 10 products, opening stock counts, a month of sales,
// and one purchase order already received. Some products end up below their reorder level on purpose.
// Used by npm run db:seed and by the tests.
import type { Client } from "pg";

const SUPPLIERS = [
  { name: "Karachi Foods Wholesale", email: "orders@karachifoods.example", lead_days: 3, terms: "Payment within 30 days. Minimum order Rs 20,000." },
  { name: "Punjab Grain Traders", email: "sales@punjabgrain.example", lead_days: 5, terms: "Cash on delivery. Free delivery over 50 bags." },
  { name: "Clean Home Supplies", email: "hello@cleanhome.example", lead_days: 7, terms: "Payment within 15 days." },
];

// [sku, name, unit, reorder_level, reorder_qty, unit_cost, supplier index, opening count, sold this month]
const PRODUCTS: [string, string, string, number, number, number, number, number, number][] = [
  ["RICE-5KG", "Basmati Rice 5kg", "bag", 20, 60, 1900, 1, 80, 70],
  ["FLOUR-10KG", "Wheat Flour 10kg", "bag", 15, 40, 1450, 1, 50, 30],
  ["LENTIL-1KG", "Red Lentils 1kg", "bag", 25, 50, 290, 1, 60, 20],
  ["OIL-1L", "Cooking Oil 1L", "bottle", 40, 120, 560, 0, 150, 125],
  ["OLIVE-500", "Olive Oil 500ml", "bottle", 10, 24, 980, 0, 30, 8],
  ["TEA-500G", "Black Tea 500g", "pack", 20, 48, 720, 0, 70, 30],
  ["CHILLI-200", "Red Chilli Powder 200g", "pack", 30, 60, 210, 0, 90, 64],
  ["MASALA-100", "Garam Masala 100g", "pack", 30, 60, 180, 0, 80, 20],
  ["SOAP-1L", "Dish Soap 1L", "bottle", 15, 36, 320, 2, 40, 31],
  ["BLEACH-1L", "Bleach 1L", "bottle", 10, 24, 250, 2, 30, 5],
];

export async function addSampleInventory(client: Client, orgId: string, userId = "seed") {
  await client.query("BEGIN");
  try {
    // Row-level security is forced, so even the owner's script says which company it means.
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const existing = await client.query("SELECT 1 FROM products WHERE org_id = $1 LIMIT 1", [orgId]);
    if (existing.rows.length) {
      await client.query("COMMIT");
      return;
    }
    const supplierIds: number[] = [];
    for (const s of SUPPLIERS) {
      const { rows } = await client.query<{ supplier_id: number }>(
        "INSERT INTO suppliers (org_id, name, email, lead_days, terms) VALUES ($1, $2, $3, $4, $5) RETURNING supplier_id",
        [orgId, s.name, s.email, s.lead_days, s.terms],
      );
      supplierIds.push(rows[0].supplier_id);
    }
    for (const [sku, name, unit, level, qty, cost, supplier, opening, sold] of PRODUCTS) {
      const { rows } = await client.query<{ product_id: number }>(
        `INSERT INTO products (org_id, sku, name, unit, reorder_level, reorder_qty, unit_cost, supplier_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING product_id`,
        [orgId, sku, name, unit, level, qty, cost, supplierIds[supplier]],
      );
      const id = rows[0].product_id;
      await client.query("INSERT INTO stock_movements (org_id, product_id, quantity, reason, note, user_id, at) VALUES ($1, $2, $3, 'count', 'Opening count', $4, now() - interval '30 days')", [orgId, id, opening, userId]);
      await client.query("INSERT INTO stock_movements (org_id, product_id, quantity, reason, note, user_id, at) VALUES ($1, $2, $3, 'sale', 'Sales this month', $4, now() - interval '2 days')", [orgId, id, -sold, userId]);
    }
    // One purchase order, already received.
    const po = await client.query<{ po_id: number }>(
      `INSERT INTO purchase_orders (org_id, supplier_id, status, note, created_by, created_at, approved_by, approved_at, sent_at, received_at)
       VALUES ($1, $2, 'received', 'Weekly top-up', $3, now() - interval '20 days', $3, now() - interval '20 days', now() - interval '20 days', now() - interval '16 days') RETURNING po_id`,
      [orgId, supplierIds[0], userId],
    );
    const tea = await client.query<{ product_id: number }>("SELECT product_id FROM products WHERE org_id = $1 AND sku = 'TEA-500G'", [orgId]);
    await client.query("INSERT INTO po_lines (org_id, po_id, product_id, quantity, unit_cost) VALUES ($1, $2, $3, 24, 720)", [orgId, po.rows[0].po_id, tea.rows[0].product_id]);
    await client.query(
      "INSERT INTO stock_movements (org_id, product_id, quantity, reason, note, po_id, user_id, at) VALUES ($1, $2, 24, 'receive', 'PO delivery', $3, $4, now() - interval '16 days')",
      [orgId, tea.rows[0].product_id, po.rows[0].po_id, userId],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
