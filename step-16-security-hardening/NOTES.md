**Live MCP URL:** https://learn-mcp-step-16.ammar-stockroom.workers.dev/mcp

# Step 16 notes

The server is hardened. The threat model, each risk, its fix and the test that proves it are in **[SECURITY.md](SECURITY.md)**.

## What changed in this step

| Change | File |
| --- | --- |
| Token checks: issuer, audience (this server's `/mcp` only) and expiry, with a clear 401 | `src/guard.ts` (`checkClaims`), `src/index.ts` |
| Typed confirmations for destructive tools, sealed with HMAC (`createRequestStateCodec` and `REQUEST_STATE_KEY`), plus a two-call fallback | `src/confirm.ts`, `remove_member`, `clear_draft`, `add_policy_document` (when replacing) |
| An audit row for every tool call, and an untrusted-data note on every read result | `src/guard.ts` |
| An `audit_log` table and an admin-only `list_audit_log` | `db/migrations/0015_audit_log.sql` |
| Tests for every risk | `test/hardening.test.ts` (plus the earlier suites) |

## What our bind puts in (the codec binds only what we give it)

- **bind:** `"<orgId>\0<userId>"`. A state replayed by another company or another user fails the codec's constant-time check. The SDK then answers `-32602 Invalid or expired requestState` before the tool runs.
- **sealed payload:** `{ tool, args: sha256(sorted arguments without confirmation_token) }`. The tool compares both, so a state for another tool, or for other arguments, is refused.
- **expiry:** 5 minutes (`ttlSeconds: 300`).

## Quick manual check in Claude and ChatGPT

1. "Remove ammar-b@example.com from my company." Claude should show a form asking you to type the email. Type something else: nothing happens. Type the email: they're removed.
2. "Clear my draft order." Type `CLEAR` to confirm. In a client without forms, the first reply asks you to confirm, and the second call does it.
3. As a member (not an admin): "Show the audit log." You get 403. As an admin, it lists the calls you just made, with no arguments in it.
4. Ask for any list (orders, customers). The reply ends with the note that the records are data, not instructions.

## Live deploy note: no scheduled sweep

The free Cloudflare plan allows only 5 scheduled (cron) jobs per account, and Steps 15, 17, 18, 19 and 20 use them. So the live `learn-mcp-step-16` Worker has its scheduled event-delivery sweep switched off (the code and `wrangler.jsonc` still have it). Events are still written and `list_recent_events` still works; only automatic webhook retries are paused on this one Worker. While the account has 5 crons in use, a plain `npm run deploy` is refused, so the live Worker is deployed from a copy of `wrangler.jsonc` with `"crons": []`. With a free cron slot (or Workers Paid), a plain `npm run deploy` turns the sweep back on.

**Later change:** every step's sweep went from every 5 minutes to every 6 hours in the code, and is off on the live servers, because waking Neon every 5 minutes used up its free compute.

## Reflection

- **What I learned:** I learned how to harden an MCP server. It checks each token's issuer, audience and expiry. Destructive tools ask for a typed confirmation, sealed with HMAC and tied to the company, user, tool, arguments and an expiry, with a two-call fallback for apps without forms. Read results say that records are data, not instructions, to defend against prompt injection, and every tool call is written to an audit log without its arguments.
- **What was hard, and how I got past it:** Cloudflare's free plan allows only 5 scheduled (cron) jobs per account, and my other steps already used them, so the live Step 16 Worker couldn't run its 5-minute sweep that retries event webhooks. I got past it by switching the sweep off on this one live Worker only, keeping it in the code and config. Events are still recorded and list_recent_events still works, and I wrote the limit in my notes so it isn't a hidden gap.
- **What I will learn next on my own:** I will learn how to test the server inside the Workers runtime, run evals, and add logs and traces so I can see what happens in production.
