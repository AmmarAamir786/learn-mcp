-- EVENTS (step 15): the transactional outbox.
-- An event is written here IN THE SAME TRANSACTION as the change that caused it (a new order).
-- So a rolled-back order never sends an event, and a crash after the commit never loses one:
-- a publisher sends every row that has no published_at yet, through a queue.
CREATE TABLE event_outbox (
  org_id text NOT NULL,
  -- Ever-increasing, so it doubles as the cursor for events/poll.
  seq bigint GENERATED ALWAYS AS IDENTITY,
  -- The event's stable ID. A client that receives the same event twice can ignore the copy.
  event_id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (name IN ('order.created', 'sales.threshold_reached')),
  -- Small and actionable, never full personal data (no emails, no addresses).
  data jsonb NOT NULL,
  -- For sales.threshold_reached: one per company and month, so the threshold is announced once.
  once_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  PRIMARY KEY (org_id, seq),
  UNIQUE (event_id),
  UNIQUE (org_id, once_key)
);
CREATE INDEX event_outbox_unpublished ON event_outbox (created_at) WHERE published_at IS NULL;

ALTER TABLE event_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE event_outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON event_outbox
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE ON event_outbox TO stockroom_app;
REVOKE TRUNCATE ON event_outbox FROM PUBLIC, stockroom_app, CURRENT_USER;
