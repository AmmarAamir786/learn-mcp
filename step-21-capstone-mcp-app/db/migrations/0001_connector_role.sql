-- STOCKROOM INVENTORY: the server's own database role (least privilege), as in the sales server (step 6).
-- The owner (neondb_owner) runs migrations and owns the tables. The Worker connects as stockroom_app,
-- which can read and write rows but can't change the schema, can't TRUNCATE and has no BYPASSRLS.
-- Its password is never in a migration: scripts/set-app-password.ts sets it from a git-ignored file.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'stockroom_app') THEN
    CREATE ROLE stockroom_app LOGIN NOINHERIT;
  END IF;
END
$$;
GRANT USAGE ON SCHEMA public TO stockroom_app;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
