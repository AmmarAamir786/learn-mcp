import { env } from "cloudflare:workers";
import { Client } from "pg";

type TestEnv = { TEST_OWNER_URL: string; TEST_APP_URL: string; TEST_ENTERPRISE_OWNER_URL: string; TEST_ENTERPRISE_APP_URL: string };
const urls = env as unknown as TestEnv;

// Which tenant database: the shared one, or the enterprise company's dedicated one.
export type Database = "shared" | "enterprise";

async function connected<Result>(url: string, work: (client: Client) => Promise<Result>) {
  const client = new Client({ connectionString: url });
  client.on("error", () => {});
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

// As the tables' owner. In the test Postgres it is a superuser, so row-level security does not apply to it.
// That is what lets the query check see every company's rows at once.
export function asOwner<Result>(work: (client: Client) => Promise<Result>, database: Database = "shared") {
  return connected(database === "shared" ? urls.TEST_OWNER_URL : urls.TEST_ENTERPRISE_OWNER_URL, work);
}

// As the server's role, stockroom_app, with one company set (or none, when orgId is null),
// inside a transaction that is always rolled back, so a test never leaves anything behind.
export function asApp<Result>(orgId: string | null, work: (client: Client) => Promise<Result>, database: Database = "shared") {
  return connected(database === "shared" ? urls.TEST_APP_URL : urls.TEST_ENTERPRISE_APP_URL, async (client) => {
    await client.query("BEGIN");
    try {
      if (orgId) await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      return await work(client);
    } finally {
      await client.query("ROLLBACK");
    }
  });
}

// Moves a company to the dedicated tier, as scripts/set-tier.ts does, and gives it the demo sales there.
export async function makeDedicated(orgId: string, copy: (client: Client, orgId: string) => Promise<void>) {
  await asOwner((client) =>
    client.query("INSERT INTO tenants (org_id, tier, database_binding) VALUES ($1, 'dedicated', 'HYPERDRIVE_ENTERPRISE')", [orgId]),
  );
  // The tier is cached in KV. Clear it, as a real move would wait out the cache.
  await env.CACHE.delete(`org:${orgId}:tier`);
  await asOwner((client) => copy(client, orgId), "enterprise");
}
