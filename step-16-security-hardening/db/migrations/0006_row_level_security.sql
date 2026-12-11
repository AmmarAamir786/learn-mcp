-- ROW-LEVEL SECURITY: the database itself keeps each company's rows apart.
-- This is a second guard behind the tool code, which also filters by org_id.
--
-- * ENABLE turns the policies on. FORCE makes them apply to the tables' owner too.
-- * The policy has no "TO" role, so it applies to every role, not only stockroom_app.
-- * USING hides other companies' rows from SELECT, UPDATE and DELETE.
-- * WITH CHECK refuses INSERT or UPDATE of a row for another company.
-- * current_setting('app.tenant_id', true) is NULL when no company is set,
--   and "org_id = NULL" is never true, so a query with no company sees nothing (failing closed).
-- The server sets app.tenant_id for one transaction at a time, in forTenant() (src/db.ts).
--
-- Note: a role with BYPASSRLS skips even forced policies. On Neon the owner role has it,
-- so migrations and seed scripts still set the company (see scripts/copy-demo-data.ts).

ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE customers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON customers
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE categories FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON categories
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE products ENABLE ROW LEVEL SECURITY;
ALTER TABLE products FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON products
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON orders
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_items FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON order_items
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE staging.flat_sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.flat_sales FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON staging.flat_sales
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Lists orders newest first quickly, for list_orders' pages.
CREATE INDEX orders_by_date ON orders (org_id, order_date DESC, order_id DESC);
