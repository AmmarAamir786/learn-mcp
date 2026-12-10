import { Client } from "pg";
import { migrate } from "../scripts/migrate.ts";
import { TEST_APP_PASSWORD, TEST_ENTERPRISE_OWNER_URL, TEST_OWNER_URL } from "./test-env.ts";

// Empties one test database: drops every table, the vector extension and the migrations list.
async function reset(url: string) {
  const client = new Client({ connectionString: url });
  client.on("error", () => {});
  await client.connect();
  try {
    const { rows } = await client.query("SELECT current_database() AS name");
    // A last check, so a wrong URL can never wipe a real step's database.
    if (!/test|^postgres$|^enterprise$/.test(rows[0].name)) throw new Error(`Refusing to wipe "${rows[0].name}": test databases have "test" in their name.`);
    await client.query("DROP SCHEMA IF EXISTS staging CASCADE");
    await client.query("DROP SCHEMA IF EXISTS public CASCADE");
    await client.query("CREATE SCHEMA public");
  } finally {
    await client.end();
  }
}

// Rebuilds both test databases (shared and "enterprise") from the numbered migrations before the tests.
export default async function setup() {
  for (const url of [TEST_OWNER_URL, TEST_ENTERPRISE_OWNER_URL]) {
    await reset(url);
    await migrate(url);
  }
  // The migrations create stockroom_app without a password. Give it the test one.
  const client = new Client({ connectionString: TEST_OWNER_URL });
  await client.connect();
  const { rows } = await client.query("SELECT format('ALTER ROLE stockroom_app PASSWORD %L', $1::text) AS sql", [TEST_APP_PASSWORD]);
  await client.query(rows[0].sql);
  await client.end();
}
