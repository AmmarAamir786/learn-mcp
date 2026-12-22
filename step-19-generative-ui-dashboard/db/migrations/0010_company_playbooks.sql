-- A COMPANY'S PLAYBOOK (step 10): the settings the company-playbook skill is built from.
-- Stored as plain data (numbers and short texts), never as instructions. The server renders
-- them into the skill as quoted data, under a clear heading.
CREATE TABLE company_playbooks (
  org_id text PRIMARY KEY,
  -- The company's sales target for one month, in its own currency.
  monthly_sales_target numeric(14, 2) NOT NULL DEFAULT 0 CHECK (monthly_sales_target >= 0),
  -- Short notes on products: payment and delivery terms, minimum quantities, and so on.
  product_terms text NOT NULL DEFAULT '' CHECK (length(product_terms) <= 600),
  -- Who signs off what, in order, such as "Sales manager approves discounts over 10%".
  sign_off_steps text[] NOT NULL DEFAULT '{}' CHECK (cardinality(sign_off_steps) <= 6),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text NOT NULL
);

ALTER TABLE company_playbooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_playbooks FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON company_playbooks
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE ON company_playbooks TO stockroom_app;
REVOKE TRUNCATE ON company_playbooks FROM PUBLIC, stockroom_app, CURRENT_USER;
