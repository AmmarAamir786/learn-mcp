-- THE SERVER'S OWN DATABASE ROLE (least privilege).
-- Two roles from now on:
--   * the owner role (neondb_owner on Neon) runs these migrations and owns the tables;
--   * stockroom_app is the role the Worker connects as, through Hyperdrive.
-- stockroom_app can read and write business rows, but can't change the schema,
-- can't TRUNCATE, and has NOBYPASSRLS, so row-level security (next file) always applies to it.
--
-- Why in SQL and not in the Neon console: a role made in the console or the API joins
-- neon_superuser and gets BYPASSRLS, which would skip every policy.
-- The password is never in a migration. scripts/set-app-password.ts sets it from a git-ignored file.

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'stockroom_app') THEN
    -- A new role has none of SUPERUSER, CREATEDB, CREATEROLE or BYPASSRLS unless we say so.
    -- test/security.test.ts reads rolbypassrls and fails if it is ever true.
    CREATE ROLE stockroom_app LOGIN NOINHERIT;
  END IF;
END
$$;

-- It may use the tables, but not create anything in the schemas.
GRANT USAGE ON SCHEMA public TO stockroom_app;
GRANT USAGE ON SCHEMA staging TO stockroom_app;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

GRANT SELECT, INSERT, UPDATE, DELETE ON customers, categories, products, orders, order_items TO stockroom_app;
-- The old spreadsheet is only read, by compare_designs.
GRANT SELECT ON staging.flat_sales TO stockroom_app;
-- Needed to add rows with a generated ID, such as a new order.
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO stockroom_app;

-- Row-level security does not apply to TRUNCATE, so nobody gets it: not the server, not the owner.
REVOKE TRUNCATE ON customers, categories, products, orders, order_items, staging.flat_sales FROM PUBLIC, stockroom_app, CURRENT_USER;
