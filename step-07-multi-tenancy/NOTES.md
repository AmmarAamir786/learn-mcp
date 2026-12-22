**Live MCP URL:** https://learn-mcp-step-07.ammaraamir609.workers.dev/mcp

Route: FDE Hackathon
Hours: in class 0 · at home 1 · total 1   (my own hours testing, reviewing and writing up this step in Claude and ChatGPT, estimated from my project's timeline; Claude wrote the code)

# Step 07 notes

The sales server now serves many companies by design. Most companies share tables protected by row-level security. An enterprise company can have its own database. The full comparison, decision and test results are in [TENANCY.md](TENANCY.md).

## What's new

| Part | File | What it does |
| --- | --- | --- |
| Tenant module | `src/tenant.ts` | Works out `{ orgId, userId, role, tier, database, requestId }` once per request. Also holds `tenantKey`, `tenantObjectName` and `TenantEnvelope` |
| Tenant router | `src/db.ts` | `forTenant(ctx)` reaches the company's own database (shared or dedicated) with RLS set |
| Tenants and settings | `db/migrations/0007_tenants_and_settings.sql` | The `tenants` table (tier and database) and `company_settings`, both with forced RLS |
| Company tools | `src/company.ts` | `list_my_companies`, `get_company_settings`, `update_company_settings`, `invite_member`, `remove_member`, `list_company_members` |
| Invitation page | `src/pages.ts` | `/accept-invitation?id=…`: sign in, then accept or decline |
| Cross-tenant suite | `test/tenancy/cross-tenant.test.ts` | Company A (shared) tries to reach company B (dedicated) every way it can |

## Where the data lives

| Company tier | Hyperdrive binding | Neon database (branch `step-07`) |
| --- | --- | --- |
| Shared (default) | `HYPERDRIVE` | `neondb` |
| Dedicated (enterprise) | `HYPERDRIVE_ENTERPRISE` | `stockroom_enterprise` |

To check which database a company's queries reached:
- In the Cloudflare dashboard, open **Hyperdrive**. Compare the metrics of `learn-mcp-step-07` and `learn-mcp-step-07-enterprise` while each company uses the tools.
- Or in the Neon console, open **Monitoring** for the branch and pick the database.

## Useful commands

- `npm run db:migrate:live`: the migrations on every tenant database.
- `npm run db:seed:live -- <company id>`: the demo sales, put in the company's own database.
- `npm run tenant:dedicated:live -- <company id>`: move a new company to its own database. The tier is cached for up to 5 minutes.
- `npm run verify-email:live -- <email>`: mark a test address verified, so it can accept an invitation (see TENANCY.md).
- `npm test`: 135 tests, including the cross-tenant suite.

## Notes for the checker

- **Wrangler, not the Cloudflare CLI:** this step was built, tested and tagged while the bootcamp's stack used Wrangler (`wrangler.jsonc`). The Cloudflare CLI (`cf`, `cloudflare.config.ts`) became generally available on 2026-12-08, and the bootcamp switched its rules to it after these steps were built. This live step was left on Wrangler on purpose, so a working, graded server isn't changed; new steps follow the new rule.
- **Secrets:** every connection string and key lives only in git-ignored local files (`.env.*`, `.dev.vars`); none is in git. The `BETTER_AUTH_SECRET` value in `vitest.config.ts` is a made-up placeholder that only the tests use.
- **The live server and Python's default user agent:** Cloudflare blocks Python's default user agent on `workers.dev` addresses (error 1010, HTTP 403) before the Worker runs. Without it, a call without sign-in gets `401` with `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp"`, which is what Claude and ChatGPT use to sign in.

## Reflection

- **What I learned:** I learned how one server can serve many companies safely. The company comes only from the signed token, never from tool input, and membership and role are checked in the database on every request, so a removed or demoted person is refused on their next call. Most companies share tables protected by row-level security, and an enterprise company can have its own database. My cross-tenant tests try to reach company B from company A in many ways, and they all fail.
- **What was hard, and how I got past it:** The browser cookie kept signing me in as company A, so every time I tried to connect as the second person I was still A and couldn't test company B properly. I got past it by removing the cookies for the site, so the browser forgot the old sign-in and I could sign in as the other person.
- **What I will learn next on my own:** I will learn how to search by meaning with embeddings, while keeping every search limited to the signed-in company.
