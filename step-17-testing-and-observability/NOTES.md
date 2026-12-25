**Live MCP URL:** https://learn-mcp-step-17.ammar-stockroom.workers.dev/mcp

Route: FDE Hackathon
Hours: in class 0 · at home 5 · total 5   (my own hours testing, reviewing and writing up this step in Claude and ChatGPT, estimated from my project's timeline; Claude wrote the code)

# Step 17 notes

The server is now tested at three levels, observable in production, and its architecture is written down and checked on every push.

## The test plan: what each level catches

| Level | Where | Catches what the others don't |
| --- | --- | --- |
| **Unit** | `test/tenant.test.ts`, `computeReport`, `checkClaims`, `checkWebhookUrl`, `csvCells` and others | Logic mistakes, fast, with no server |
| **Integration over MCP**, as two or more test users | Every other file in `test/` (OAuth sign-in, `tools/call`, `tasks/*`, `events/*`, `skills/*`) | Wiring, auth, row-level security, Durable Objects, queues, Workflows, isolation between users and companies |
| **Isolation** | `data-matrix`, `query-check`, `tenancy/cross-tenant`, `security` | A query or table that leaks across companies, even when the tool "works" |
| **Evals** | `evals/prompts.json`, `npm run evals` | Whether the **model** picks the right tool and arguments from our descriptions. No unit test can catch that |
| **Manual pass** | `evals/results.md` | Widgets, forms and confirmations in the real clients |
| **Architecture check** | `scripts/check-architecture.sh` | A change that crosses a boundary (see `ARCHITECTURE.md`) before anyone reads the code |

## Running the evals

**Status: done.** The automated run used Claude Haiku 5.5 through the Claude API and its MCP connector on 2026-12-11: right tool 30/30, and 10/10 read-only prompts ran live on the server. It cost about $0.06 (and $0.055 for a second run after one description change), with a spending guard in the script that stops a run above $0.30. Results: `evals/automated-results.md`; the manual pass in claude.ai and ChatGPT is in `evals/results.md`.


1. Sign in with `ant auth login` (a Claude Console account), or put `ANTHROPIC_API_KEY=...` in a git-ignored `.env.evals`.
2. Add `MCP_URL` and `MCP_TOKEN` (a test user's access token from the MCP Inspector) to `.env.evals`.
3. Run `npm run evals`. It writes `evals/automated-results.md`. The manual pass is filled in by hand in `evals/results.md`.
- The model is Claude Haiku 5.5, which is enough to check tool choice. Tool-choice calls run without thinking and with a 1,024-token output limit, and the script stops if a run would pass $0.30.
- A run is 40 short requests (30 tool-choice, 10 live) and costs about $0.06.

**Tools that might overlap (for you to decide after the eval):**
- `list_recent_events` and `list_orders` both answer "what's new?"
- `start_sales_report` and `generate_sales_report` are the same job; the first is only the fallback.
- `answer_business_question` (best_customers) and `get_sales_summary` (by customer) overlap.

## The architecture check

`ARCHITECTURE.md` has 10 rules, proposed from today's code **for you to confirm**. The check failed exactly as it should when I planted a driver import:

```
RULE 1 (only db.ts imports the database driver): src/sales.ts:1:import { Client as DirectClient } from "pg"; // planted on purpose, to see the check fail
The architecture check FAILED. See ARCHITECTURE.md.
```

## Observability

See `OBSERVABILITY.md`. Every tool call logs one JSON line (tool, user ID, duration, outcome, error type), with spans around database transactions, queue sends and Workflow starts. Workers Logs and traces are on.

## CI

`.github/workflows/step-17-ci.yml` (at the repo root) runs the following on every push that changes this step, against a pgvector container:
- the typecheck;
- the architecture check;
- every test;
- the retrieval eval.

## Scheduled event check: every 6 hours in the code, off on the live server

The cron that re-announces events is only a backup for a lost queue message. It first ran every 5 minutes, which kept Neon awake all day (Neon sleeps after about 5 idle minutes) and used up the project's free compute, so the databases went offline. It is now every 6 hours in `wrangler.jsonc`, and switched off on the live server to save the free quota. New events are still sent straight away by the queue. A fresh `npm run deploy` turns the 6-hourly check back on.

## Notes for the checker

- **The dedicated database is not separate on this live server:** Cloudflare's free plan allows 10 Hyperdrive configs per account, so `HYPERDRIVE_ENTERPRISE` points at the same config, and the same database, as `HYPERDRIVE`. An enterprise company here would not get its own database. No live company is on that tier, and row-level security still separates the companies. The tests use two separate databases, and the live servers of Steps 07 to 10 have two. Step 18's **staging** server has its own second database too.
- **Wrangler, not the Cloudflare CLI:** this step was built, tested and tagged while the bootcamp's stack used Wrangler (`wrangler.jsonc`). The Cloudflare CLI (`cf`, `cloudflare.config.ts`) became generally available on 2026-12-08, and the bootcamp switched its rules to it after these steps were built. This live step was left on Wrangler on purpose, so a working, graded server isn't changed; new steps follow the new rule.
- **Secrets:** every connection string and key lives only in git-ignored local files (`.env.*`, `.dev.vars`); none is in git. The `BETTER_AUTH_SECRET` value in `vitest.config.ts` is a made-up placeholder that only the tests use.
- **The live server and Python's default user agent:** Cloudflare blocks Python's default user agent on `workers.dev` addresses (error 1010, HTTP 403) before the Worker runs. Without it, a call without sign-in gets `401` with `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp"`, which is what Claude and ChatGPT use to sign in.
- **The database driver:** only `src/db.ts` imports `pg`; other files take its `Client` type from `./db`.
- **`user_id` in `src/guard.ts`:** it is a column of the audit log's output (who made each call), never a tool's input. The company and user always come from the verified token.

## Reflection

- **What I learned:** I learned that tests and evals catch different problems. Tests check that my code is correct, including that one company can't see another's data. Evals check that the model picks the right tool from my descriptions: my automated run chose the right tool 30 out of 30 times, and I changed one tool description along the way. I also learned that a log line should hold IDs, durations and outcomes but never a tool's arguments or results, and that an architecture check stops a shortcut before it becomes a bug.
- **What was hard, and how I got past it:** Getting a Claude API key and topping up credits was the hardest part, because I had never set up API billing and the eval needs it. I got past it by adding only a small amount, since the script uses a cheap model and stops a run above $0.30. A full run cost about $0.06. The second hard part was the manual pass: typing all 30 prompts into both Claude and ChatGPT and writing down each result took a long time. It was worth it, because only the real apps show whether widgets, forms and confirmations work.
- **What I will learn next on my own:** I will learn how to read Cloudflare's logs and traces to find a slow or failing call, and how to turn the tools that overlap (like list_recent_events and list_orders) into one clearer design.
