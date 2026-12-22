**Live MCP URL (production):** https://learn-mcp-step-18.ammar-stockroom.workers.dev/mcp
**Staging:** https://learn-mcp-step-18-staging.ammar-stockroom2.workers.dev/mcp

> **Where each environment lives (free-plan limits):** production is on Cloudflare account 2 with Neon branch `step-18`. Staging is on Cloudflare account 3 with Neon branch `step-18-staging`. Both branches are in Neon project `learn-mcp-3` (production moved there when `learn-mcp-2` ran out of free compute). Each has its own database, password, Hyperdrive config, sign-in database, KV and queues, so no tenant data or settings are shared; they share only the project's monthly compute allowance. To run the `--env staging` commands in RELEASE.md, first load account 3's token in that terminal (`cloudflare-account-3.env`, git-ignored); for production, account 2's.

**Defence video (milestone):** _(add your link here)_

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

The approval is GitHub's "production" environment, with you as the required reviewer. The secrets it needs are listed at the top of the workflow file.

## Files

- `TEST-PLAN.md`: every tool and widget in claude.ai, Claude Desktop and ChatGPT.
- `RELEASE.md`: versions, changelog, gradual rollout, what to watch, rollback, and a practice rollback.
- `CHANGELOG.md`

## Left for Ammar

1. Free up Cloudflare (D1 limit) and Neon (branch limit), then run `npm run setup:staging` and `npm run setup:production`. I can run these for you.
2. Add the GitHub secrets and the "production" environment.
3. Run `TEST-PLAN.md` in the three clients.
4. Do the practice rollback in `RELEASE.md`, and paste its output here.
5. Record the defence video.

## Reflection

- **What I learned:**
- **What was hard, and how I got past it:**
- **What I will learn next on my own:**
