// Tenant isolation everywhere (core): forced row-level security on every table, the server's role,
// a data matrix as company A against every table and tool, and a check of every query's org_id filter.
import { beforeAll, describe, expect, test } from "vitest";
import { READ_QUERIES } from "../src/queries";
import { asApp, asOwner } from "./database";
import { callTool, companyOf, connect, giveSampleInventory, readReply, send } from "./helpers";

const TABLES = ["suppliers", "products", "purchase_orders", "po_lines", "stock_movements", "company_settings", "audit_log"];
const APPEND_ONLY = ["stock_movements", "audit_log"];
let tokenA: string;
let orgA: string;
let orgB: string;

beforeAll(async () => {
  tokenA = (await connect("iso-a@example.com")).token;
  orgA = await companyOf("iso-a@example.com");
  const tokenB = (await connect("iso-b@example.com")).token;
  orgB = await companyOf("iso-b@example.com");
  await giveSampleInventory(orgA);
  await giveSampleInventory(orgB);
  // Rows only B has, so a leak is easy to spot, plus a settings row and an audit row for each.
  await callTool(tokenB, "save_supplier", { name: "Rival Only Supplier", terms: "B only" });
  await callTool(tokenB, "save_product", { sku: "RIVAL-1", name: "Rival Only Product", reorder_level: 1, reorder_qty: 1, unit_cost: 1 });
  for (const token of [tokenA, tokenB]) await callTool(token, "update_company_settings", { currency: "USD" });
}, 180_000);

test("every table has forced row-level security with the company policy, and the server's role can't skip it", async () => {
  for (const table of TABLES) {
    const { rows } = await asOwner((client) =>
      client.query(
        `SELECT c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
          (SELECT array_agg(pg_get_expr(polqual, polrelid)) FROM pg_policy WHERE polrelid = c.oid) AS policies
         FROM pg_class AS c WHERE c.oid = $1::regclass`,
        [table],
      ),
    );
    expect(rows[0].enabled && rows[0].forced, table).toBe(true);
    expect(rows[0].policies, table).toEqual(["(org_id = current_setting('app.tenant_id'::text, true))"]);
    const none = await asApp(null, (client) => client.query(`SELECT count(*)::int AS n FROM ${table}`));
    expect(none.rows[0].n, `${table} with no company`).toBe(0);
  }
  const role = (await asOwner((client) => client.query("SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = 'stockroom_app'"))).rows[0];
  expect(role).toEqual({ rolbypassrls: false, rolsuper: false });
});

describe.each(TABLES)("table %s, as company A", (table) => {
  test("reads only A's rows, can't write B's, and can't move its own to B", async () => {
    expect((await asApp(orgA, (client) => client.query(`SELECT DISTINCT org_id FROM ${table}`))).rows).toEqual([{ org_id: orgA }]);
    const insert = asApp(orgA, (client) =>
      client.query(`INSERT INTO ${table} SELECT (json_populate_record(t, json_build_object('org_id', $1::text))).* FROM ${table} AS t LIMIT 1`, [orgB]),
    );
    await expect(insert).rejects.toThrow(/row-level security|cannot insert a non-DEFAULT value/);
    const move = asApp(orgA, (client) => client.query(`UPDATE ${table} SET org_id = $1`, [orgB]));
    await expect(move).rejects.toThrow(APPEND_ONLY.includes(table) ? "permission denied" : "row-level security");
  });
});

test("every tool, as company A, shows nothing of B's", async () => {
  const { tools } = (await readReply(await send(tokenA, "tools/list"))).result;
  for (const tool of tools) {
    // No tool takes a company or user ID.
    for (const field of Object.keys(tool.inputSchema.properties ?? {})) expect(field, `${tool.name}.${field}`).not.toMatch(/org|company|tenant|user/i);
  }
  for (const [name, args] of [
    ["list_stock", {}], ["list_stock", { search: "Rival" }], ["list_suppliers", {}], ["open_reorder_form", {}],
    ["show_inventory_dashboard", {}], ["list_purchase_orders", { status: "received" }], ["get_product", { product: "RIVAL-1" }],
    ["list_company_members", {}], ["list_audit_log", {}],
  ] as const) {
    const everything = JSON.stringify((await callTool(tokenA, name, args)).result);
    expect(everything, name).not.toContain("Rival Only");
    expect(everything, name).not.toContain(orgB);
  }
});

test.each(Object.keys(READ_QUERIES))("query %s filters by its own company", async (name) => {
  const { sql, params } = READ_QUERIES[name];
  const withRls = await asApp(orgA, (client) => client.query(sql, params(orgA)));
  const owner = await asOwner((client) => client.query(sql, params(orgA))); // the owner bypasses row-level security
  expect(owner.rows).toEqual(withRls.rows);
});
