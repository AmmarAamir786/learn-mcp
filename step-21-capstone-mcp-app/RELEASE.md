# Release checklist (Step 21)

## Versions

- **Version** = the `version` in `package.json` and the MCP server's `version` in `src/index.ts`. Bump them together (`1.2.0`: a minor for new tools, a patch for fixes).
- **Changelog:** add a section to `CHANGELOG.md` (what changed, for users, in one line each).
- **Commit and tag** in GitHub Desktop: `step-21-v1.2.0`.

## Before releasing

1. ☐ `npm test` passes, `bash scripts/check-architecture.sh` passes, and CI is green.
2. ☐ New Neon migrations ran on staging: `npm run db:migrate:staging`.
3. ☐ Staging is deployed (CI does it on main, or `npm run deploy:staging`).
4. ☐ The eval against staging passes (CI). It needs a fresh access token in the GitHub secret `STAGING_MCP_TOKEN`, because a token lasts about an hour:
   - Run `npx @modelcontextprotocol/inspector`, connect to the staging `/mcp` address, and sign in as a **test** user of a **test** company.
   - Copy the access token from the Authentication panel into the secret, then start the release. Without it, the release stops at the eval.
   - The manual pass in Claude and ChatGPT is up to date in `evals/results.md`.
5. ☐ New migrations run on production **before** the new code: `npm run db:migrate:production`. Migrations are written to work with the old code as well (add columns; don't drop or rename them in the same release).

## Releasing gradually

1. Upload the new version without sending traffic to it: `npx wrangler versions upload --env production`
2. Send 10% of traffic to it: `npx wrangler versions deploy <new-version-id>@10% <old-version-id>@90% --env production`
3. Watch for 15 minutes (below). If all is well: `npx wrangler versions deploy <new-version-id>@100% --env production`

(CI's production job deploys 100% at once after your approval. Use the steps above instead for risky releases.)

## What to watch after each release

- **Workers Logs:** `event = tool_call` with `outcome = failed` should stay near zero. Compare `durationMs` with yesterday's.
- **Traces:** open a few requests, and check that none spend unusual time in Hyperdrive.
- **Workflows:** no runs of `learn-mcp-step-21-po-approval` in `errored`. (This app has no queues.)
- **Metrics:** the Worker's error rate and CPU time, and Hyperdrive latency.

## Rolling back

- **Code:** `npm run rollback:production` (`wrangler rollback`) puts the previous version back in seconds. It doesn't touch data.
- **Data:** a migration is never rolled back by hand. If one was wrong, write a new migration that fixes it. For a real disaster, Neon can restore the branch to a point in time (Neon console → Branches → Restore).
- After a rollback, write what happened and why in `CHANGELOG.md`.

## Practice rollback (once both environments are deployed)

1. Deploy a trivial change to staging (a version bump).
2. `npx wrangler deployments list --env staging` shows two versions.
3. `npx wrangler rollback --env staging`, and confirm.
4. `npx wrangler deployments list --env staging` shows the previous version active again. Then call `get_company_settings` in Claude to see it still works.
5. Record the output in NOTES.md.

## Custom domain (when you own one)

Add the domain to Cloudflare. Then, in `wrangler.jsonc` under `env.production`, add:
- `"routes": [{ "pattern": "mcp.yourdomain.com", "custom_domain": true }]`
- `BETTER_AUTH_URL: "https://mcp.yourdomain.com"`

Then deploy and reconnect the clients to the new URL.
