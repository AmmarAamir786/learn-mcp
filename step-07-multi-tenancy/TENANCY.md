# Tenancy decision record

**Status:** decided, Step 07 (2026-12-08)
**Context:** Stockroom's customers are companies (tenants). Each company's sales data must never reach another company. Most customers are small distributors. A few larger ones will ask for their data to be kept apart for compliance, and will pay more for it.

## The three isolation models

| | Shared schema + row-level security | Schema per tenant | Database (or Neon project) per tenant |
| --- | --- | --- | --- |
| **Isolation** | Logical. Every row carries `org_id`, and forced RLS policies filter every query. A missing policy or a role with BYPASSRLS would leak. | Better. Each company's tables are in its own schema. A wrong `search_path` would leak. | Strongest. Separate databases, so a query can't even name another company's tables. |
| **Cost** | Lowest. One database, and it scales to zero when idle. | Low. One database, but thousands of schemas strain the catalogue. | Highest per company. Each needs its own database, Hyperdrive config and connection pool. |
| **Migrations** | One run covers every company. | One run per schema. A failure partway leaves companies on different versions. | One run per database. Needs a script that loops through them all. |
| **Noisy neighbours** | One busy company slows the others. | The same: they share the compute. | None. Each database has its own compute. |
| **Backups and restore** | Restoring one company means picking out its rows. | Restore one schema. | Restore or branch one database on its own (Neon's point-in-time restore). |
| **Compliance** | Hard to prove separation to an auditor. | Moderate. | Easy to prove. Data residency is possible per company. |

## Decision

- **Shared tier (default):** shared schema with forced row-level security, as built in Step 06. It is cheap, needs one migration run, and is right for most small companies.
- **Dedicated tier (enterprise):** a company can have its own Neon database (`stockroom_enterprise` on the `step-07` branch), reached through its own Hyperdrive config, `HYPERDRIVE_ENTERPRISE`. It uses the same numbered migrations, including the same RLS policies, so a dedicated company is protected twice.
- **Schema per tenant:** not used. It costs as much migration effort as separate databases, but doesn't remove noisy neighbours.

## How it is built

- **One tenant context per request.** `src/tenant.ts` `resolveTenant()` builds `{ orgId, userId, role, tier, database, requestId }` once, in `handleMcp`, and passes it to every tool.
  - The **company** comes only from the verified token. The person chose it when they connected, and a token speaks for one company for its whole life. No tool switches companies: `list_my_companies` tells the person to reconnect.
  - **Membership and role** are read from the `member` table on every request. So a removed member, or a demoted admin, loses access on their very next call, not when their token runs out.
  - The **tier** is read from the `tenants` table in the shared database (no row means shared), then cached in KV under `org:<orgId>:tier` for 5 minutes.
- **Tenant router.** `forTenant(ctx, work)` in `src/db.ts` picks the Hyperdrive config named in `ctx.database`. It then opens a transaction and sets `app.tenant_id`. Tools only ever call `forTenant`, so they never know which tier they are on.
- **No company or user IDs as tool input.** A test reads every tool's input schema and fails if a field looks like one. Extra fields such as `org_id` are ignored.
- **Names in shared stores** start with the company: `tenantKey(ctx, "settings")` gives `org:<orgId>:settings`, and `tenantObjectName(ctx)` gives `org:<orgId>:user:<userId>` (for Step 11). A key part can't contain `:`, so it can't pose as another company's key.
- **Background work** (Steps 12 to 15) will carry a `TenantEnvelope` (`{ orgId, userId, requestId }`). The handler will check it again before it touches data.
- **Migrations across every tenant database:** `npm run db:migrate:live` (`scripts/migrate-all.ts`).
- **Moving a company to the dedicated tier:** `npm run tenant:dedicated:live -- <company id>` (`scripts/set-tier.ts`). It only moves a new company with no shared sales yet. Copying existing data between databases is a bigger job that this script doesn't do.

## Every place the server touches company data

| Place | How it gets the tenant |
| --- | --- |
| Sales tools (`src/sales.ts`) | `forTenant(ctx)`: the company's own database, RLS set per transaction, plus `org_id = $1` in every query |
| Settings tools | Neon `company_settings` through `forTenant(ctx)`, cached in KV under `tenantKey(ctx, "settings")` |
| Member tools | D1 `member`/`invitation`, always filtered by `ctx.orgId`. Admin tools check `ctx.role` |
| KV | Only keys built by `tenantKey` |
| Logs | Only the tool name, error code, company ID and request ID. Never rows, names or emails |
| Resources and prompts | None since Step 05 (a test checks that both lists are empty) |

## Invitations: a known limit

`invite_member` returns a link (`/accept-invitation?id=…`). The invited person opens it, signs in, and accepts. Better Auth then checks two things: the signed-in email must match the invitation, and that email must be **verified** (`requireEmailVerificationOnInvitation`).

This server sends no email yet, so nobody can verify their address by clicking a link. Until email is added (a later step), the server's owner marks a test address verified by hand: `npm run verify-email:live -- <email>`. Without this check, anyone who signed up with someone else's address could join that person's company.

## Results of the cross-tenant suite (`test/tenancy/`)

Company A is on the shared tier. Company B is on the dedicated tier. Run with `npm test` (135 tests in all; on 2026-12-08 all passed).

| Attempt | Result |
| --- | --- |
| B's data lives only in B's own database, and A's only in the shared one | ✅ checked directly in both databases |
| Guessed order IDs: A asks for B's order and the 10 IDs around it | ✅ never shows B's order |
| A tool argument naming B (`org_id`, `orgId`, `company`, `user_id`) | ✅ ignored: A sees only its own orders |
| No tool takes a company or user ID as input | ✅ |
| Resources or prompts | ✅ none are offered |
| A query with its WHERE clause removed | ✅ RLS still shows only A's rows. In B's database, A's setting sees nothing |
| KV keys | ✅ every key starts with `org:<id>:`. A's settings change doesn't touch B's |
| Connecting as a company A isn't a member of | ✅ refused: the token never names B |
| Invited member joins B, then is removed | ✅ works until removed, then the very next call gets 403 |
| A member using admin tools | ✅ 403 for all four |
| A demoted admin | ✅ the next call to an admin tool gets 403 |
| Removing yourself, or someone outside the company | ✅ refused. An outsider reads the same as a made-up address |

The Step 06 data matrix and query check still pass, now also covering the `tenants` and `company_settings` tables.
