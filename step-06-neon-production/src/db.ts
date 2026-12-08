import { env } from "cloudflare:workers";
import { Client } from "pg";

// The company a query runs for. It always comes from the verified token, never from tool input.
export type TenantContext = { orgId: string };

// Opens a connection through Hyperdrive, does the work, then always closes it.
// Hyperdrive keeps a pool of warm connections to Neon next to the database, so "opening"
// one here is fast, and closing it only hands the connection back to the pool.
// Not exported: every query must go through forTenant() below.
async function withConnection<Result>(work: (client: Client) => Promise<Result>) {
  const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
  let closing = false;
  // Without this, a dropped connection would crash the request. Once we are closing it ourselves, that is expected.
  client.on("error", (error) => {
    if (!closing) console.error("Lost the database connection:", error.message);
  });
  await client.connect();
  try {
    return await work(client);
  } finally {
    closing = true;
    await client.end();
  }
}

// The only way the tools reach the database.
// It opens a transaction, tells Postgres which company this is (for row-level security),
// runs the tool's queries, and commits. If anything fails, nothing is kept.
// "true" in set_config means "for this transaction only", so the setting can never leak
// to the next request that reuses this pooled connection.
export async function forTenant<Result>(ctx: TenantContext, work: (client: Client) => Promise<Result>) {
  return withConnection(async (client) => {
    await client.query("BEGIN");
    try {
      // The company is sent as a parameter ($1), never pasted into the SQL text.
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [ctx.orgId]);
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  });
}
