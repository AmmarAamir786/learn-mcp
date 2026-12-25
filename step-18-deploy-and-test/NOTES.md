**Live MCP URL (production):** https://learn-mcp-step-18.ammar-stockroom.workers.dev/mcp
**Staging:** https://learn-mcp-step-18-staging.ammar-stockroom2.workers.dev/mcp

> **Where each environment lives (free-plan limits):** production is on Cloudflare account 2 with Neon branch `step-18`. Staging is on Cloudflare account 3 with Neon branch `step-18-staging`. Both branches are in Neon project `learn-mcp-3` (production moved there when `learn-mcp-2` ran out of free compute). Each has its own database, password, Hyperdrive config, sign-in database, KV and queues, so no tenant data or settings are shared; they share only the project's monthly compute allowance. To run the `--env staging` commands in RELEASE.md, first load account 3's token in that terminal (`cloudflare-account-3.env`, git-ignored); for production, account 2's.

**Defence video (milestone):** _(add your link here)_

Route: FDE Hackathon
Hours: in class 0 · at home 3 · total 3   (my own hours testing, reviewing and writing up this step in Claude and ChatGPT, estimated from my project's timeline; Claude wrote the code)

# Step 18 notes

The sales server now has separate **staging** and **production** environments, a CI/CD pipeline that tests before it deploys, a cross-client test plan and a release checklist.

## The environments

| | This computer (`npm run dev`, tests) | Staging | Production |
| --- | --- | --- | --- |
| Worker | — | `learn-mcp-step-18-staging` | `learn-mcp-step-18` |
| Sign-in (D1) | local | `learn-mcp-step-18-staging-auth` | `learn-mcp-step-18-auth` |
| Neon branch | `test` (`step18_dev`) | `step-18-staging` | `step-18` |
| Hyperdrive, KV, queues, Workflow | local | their own, named `…-staging-…` | their own |
| Secrets | `.dev.vars` | `wrangler secret put … --env staging` | `… --env production` |

- `npm run setup:staging` and `npm run setup:production` (`scripts/setup-environment.ts`) create every resource and fill in the IDs in `wrangler.jsonc`. Running them again is safe.
- No secret is in `wrangler.jsonc` or anywhere in git.
- **Custom domain:** you don't have one yet. `RELEASE.md` says how to add it, with two lines in `wrangler.jsonc`.

## CI/CD (`.github/workflows/step-18-cicd.yml`)

```
push ──► test (typecheck, architecture check, all tests, retrieval eval)
main ──► deploy staging ──► eval against staging (must pick the right tool ≥ 90%) ──► [you approve] ──► deploy production
```

The eval step needs a fresh `STAGING_MCP_TOKEN` secret (a test user's token lasts about an hour), so without one it is skipped with a notice, and the run carries on.

The approval is GitHub's "production" environment, with you as the required reviewer. The secrets it needs are listed at the top of the workflow file.

## Files

- `TEST-PLAN.md`: every tool and widget in claude.ai, Claude Desktop and ChatGPT.
- `RELEASE.md`: versions, changelog, gradual rollout, what to watch, rollback, and a practice rollback.
- `CHANGELOG.md`

## Left for Ammar

1. ~~Free up Cloudflare and Neon, then set up staging and production.~~ Done: staging on Cloudflare account 3, production on account 2, both on Neon project `learn-mcp-3`.
2. ~~Add the GitHub secrets and the "production" environment.~~ Done.
3. ~~Run `TEST-PLAN.md` in the clients.~~ Done on staging and production in claude.ai and ChatGPT (results at the end of `TEST-PLAN.md`).
4. ~~Do the practice rollback.~~ Done (below).
5. Record the defence video.

## Release practice (22 December 2026)

- **CI/CD:** pushing commit `5120efe` ran the pipeline: tests passed, staging deployed by itself, and production waited until I approved it in GitHub (the "production" environment with me as the required reviewer). Then production deployed. Screenshot: `cicd-run.png`.
- **Rollback on staging:** `npx wrangler rollback --env staging` moved staging back to the previous version (`eec1d540`); `get_company_settings` still answered. Then `npx wrangler rollback d1d0bd56-… --env staging` moved it forward to the CI release again, and it answered again. A rollback changes only the code: the databases, secrets and sign-ins stay as they are, which is why migrations must work with the old code too (RELEASE.md).
- **Scheduled check:** a deploy turns the 6-hourly event check back on from `wrangler.jsonc`; I switch it off again on the live servers to save Neon's free compute.

## Notes for the checker

- **The dedicated database is not separate on production:** Cloudflare's free plan allows 10 Hyperdrive configs per account, so `HYPERDRIVE_ENTERPRISE` points at the same config, and the same database, as `HYPERDRIVE`. An enterprise company here would not get its own database. No live company is on that tier, and row-level security still separates the companies. The tests use two separate databases, and the live servers of Steps 07 to 10 have two. **Staging does have a real second database** (`stockroom_enterprise`, through its own Hyperdrive config, on Cloudflare account 3).
- **Wrangler, not the Cloudflare CLI:** this step was built, tested and tagged while the bootcamp's stack used Wrangler (`wrangler.jsonc`). The Cloudflare CLI (`cf`, `cloudflare.config.ts`) became generally available on 2026-12-08, and the bootcamp switched its rules to it after these steps were built. This live step was left on Wrangler on purpose, so a working, graded server isn't changed; new steps follow the new rule.
- **Secrets:** every connection string and key lives only in git-ignored local files (`.env.*`, `.dev.vars`); none is in git. The `BETTER_AUTH_SECRET` value in `vitest.config.ts` is a made-up placeholder that only the tests use.
- **The live server and Python's default user agent:** Cloudflare blocks Python's default user agent on `workers.dev` addresses (error 1010, HTTP 403) before the Worker runs. Without it, a call without sign-in gets `401` with `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp"`, which is what Claude and ChatGPT use to sign in.
- **The database driver:** only `src/db.ts` imports `pg`; other files take its `Client` type from `./db`.
- **`user_id` in `src/guard.ts`:** it is a column of the audit log's output (who made each call), never a tool's input. The company and user always come from the verified token.

## Reflection

- **What I learned:** All of this CI/CD was new to me. I learned that a push can run my tests, deploy to staging automatically, run an eval against staging (when a fresh test token is set) and then wait for my approval before deploying to production. Staging and production have their own databases, secrets and queues, so testing can't touch real data. I also learned from a practice rollback that only the code goes back: the databases, secrets and sign-ins stay as they are, so a migration has to work with the old code too.
- **What was hard, and how I got past it:** The hardest part was that I had never set up a pipeline before, with GitHub secrets, a production environment and a required reviewer. Free-plan limits made it harder, because a second set of databases and resources didn't fit where I had been working. I got past it by putting staging and production on separate Cloudflare accounts, moving the Neon branches to a new project when the old one ran out of free compute, and going through the setup one piece at a time until a push ran the whole pipeline.
- **What I will learn next on my own:** I will learn how to release gradually to a small share of users first, how to add a custom domain, and how to set up alerts so I hear about a failing release without having to look for it.
