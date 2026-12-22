**Live MCP URL:** https://learn-mcp-step-06.ammaraamir609.workers.dev/mcp

Route: FDE Hackathon
Hours: in class 0 · at home 1 · total 1   (my own hours testing, reviewing and writing up this step in Claude and ChatGPT, estimated from my project's timeline; Claude wrote the code)

# Step 06 notes

The Step 05 sales server, made ready for real clients. It reaches Neon through Hyperdrive as a limited database role. It pages through orders, gives summaries and creates orders in one transaction. Row-level security in the database keeps each company's rows apart.

## The tools

| Tool | What it does | Writes? |
| --- | --- | --- |
| `list_orders` | Orders, newest first, one page at a time. You can filter by dates, customer and product | No |
| `get_order` | One order with its lines | No |
| `get_sales_summary` | Totals by month, product or customer, plus the grand total | No |
| `create_order` | A new order for an existing customer, at today's prices, in one transaction | Yes |
| `describe_schema`, `answer_business_question`, `compare_designs` | From Step 05 | No |
| `list_company_members` | From Step 04 (admins only) | No |

## How the server reaches the database

```
Claude / ChatGPT → Worker (learn-mcp-step-06) → Hyperdrive → Neon branch step-06
                                     signed in as stockroom_app (no BYPASSRLS)
```

- **Hyperdrive** keeps a pool of warm connections to Neon. A Worker can't keep a connection between requests, so without a pool every request would pay for a new connection and its TLS handshake. With Hyperdrive, "connecting" is fast, and closing only gives the connection back to the pool.
- **Query caching is off** (`--caching-disabled`). A cache remembers answers by SQL text and parameters. It can't see `app.tenant_id`, which we set in the same transaction. So a cached answer for one company could be handed to another (book lesson 19.9).
- **Two roles.** The owner (`neondb_owner`) runs migrations and owns the tables. The Worker uses `stockroom_app`, which is created in `db/migrations/0005_connector_role.sql`. It can read and write sales rows, but it can't create or change tables, can't TRUNCATE, and has no BYPASSRLS. It was made in SQL and not in the Neon console, because a console role joins `neon_superuser` and gets BYPASSRLS.
- **Branches.** `step-06` is production (the live server). `step-06-dev` is for local work (`npm run db:migrate`, `npm run dev`). Each one has its own `stockroom_app` password, kept in the git-ignored `.env.live` and `.env.dev`.

To confirm requests go through Hyperdrive: in the Cloudflare dashboard, open **Storage & Databases → Hyperdrive → learn-mcp-step-06 → Metrics**. You can watch the queries and connections rise while you use the tools in Claude.

## Row-level security

`db/migrations/0006_row_level_security.sql` turns it on for every business table (`customers`, `categories`, `products`, `orders`, `order_items`, `staging.flat_sales`):

```sql
ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders FORCE ROW LEVEL SECURITY;      -- applies to the owner too
CREATE POLICY tenant_isolation ON orders           -- no "TO": applies to every role
  USING (org_id = current_setting('app.tenant_id', true))       -- hides other companies' rows
  WITH CHECK (org_id = current_setting('app.tenant_id', true)); -- refuses writing them
```

- **Failing closed:** with no company set, `current_setting(..., true)` is NULL. `org_id = NULL` is never true, so the query sees nothing.
- **One helper:** `forTenant(ctx, work)` in `src/db.ts` is the only way to reach the database. It starts a transaction and runs `set_config('app.tenant_id', $1, true)` with the company from the verified token. Then it runs the tool's queries and commits. The `true` means "this transaction only", so a pooled connection never carries a company over to the next request.
- **Gaps closed (lesson 19.10):**
  - "Not found" reads the same for a missing order and another company's order.
  - Nobody has TRUNCATE.
  - No SECURITY DEFINER functions, unsafe views or materialized views are reachable.
  - Errors and logs carry only the tool's name and an error code, never rows or names.
- **Seed scripts** set the company too (`scripts/copy-demo-data.ts`). On Neon the owner has BYPASSRLS anyway, but the scripts would still work without it.

## Which test catches which bug

I planted each bug, ran `npm test`, then removed it.

| Planted bug | Data matrix (`test/data-matrix.test.ts`) | Query check (`test/query-check.test.ts`) |
| --- | --- | --- |
| 1. The `orders` policy has `WITH CHECK (true)` | **Caught.** "can't write a row for company B" and "can't move its own row to company B" failed for `orders` (and `security.test.ts` failed too) | Not caught (it only reads) |
| 2. `list_orders` queries outside `forTenant` | **Caught.** With no company set, it saw nothing, so "list_orders shows A's data" failed (and 2 order tests) | Not caught (the SQL is fine) |
| 3. `get_order`'s query has no `org_id` in its WHERE | **Not caught.** Row-level security still hid company B's rows, so every matrix test passed | **Caught.** "query get_order filters by its own company" failed |

Why bug 3 needs its own check: row-level security is the second guard. Bug 3 removes the first guard, and the second hides the mistake. The query check runs every query from `src/queries.ts` twice. The first run is as `stockroom_app` with the company set. The second is as a superuser, which bypasses row-level security, with no company set. A query that filters by its own company gives the same answer both times.

## Run it

- `npm test` starts its own Postgres on this computer and needs no network. It runs 109 tests, in 6 files.
- `npm run db:migrate` (dev branch) and `npm run db:migrate:live` (production branch) run the migrations as the owner.
- `npm run db:app-password[:live]` sets `stockroom_app`'s password from the env file.
- `npm run dev` reads `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` from the git-ignored `.env`, which points at the dev branch as `stockroom_app`.
- `npm run db:seed:live -- <company id>` copies the demo sales into a company.

## Notes for the checker

- **Wrangler, not the Cloudflare CLI:** this step was built, tested and tagged while the bootcamp's stack used Wrangler (`wrangler.jsonc`). The Cloudflare CLI (`cf`, `cloudflare.config.ts`) became generally available on 2026-12-08, and the bootcamp switched its rules to it after these steps were built. This live step was left on Wrangler on purpose, so a working, graded server isn't changed; new steps follow the new rule.
- **Secrets:** every connection string and key lives only in git-ignored local files (`.env.*`, `.dev.vars`); none is in git. The `BETTER_AUTH_SECRET` value in `vitest.config.ts` is a made-up placeholder that only the tests use.
- **The live server and Python's default user agent:** Cloudflare blocks Python's default user agent on `workers.dev` addresses (error 1010, HTTP 403) before the Worker runs. Without it, a call without sign-in gets `401` with `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp"`, which is what Claude and ChatGPT use to sign in.

## Reflection

- **What I learned:** I learned how a Worker reaches Neon safely: Hyperdrive reuses ready connections, the server signs in as a limited database user (stockroom_app), and row-level security makes the database itself hide other companies' rows. I also learned that create_order must run in one transaction so an order is saved completely or not at all.
- **What was hard, and how I got past it:** I found a real bug in list_orders. When there were more orders than fit on one page, the text reply said to call again with the cursor but left the cursor out. ChatGPT read the cursor from the hidden structured data, but Claude reads the text, so it couldn't get page 2. I fixed it by putting the cursor in the text reply, added a test that checks it, and redeployed Step 06.
- **What I will learn next on my own:** I will learn how one server can serve many companies, including a separate database for big clients, and how to write tests that prove one company can never see another's data.
