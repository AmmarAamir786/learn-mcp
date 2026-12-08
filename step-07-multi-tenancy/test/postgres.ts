import { mkdtempSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import { Client } from "pg";
import { migrate } from "../scripts/migrate.ts";

const port = 54329;
// The owner (a superuser here): runs migrations and plants test data, as neondb_owner does on Neon.
export const TEST_OWNER_URL = `postgresql://postgres:password@127.0.0.1:${port}/postgres`;
// The server's limited role, the one the Worker uses through Hyperdrive. Only these tests use this password.
export const TEST_APP_PASSWORD = "a-made-up-password-that-only-the-tests-use";
export const TEST_APP_URL = `postgresql://stockroom_app:${TEST_APP_PASSWORD}@127.0.0.1:${port}/postgres`;
// A second database in the same Postgres, standing in for an enterprise company's dedicated Neon database.
export const TEST_ENTERPRISE_OWNER_URL = `postgresql://postgres:password@127.0.0.1:${port}/enterprise`;
export const TEST_ENTERPRISE_APP_URL = `postgresql://stockroom_app:${TEST_APP_PASSWORD}@127.0.0.1:${port}/enterprise`;

// True if something already listens on the port, such as a Postgres left over from an earlier run.
function isPortBusy() {
  return new Promise<boolean>((resolve) => {
    const socket = createConnection({ port, host: "127.0.0.1" });
    socket.once("connect", () => resolve(!socket.end()));
    socket.once("error", () => resolve(false));
  });
}

// Starts a real, empty Postgres on this computer, builds the tables, and deletes it after the tests.
export default async function setup() {
  if (await isPortBusy()) {
    throw new Error(`Port ${port} is busy, probably a test Postgres left over from an earlier run. End the postgres.exe processes (Task Manager), then run the tests again.`);
  }
  const postgres = new EmbeddedPostgres({
    databaseDir: mkdtempSync(join(tmpdir(), "stockroom-test-")),
    port,
    persistent: false,
    initdbFlags: ["--encoding=UTF8", "--locale=C"],
    onLog: () => {},
  });
  await postgres.initialise();
  await postgres.start();
  const client = new Client({ connectionString: TEST_OWNER_URL });
  await client.connect();
  await client.query("CREATE DATABASE enterprise");
  // The same numbered migrations on every tenant database, as npm run db:migrate does.
  await migrate(TEST_OWNER_URL);
  await migrate(TEST_ENTERPRISE_OWNER_URL);
  // The migrations create stockroom_app without a password. Give it the test one.
  await client.query(`ALTER ROLE stockroom_app PASSWORD '${TEST_APP_PASSWORD}'`);
  await client.end();
  return () => postgres.stop();
}
