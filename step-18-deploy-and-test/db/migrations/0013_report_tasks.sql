-- REPORTS AS MCP TASKS (step 14).
-- A report can now cover several years (year to to_year). A report over more than one year asks the
-- user to confirm its size first: the question waits in pending_input until the client answers it.
ALTER TABLE reports ADD COLUMN to_year integer;
UPDATE reports SET to_year = year;
ALTER TABLE reports ALTER COLUMN to_year SET NOT NULL;
ALTER TABLE reports ADD CONSTRAINT reports_years CHECK (to_year >= year AND to_year - year < 5);
-- The open question for the user, as the Tasks extension's inputRequests: { key, message, orders }.
ALTER TABLE reports ADD COLUMN pending_input jsonb;
