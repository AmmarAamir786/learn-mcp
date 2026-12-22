-- TENANTS AND COMPANY SETTINGS (step 7).
-- These migrations run on EVERY tenant database: the shared one and each dedicated one
-- (npm run db:migrate:live runs them across all of them), so every database has the same tables.

-- Which tier a company is on, and so which database its data lives in.
-- Read in the shared database only. No row means the company is on the shared tier.
CREATE TABLE tenants (
  org_id text PRIMARY KEY,
  tier text NOT NULL CHECK (tier IN ('shared', 'dedicated')),
  -- The name of the Worker's Hyperdrive binding that reaches this company's database.
  database_binding text NOT NULL CHECK (database_binding IN ('HYPERDRIVE', 'HYPERDRIVE_ENTERPRISE')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((tier = 'shared') = (database_binding = 'HYPERDRIVE'))
);

-- A company's own settings. One row per company; no row means the defaults.
CREATE TABLE company_settings (
  org_id text PRIMARY KEY,
  currency text NOT NULL DEFAULT 'PKR' CHECK (currency IN ('PKR', 'USD', 'AED', 'GBP', 'EUR')),
  -- The month the company's financial year starts (7 = July, common in Pakistan).
  fiscal_year_start_month integer NOT NULL DEFAULT 7 CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  -- An order above this total counts as a large order. 0 means "not set".
  sales_threshold numeric(12, 2) NOT NULL DEFAULT 0 CHECK (sales_threshold >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text NOT NULL
);

-- The same forced row-level security as every business table (step 6).
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tenants
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON company_settings
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The server may read its company's tier, but only the owner (scripts/set-tier.ts) may change it.
GRANT SELECT ON tenants TO stockroom_app;
GRANT SELECT, INSERT, UPDATE ON company_settings TO stockroom_app;
REVOKE TRUNCATE ON tenants, company_settings FROM PUBLIC, stockroom_app, CURRENT_USER;
