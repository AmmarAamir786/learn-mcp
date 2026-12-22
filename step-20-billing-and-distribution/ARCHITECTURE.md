# Architecture: the boundaries of this server

When coding agents write most of the code, nobody reads every line. So we govern the **shape** of the server instead: a few rules about which module may do what. `scripts/check-architecture.sh` checks each rule a text search can check, and CI runs it on every push.

> **Status: proposed by Claude from what the code does today (2026-12-08). Ammar decides each rule.** Change a rule in its own commit, never in the same commit as the code it governs.

## The modules

| Module | Its job |
| --- | --- |
| `src/index.ts` | HTTP routes, token checks, one tenant context per request, builds the MCP server |
| `src/tenant.ts` | The tenant context, `tenantKey`, `tenantObjectName` and `TenantEnvelope` |
| `src/db.ts` | **The tenant router:** the only way to the database (`forTenant`) |
| `src/auth.ts`, `src/pages.ts`, `src/client-metadata.ts` | Sign-in (Better Auth) and its pages |
| `src/sales.ts`, `src/company.ts`, `src/search.ts`, `src/draft.ts`, `src/imports.ts`, `src/reports.ts`, `src/events.ts`, `src/skills.ts` | Tools, and the work behind them |
| `src/queries.ts`, `src/questions.ts` | Every tool's SQL, in one place (checked by `test/query-check.test.ts`) |
| `src/guard.ts`, `src/confirm.ts`, `src/observe.ts` | Audit, token claims, confirmations, logs and spans |
| `src/user-state.ts`, `src/report-workflow.ts` | The Durable Object and Workflow classes |
| `widgets/` | React widgets that run in the host's iframe (browser code) |

## The rules

| # | Rule | Why | Checked by |
| --- | --- | --- | --- |
| 1 | Only `src/db.ts` imports the database driver (`pg`) at run time. Type-only imports are fine | Every query must go through `forTenant`, which sets the company | `check-architecture.sh` |
| 2 | Only `src/db.ts` opens or ends a transaction (`BEGIN`, `COMMIT`, `ROLLBACK`) | The company setting lives for one transaction; a second place could forget it | `check-architecture.sh` |
| 3 | Only `src/db.ts` calls `set_config` (sets `app.tenant_id`) | One place decides which company a query runs for | `check-architecture.sh` |
| 4 | Keys that start with `org:` are built only in `src/tenant.ts` | KV keys and Durable Object names must start with the right company, built one way | `check-architecture.sh` |
| 5 | Durable Objects are reached (`getByName`) only in `src/draft.ts`, `src/events.ts` and `src/billing.ts` (rule changed in step 20: commit this rule change on its own, before the code), with a name from `tenantObjectName` or `tenantKey` | A name from tool input would let anyone reach anyone's object | `check-architecture.sh` (files); code review (the name) |
| 6 | Secrets are read from `env` only where used: `BETTER_AUTH_SECRET` in `src/auth.ts`, `REQUEST_STATE_KEY` in `src/confirm.ts` | Fewer places that could log or return a secret | `check-architecture.sh` |
| 7 | `widgets/` never imports from `src/` | Widgets run in the browser; server code (and its secrets) must never be bundled into them | `check-architecture.sh` |
| 8 | `console.log` only in `src/observe.ts` | Normal log lines go through one module, as structured JSON with safe fields. Only `console.log` is checked: other files still use `console.error` for failures, and not every one of those lines is structured | `check-architecture.sh` |
| 9 | No tool input has a company or user ID field | The company and user come only from the verified token | `test/tenancy/cross-tenant.test.ts` |
| 10 | Every read query in `src/queries.ts` filters by `org_id = $1` | The first guard, in front of row-level security. The test covers the read queries (`READ_QUERIES`) only, not the write queries | `test/query-check.test.ts` |

## Proof that the check enforces the rules

On 2026-12-08 I added `import { Client as DirectClient } from "pg";` to `src/sales.ts`, ran the check, then removed it:

```
RULE 1 (only db.ts imports the database driver): src/sales.ts:1:import { Client as DirectClient } from "pg"; // planted on purpose, to see the check fail
The architecture check FAILED. See ARCHITECTURE.md.
exit 1
```

With a folder missing it fails too, rather than passing: `CHECK BROKEN: folder src is missing`, exit 2.
