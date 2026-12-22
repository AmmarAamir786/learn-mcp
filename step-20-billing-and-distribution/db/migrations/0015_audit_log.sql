-- AUDIT LOG (step 16): one row per tool call. Who, which tool, when, and whether it worked.
-- Never the arguments or the result: they can hold personal data. Never a secret.
CREATE TABLE audit_log (
  org_id text NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  at timestamptz NOT NULL DEFAULT now(),
  user_id text NOT NULL,
  tool text NOT NULL,
  -- ok, error (a refusal or a recoverable problem), or failed (something broke)
  outcome text NOT NULL CHECK (outcome IN ('ok', 'error', 'failed')),
  request_id uuid NOT NULL,
  PRIMARY KEY (org_id, seq)
);

ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON audit_log
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The server may add rows and read them, never change or delete them.
GRANT SELECT, INSERT ON audit_log TO stockroom_app;
REVOKE UPDATE, DELETE, TRUNCATE ON audit_log FROM PUBLIC, stockroom_app, CURRENT_USER;
