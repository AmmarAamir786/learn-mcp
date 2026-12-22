// Where the tests' Postgres is. From step 8 the database needs the pgvector extension, which the small
// local Postgres of steps 5 to 7 can't load. So the tests use a real Postgres with pgvector:
//   * on this computer: two databases on the Neon "test" branch, named in the git-ignored .env.test;
//   * in CI (GitHub Actions): a pgvector container, named by environment variables in the workflow.
// The tests wipe and rebuild these databases, so never point them at a database you care about.
import { existsSync } from "node:fs";

if (existsSync(".env.test")) process.loadEnvFile(".env.test");

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is missing. Copy env.test.example to .env.test and fill it in (see NOTES.md).`);
  return value;
}

// The owner runs migrations and plants test data. The app URL signs in as stockroom_app, as the Worker does.
function appUrl(ownerUrl: string) {
  const url = new URL(ownerUrl);
  url.username = "stockroom_app";
  url.password = required("TEST_APP_PASSWORD");
  // Neon's "-pooler" address is a connection pooler. The server's role connects directly, as Hyperdrive does.
  url.hostname = url.hostname.replace("-pooler", "");
  url.search = url.searchParams.has("sslmode") ? "?sslmode=require" : "";
  return url.href;
}

export const TEST_OWNER_URL = required("TEST_OWNER_URL");
export const TEST_ENTERPRISE_OWNER_URL = required("TEST_ENTERPRISE_OWNER_URL");
export const TEST_APP_PASSWORD = required("TEST_APP_PASSWORD");
export const TEST_APP_URL = appUrl(TEST_OWNER_URL);
export const TEST_ENTERPRISE_APP_URL = appUrl(TEST_ENTERPRISE_OWNER_URL);
