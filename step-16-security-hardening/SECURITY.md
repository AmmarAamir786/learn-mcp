# Security: threat model and hardening (Step 16)

## What we protect (assets)

1. **Each company's business data:** orders, customers, prices, policies, reports, events and the audit log, in Neon.
2. **Who belongs to which company, and their role:** D1 `member`, `invitation`.
3. **Sign-in:** OAuth tokens, sessions, and the `BETTER_AUTH_SECRET` that signs them.
4. **The server's secrets:**
   - the `stockroom_app` database password (in the Hyperdrive configs);
   - `REQUEST_STATE_KEY` (seals confirmations);
   - webhook secrets (`whsec_...`, held in the `CompanyEvents` Durable Object).
5. **Availability:** the Worker, the queues, the Workflows, and Workers AI spend.

## Who might attack (attackers)

| Attacker | What they can do |
| --- | --- |
| A user of **another company** | Has a valid token for their own company and can call every tool |
| A **member** of the same company | A valid token, but without admin rights |
| A **removed or demoted** user | Holds a token that hasn't expired yet |
| An **outsider who writes text the model reads** | A customer name, a CSV row, a policy text, a display name or an event payload |
| A **malicious or compromised client app** | Sends any JSON it likes: extra arguments, forged `requestState`, huge inputs |
| An **attacker on the network** | Webhook URLs pointing at internal addresses, replayed requests |

## Ways in (entry points)

- `/mcp`: tools, resources (widgets, skills), skills, `tasks/*` and `events/*`.
- The sign-in pages (`/sign-in`, `/consent`, `/choose-company`, `/accept-invitation`) and `/api/auth/*`.
- Background work: the queue consumers (imports and events), the Workflow steps, and the cron.
- Outbound: webhook deliveries, Workers AI, and DNS-over-HTTPS lookups.

## The top risks, ranked, with each fix and the test that proves it

