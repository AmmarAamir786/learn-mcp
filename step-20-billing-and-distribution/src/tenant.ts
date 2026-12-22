// The tenant module: who is calling, for which company, with what rights, and where that company's data lives.
// It is worked out ONCE per request (resolveTenant) and handed to every tool. Nothing else decides it.
import { env } from "cloudflare:workers";
import { getRole, type Role } from "./auth";
import { readTier } from "./db";

export type Tier = "shared" | "dedicated";
// The Worker's Hyperdrive bindings, one per tenant database. See wrangler.jsonc.
export type DatabaseBinding = "HYPERDRIVE" | "HYPERDRIVE_ENTERPRISE";

export type TenantContext = {
  orgId: string; // the company, only ever from the verified token
  userId: string; // the person, only ever from the verified token
  role: Role; // their role in that company right now, read from the database on every request
  tier: Tier; // shared tables with row-level security, or a dedicated database
  database: DatabaseBinding; // which Hyperdrive config reaches the company's data
  requestId: string; // ties logs, and later queue messages and jobs, to this one request
};

// What background work carries (queue messages, Workflow params, tasks, events: steps 12 to 15).
// The handler must check it again before touching data, because the person may have been removed since.
export type TenantEnvelope = { orgId: string; userId: string; requestId: string };

export function envelopeOf(ctx: TenantContext): TenantEnvelope {
  return { orgId: ctx.orgId, userId: ctx.userId, requestId: ctx.requestId };
}

// Names in shared stores (KV keys, cache entries, log fields) always start with the company,
// so two companies can never share one. Parts can't contain ":" so one name can't pose as another.
export function tenantKey(ctx: Pick<TenantContext, "orgId">, ...parts: string[]) {
  if (!parts.length) throw new Error("tenantKey needs at least one part, such as \"settings\".");
  for (const part of [ctx.orgId, ...parts]) {
    if (!part || part.includes(":")) throw new Error(`"${part}" can't be part of a key: it is empty or has a ":".`);
  }
  return `org:${ctx.orgId}:${parts.join(":")}`;
}

// The name of one person's Durable Object in one company (used from step 11).
export function tenantObjectName(ctx: Pick<TenantContext, "orgId" | "userId">) {
  return `${tenantKey(ctx, "user", ctx.userId)}`;
}

// How long a company's tier is cached in KV. Moving a company between tiers is rare and done by
// the owner (scripts/set-tier.ts), so a few minutes' delay is fine and saves a query on every request.
const TIER_CACHE_SECONDS = 300;

export type TierRow = { tier: Tier; database: DatabaseBinding };

// Which tier a company is on. Read from the shared database's tenants table (no row: shared tier),
// with the company set for the transaction, then cached in KV under org:<orgId>:tier.
async function tierOf(orgId: string): Promise<TierRow> {
  const key = tenantKey({ orgId }, "tier");
  const cached = await env.CACHE.get<TierRow>(key, "json");
  if (cached) return cached;
  const row = (await readTier(orgId)) ?? { tier: "shared", database: "HYPERDRIVE" };
  await env.CACHE.put(key, JSON.stringify(row), { expirationTtl: TIER_CACHE_SECONDS });
  return row;
}

// Works out the tenant context from a verified token's subject and company claim.
// Returns null if the person is not (or no longer) a member of that company.
export async function resolveTenant(userId: string | undefined, orgId: unknown): Promise<TenantContext | null> {
  if (!userId || typeof orgId !== "string" || !orgId) return null;
  // Membership and role come from the database on EVERY request, never from the token alone,
  // so a removed member or a demoted admin loses access on their very next call.
  const role = await getRole(env.DB, userId, orgId);
  if (!role) return null;
  const { tier, database } = await tierOf(orgId);
  return { orgId, userId, role, tier, database, requestId: crypto.randomUUID() };
}
