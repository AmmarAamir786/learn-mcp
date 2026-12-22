// Checks on the database itself: the server's role, the policies, and the gaps from book lesson 19.10.
import { expect, test } from "vitest";
import { asApp, asOwner } from "./database";

const BUSINESS_TABLES = ["customers", "categories", "products", "orders", "order_items", "staging.flat_sales", "tenants", "company_settings", "policy_documents", "policy_passages", "company_playbooks", "imports", "import_rows", "reports", "event_outbox", "audit_log", "company_plans", "stripe_events"];

test("the server's role can't skip row-level security or change the schema", async () => {
  const { rows } = await asOwner((client) =>
    client.query("SELECT rolsuper, rolbypassrls, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname = 'stockroom_app'"),
  );
  expect(rows).toEqual([{ rolsuper: false, rolbypassrls: false, rolcreatedb: false, rolcreaterole: false }]);
  await expect(asApp("anyone", (client) => client.query("CREATE TABLE sneaky (id int)"))).rejects.toThrow("permission denied");
  await expect(asApp("anyone", (client) => client.query("ALTER TABLE orders ADD COLUMN sneaky int"))).rejects.toThrow();
  await expect(asApp("anyone", (client) => client.query("DROP TABLE order_items"))).rejects.toThrow();
});

test("every business table has forced row-level security and a company policy for reads and writes", async () => {
  for (const table of BUSINESS_TABLES) {
    const { rows } = await asOwner((client) =>
      client.query(
        `SELECT c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced
         FROM pg_class AS c WHERE c.oid = $1::regclass`,
        [table],
      ),
    );
    expect(rows[0], table).toEqual({ enabled: true, forced: true });
    // Every policy on the table. polroles {0} means "every role" (PUBLIC), not only stockroom_app.
    const policies = await asOwner((client) =>
      client.query(
        `SELECT polcmd AS command, polroles::text AS roles,
           pg_get_expr(polqual, polrelid) AS using, pg_get_expr(polwithcheck, polrelid) AS check
         FROM pg_policy WHERE polrelid = $1::regclass`,
        [table],
      ),
    );
    const company = "(org_id = current_setting('app.tenant_id'::text, true))";
    expect(policies.rows, table).toEqual([{ command: "*", roles: "{0}", using: company, check: company }]);
  }
});

test("with no company set, the server's role sees nothing (failing closed)", async () => {
  for (const table of BUSINESS_TABLES) {
    const { rows } = await asApp(null, (client) => client.query(`SELECT count(*)::int AS n FROM ${table}`));
    expect(rows[0].n, table).toBe(0);
  }
});

test("nobody may TRUNCATE a business table, because row-level security doesn't apply to it", async () => {
  const { rows } = await asOwner((client) =>
    client.query(
      `SELECT c.oid::regclass::text AS table, a.grantee::regrole::text AS role
       FROM pg_class AS c, aclexplode(c.relacl) AS a
       WHERE c.oid = ANY($1::regclass[]) AND a.privilege_type = 'TRUNCATE'`,
      [BUSINESS_TABLES],
    ),
  );
  expect(rows).toEqual([]);
  await expect(asApp("anyone", (client) => client.query("TRUNCATE orders CASCADE"))).rejects.toThrow("permission denied");
});

test("the server's role can't reach a SECURITY DEFINER function, an unsafe view or a materialized view", async () => {
  const { rows } = await asOwner((client) =>
    client.query(`
      SELECT 'definer function' AS kind, p.oid::regprocedure::text AS name FROM pg_proc AS p
        JOIN pg_namespace AS n ON n.oid = p.pronamespace
        WHERE p.prosecdef AND n.nspname IN ('public', 'staging') AND has_function_privilege('stockroom_app', p.oid, 'EXECUTE')
      UNION ALL
      SELECT 'view without security_invoker', c.oid::regclass::text FROM pg_class AS c
        JOIN pg_namespace AS n ON n.oid = c.relnamespace
        WHERE c.relkind = 'v' AND n.nspname IN ('public', 'staging')
          AND NOT coalesce('security_invoker=true' = ANY(c.reloptions), false)
          AND has_table_privilege('stockroom_app', c.oid, 'SELECT')
      UNION ALL
      SELECT 'materialized view', c.oid::regclass::text FROM pg_class AS c
        JOIN pg_namespace AS n ON n.oid = c.relnamespace
        WHERE c.relkind = 'm' AND n.nspname IN ('public', 'staging') AND has_table_privilege('stockroom_app', c.oid, 'SELECT')`),
  );
  expect(rows).toEqual([]);
});

test("the server's role can't read the migrations table", async () => {
  await expect(asApp("anyone", (client) => client.query("SELECT * FROM schema_migrations"))).rejects.toThrow("permission denied");
});
