import { env } from "cloudflare:workers";
import { Client } from "pg";
// Tools and helpers use this type for the client forTenant() hands them, so only this file imports the driver.
export type { Client };
import { span } from "./observe";
import type { DatabaseBinding, TenantContext, TierRow } from "./tenant";

// Opens a connection through one of the Worker's Hyperdrive configs, does the work, then always closes it.
// Hyperdrive keeps a pool of warm connections to Neon next to the database, so "opening"
// one here is fast, and closing it only hands the connection back to the pool.
// Not exported: every query must go through forTenant() below.
async function withConnection<Result>(database: DatabaseBinding, work: (client: Client) => Promise<Result>) {
  const client = new Client({ connectionString: env[database].connectionString });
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

// The tenant router, and the only way the tools reach the database.
// It picks the company's own database (shared, or its dedicated one) from the tenant context,
// opens a transaction, tells Postgres which company this is (for row-level security),
// runs the tool's queries, and commits. If anything fails, nothing is kept.
// Tools never know which tier they are on: they only ever call forTenant(ctx, ...).
// "true" in set_config means "for this transaction only", so the setting can never leak
// to the next request that reuses this pooled connection.
export async function forTenant<Result>(ctx: Pick<TenantContext, "orgId" | "database"> & { requestId?: string }, work: (client: Client) => Promise<Result>) {
  // Logged as a span: how long the whole transaction took, including getting a connection from Hyperdrive.
  return span(`db.transaction:${ctx.database}`, ctx.requestId, () => withConnection(ctx.database, async (client) => {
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
  }));
}

// Which tier a company is on, from the tenants table in the SHARED database (no row: shared tier).
// Used only by resolveTenant(), before the company's own database is known.
export async function readTier(orgId: string): Promise<TierRow | null> {
  const { rows } = await forTenant({ orgId, database: "HYPERDRIVE" }, (client) =>
    client.query<TierRow>("SELECT tier, database_binding AS database FROM tenants WHERE org_id = $1", [orgId]),
  );
  return rows[0] ?? null;
}

// The webhook's ONE narrow lookup (step 20). Stripe's verified event names a Checkout session or a
// subscription; this returns only the company that session or subscription was recorded against.
// It sets app.stripe_session or app.stripe_subscription for one transaction, which the stripe_lookup
// policy on checkout_sessions matches. No company is set, so nothing else is visible.
export async function companyForStripe(kind: "session" | "subscription", id: string): Promise<{ orgId: string; planId: string } | null> {
  return withConnection("HYPERDRIVE", async (client) => {
    await client.query("BEGIN");
    try {
      await client.query(`SELECT set_config('app.stripe_${kind}', $1, true)`, [id]);
      const column = kind === "session" ? "session_id" : "subscription_id";
      const { rows } = await client.query<{ org_id: string; plan_id: string }>(`SELECT org_id, plan_id FROM checkout_sessions WHERE ${column} = $1`, [id]);
      await client.query("COMMIT");
      return rows[0] ? { orgId: rows[0].org_id, planId: rows[0].plan_id } : null;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  });
}
