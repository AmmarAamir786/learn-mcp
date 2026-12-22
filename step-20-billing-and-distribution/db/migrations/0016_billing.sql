-- BILLING (step 20): plans, each company's plan, Stripe Checkout sessions and processed Stripe events.
-- These tables live in the SHARED database for every company (billing is about the account, not the
-- tenant's business data), so the server reaches them with the shared Hyperdrive config.

-- The three plans. Limits are per company per calendar month. price_pkr is what we show; Stripe
-- charges the price in stripe_price_id (filled in by scripts/stripe-setup.ts, test mode).
CREATE TABLE plans (
  plan_id text PRIMARY KEY CHECK (plan_id IN ('free', 'pro', 'business')),
  name text NOT NULL,
  monthly_tool_calls integer NOT NULL CHECK (monthly_tool_calls > 0),
  -- Features beyond the basics: background imports and yearly reports.
  bulk_work boolean NOT NULL,
  price_pkr integer NOT NULL CHECK (price_pkr >= 0),
  stripe_price_id text
);
INSERT INTO plans VALUES
  ('free', 'Free', 300, false, 0, NULL),
  ('pro', 'Pro', 5000, true, 4900, NULL),
  ('business', 'Business', 50000, true, 19900, NULL);
-- Plans are the same for everyone, so they have no org_id and no row-level security; the server only reads them.
GRANT SELECT ON plans TO stockroom_app;
REVOKE TRUNCATE ON plans FROM PUBLIC, stockroom_app, CURRENT_USER;

-- Each company's current plan. No row means the free plan.
CREATE TABLE company_plans (
  org_id text PRIMARY KEY,
  plan_id text NOT NULL REFERENCES plans,
  status text NOT NULL CHECK (status IN ('active', 'canceled')),
  stripe_subscription_id text,
  -- The Stripe "created" time of the last event applied, so an older event can't undo a newer one.
  last_event_created bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Every Checkout session the server created, recorded against the company that asked for it.
-- The webhook finds the company HERE, never from Stripe metadata or anything a client sent.
CREATE TABLE checkout_sessions (
  session_id text PRIMARY KEY,
  org_id text NOT NULL,
  plan_id text NOT NULL REFERENCES plans,
  created_by text NOT NULL,
  subscription_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX checkout_sessions_subscription ON checkout_sessions (subscription_id) WHERE subscription_id IS NOT NULL;

-- Each Stripe event, processed once.
CREATE TABLE stripe_events (
  event_id text PRIMARY KEY,
  org_id text NOT NULL,
  type text NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE company_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_plans FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON company_plans
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE stripe_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE stripe_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON stripe_events
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE checkout_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE checkout_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON checkout_sessions
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
-- The ONE narrow lookup the webhook needs (it arrives with no signed-in user): it may read the single
-- row whose session or subscription ID it was told by Stripe's verified event, and nothing else.
CREATE POLICY stripe_lookup ON checkout_sessions FOR SELECT
  USING (session_id = current_setting('app.stripe_session', true)
      OR subscription_id = current_setting('app.stripe_subscription', true));

GRANT SELECT, INSERT, UPDATE ON company_plans, checkout_sessions, stripe_events TO stockroom_app;
REVOKE TRUNCATE ON company_plans, checkout_sessions, stripe_events FROM PUBLIC, stockroom_app, CURRENT_USER;
