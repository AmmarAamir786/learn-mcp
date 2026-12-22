-- BULK IMPORTS (step 12): one row per import, and one row per CSV row once the queue has handled it.
CREATE TABLE imports (
  org_id text NOT NULL,
  import_id uuid NOT NULL,
  -- Who started it. The consumer re-checks that this person is still a member before every batch.
  user_id text NOT NULL,
  total_rows integer NOT NULL CHECK (total_rows > 0),
  -- running until every row has a result; refused if the person lost the right to import meanwhile.
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'finished', 'refused')),
  refused_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  PRIMARY KEY (org_id, import_id)
);

-- The result of each CSV row. The key (company, import, row number) is what makes the consumer
-- idempotent: a retried message finds the row already done, and skips it, so no order is created twice.
CREATE TABLE import_rows (
  org_id text NOT NULL,
  import_id uuid NOT NULL,
  row_number integer NOT NULL CHECK (row_number > 0),
  ok boolean NOT NULL,
  reason text,
  order_id integer,
  PRIMARY KEY (org_id, import_id, row_number),
  FOREIGN KEY (org_id, import_id) REFERENCES imports ON DELETE CASCADE,
  FOREIGN KEY (org_id, order_id) REFERENCES orders
);

ALTER TABLE imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE imports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON imports
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_rows FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON import_rows
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE ON imports, import_rows TO stockroom_app;
REVOKE TRUNCATE ON imports, import_rows FROM PUBLIC, stockroom_app, CURRENT_USER;
