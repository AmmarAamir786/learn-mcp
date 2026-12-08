import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import { migrate } from "../scripts/migrate.ts";

const port = 54329;
export const TEST_DATABASE_URL = `postgresql://postgres:password@127.0.0.1:${port}/postgres`;

// Starts a real, empty Postgres on this computer, builds the tables, and deletes it after the tests.
export default async function setup() {
  const postgres = new EmbeddedPostgres({
    databaseDir: mkdtempSync(join(tmpdir(), "stockroom-test-")),
    port,
    persistent: false,
    initdbFlags: ["--encoding=UTF8", "--locale=C"],
    onLog: () => {},
  });
  await postgres.initialise();
  await postgres.start();
  await migrate(TEST_DATABASE_URL);
  return () => postgres.stop();
}