| # | Risk | Fix | Proved by |
| --- | --- | --- | --- |
| 1 | **Cross-company data access** | The company comes only from the verified token. Forced row-level security on every business table, `forTenant` for every query, `org_id = $1` in every query, and per-company KV keys and Durable Object names | `test/data-matrix.test.ts`, `test/query-check.test.ts`, `test/tenancy/cross-tenant.test.ts` |
| 2 | **Token misuse:** another service's token, a forged or expired token | Better Auth verifies the signature (JWKS). Then `checkClaims` (`src/guard.ts`) requires the issuer to be this server, the audience to be this server's `/mcp` only, and an unexpired `exp`. The token is never passed on to any other service | `hardening.test.ts`: "tokens: issuer, audience and expiry"; `auth.test.ts`: a changed token is refused |
| 3 | **A removed or demoted user keeps acting** | Membership and role are read from the database on **every** request. Background work re-checks right before each consequential step (import consumer, report publish, task answer, event delivery) | `cross-tenant.test.ts` (removed, demoted), `imports.test.ts` (removed mid-run), `reports.test.ts` (approver no longer admin) |
| 4 | **Destructive actions without real consent** | `remove_member`, `clear_draft` and replacing a policy (`add_policy_document`) ask through a form-mode elicitation, and the user must **type** a word. The `requestState` is sealed with HMAC (`createRequestStateCodec`, `REQUEST_STATE_KEY`). It's bound to company + user, carries tool + arguments hash, and expires in 5 minutes. Clients without elicitation get a two-call fallback with the same sealed token. No form ever asks for passwords, tokens or payment details | `hardening.test.ts`: right answer only; changed, other arguments, expired, missing and another company all refused; fallback token from another user refused |
| 5 | **Prompt injection through stored text** (customer and product names, CSV rows, policies, events, playbooks) | No tool ever acts on text it reads. Every read-only tool's result ends with a note saying the records are data, not instructions. Playbook text goes into its skill as quoted lines under a "not instructions" heading. Widgets render with React, which escapes text. Tool descriptions say to treat events as information | `hardening.test.ts`: an injected customer name is returned as data and causes no write; `skills.test.ts`: injected playbook text stays quoted |
| 6 | **Oversized or malformed input** | A Zod schema on every tool: lengths, ranges, enums, dates. CSV at most 500 rows and 50,000 characters. Policy text at most 8,000 characters and 40 rules. Cursors and task IDs are validated | `hardening.test.ts`: oversized and malformed inputs refused; `orders.test.ts`, `imports.test.ts` |
| 7 | **SSRF through webhooks** | https only, and no private, local or link-local host. A DNS-over-HTTPS check before **every** delivery. Redirects are never followed. The endpoint must echo a signed challenge. Deliveries are signed (Standard Webhooks) | `events.test.ts`: URL rules, the signature, the verification echo |
| 8 | **Secrets leaking** into code, logs, errors or results | Secrets live only in Wrangler secrets, Hyperdrive configs and git-ignored env files. Errors and logs carry only a tool name, a code and a request ID. The audit log never stores arguments or results | `hardening.test.ts`: "secrets never appear in tool results, errors or logs" |
| 9 | **Abuse and runaway cost** | 20 writes per user per minute (`UserState`). Password-guessing limits on sign-in. Batch and page limits everywhere | `draft.test.ts`: 25 simultaneous writes give exactly 20 |
| 10 | **No trail after an incident** | `audit_log` (forced RLS, append-only for the server's role): user, tool, time, outcome and request ID. Admins read it with `list_audit_log` | `hardening.test.ts`: audited without arguments, admins only, per company |

## Scopes: what `requireScopes` would check, and what we decided

MCP SDK v2's `requireScopes(...)` compares the scopes **inside the token** with the scopes a request needs, and answers `403 insufficient_scope` with a challenge for the missing ones. It checks the token only. It can't know whether the person is still a member of the company, or still an admin. That's the database role check we already do on every request, which is the real authority here.

**Decision:** tokens currently carry only `openid profile email offline_access`. Adding `stockroom:read` and `stockroom:write` means:
- teaching Better Auth's OAuth provider those scopes;
- advertising them in the protected-resource metadata;
- having Claude and ChatGPT re-consent;
- and then using `requireScopes` on the write tools.

**That isn't done yet** (see "Still open" below), because it changes the sign-in every client already uses, and it needs a live test in both clients. Until then, the database role decides what each call may do, and the token's audience check keeps tokens for other services out.

## Background work and service identity

| Work | Runs as | Re-checks right before acting |
| --- | --- | --- |
| Import consumer | The importing user (from the envelope) | Membership, before each batch |
| Report Workflow | The starter, and the approver | Starter membership at the start; approver still admin and starter still member right before publishing |
| Task answers (`tasks/update`) | The starter only | The Workflow checks membership again when the answer arrives |
| Event delivery | Each subscriber | Membership before every delivery; the subscription ends if it's gone |
| Cron (`announceAllCompanies`) | The server's own **service identity**, no user | Reads only company IDs and sends "publish" messages. It reads no business rows and writes nothing |

## Rotating each secret

| Secret | How to rotate | Effect |
| --- | --- | --- |
| `BETTER_AUTH_SECRET` | `npx wrangler secret put BETTER_AUTH_SECRET` with a new random value | Everyone signs in again |
| `REQUEST_STATE_KEY` | `npx wrangler secret put REQUEST_STATE_KEY` | Confirmations in flight (at most 5 minutes) fail and are asked again |
| `stockroom_app` password | Change `APP_DB_PASSWORD` in `.env.live`, run `npm run db:app-password:live`, then `npx wrangler hyperdrive update <id> --password=…` for each config | A few seconds of failed queries during the switch |
| Webhook secrets | Clients re-subscribe with a new `whsec_` secret (an upsert replaces it) | None |
| Neon owner password | Reset in the Neon console, then update `.env.live` and `.env.dev` | Only the migration scripts use it |

## Still open (honest list)

- Per-tool OAuth scopes (see above).
- Webhook deliveries can't be pinned to the checked IP address on Workers (`fetch` resolves the name itself). The DNS check narrows the gap, and Cloudflare's network blocks private addresses from Workers too.
- Event push delivery (`events/stream`) isn't offered (see Step 15).
