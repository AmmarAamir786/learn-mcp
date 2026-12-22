-- SALES REPORTS (step 13): one row per generate_sales_report Workflow run.
-- report_id is also the Workflow instance's ID, so the tools can find the run from the row and back.
CREATE TABLE reports (
  org_id text NOT NULL,
  report_id uuid NOT NULL,
  -- Who started it (any member) and, later, which admin approved it.
  user_id text NOT NULL,
  approved_by text,
  year integer NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  -- Where the run is: queued, reading, computing, saving, waiting_approval, published, refused or failed.
  status text NOT NULL DEFAULT 'queued',
  -- The finished report: totals by month, product and customer. Small enough for one row.
  report jsonb,
  refused_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  PRIMARY KEY (org_id, report_id)
);

ALTER TABLE reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE reports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON reports
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE ON reports TO stockroom_app;
REVOKE TRUNCATE ON reports FROM PUBLIC, stockroom_app, CURRENT_USER;
