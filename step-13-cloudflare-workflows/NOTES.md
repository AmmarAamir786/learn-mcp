**Live MCP URL:** https://learn-mcp-step-13.ammar-stockroom.workers.dev/mcp

Route: FDE Hackathon
Hours: in class 0 · at home 0.5 · total 0.5   (my own hours testing, reviewing and writing up this step in Claude and ChatGPT, estimated from my project's timeline; Claude wrote the code)

# Step 13 notes

A yearly sales report now runs as a **Cloudflare Workflow**: one durable job, with named steps, retries, and a pause while it waits for an admin's approval.

## Workflows in plain words

- **Durable execution:** Cloudflare saves the result of every finished step. If the Worker restarts or a step fails, the run carries on from the last finished step. It doesn't start over.
- **Steps (`step.do`):** named pieces of work. Each one is retried on its own when it fails (here, 3 times with growing delays), so one bad moment doesn't sink the whole job.
- **`step.sleep`:** pauses the run for a set time without using any CPU.
- **`step.waitForEvent`:** pauses the run until an event arrives (here, the approval) or a timeout passes (here, 7 days). While it waits, the run costs nothing. It sleeps, and wakes when `approve_report` sends the event.

## The steps of `generate_sales_report` (`src/report-workflow.ts`)

| Step | What it saves | Why it's safe to repeat |
| --- | --- | --- |
| check the starter | Whether the starter is still a member | Only reads |
| mark reading | `status = reading` | An UPDATE keyed by (company, report): the same row both times |
| read orders page 1, 2, … | 500 order lines per page (keyset paging) | Only reads |
| compute totals | Totals by month, top products, top customers | A pure calculation of the pages it gets |
| save the report | `status = waiting_approval` and the report (JSON) | The same keyed UPDATE |
| wait for approval | The approval event | Waits only |
| re-check before publishing | Whether the approver is still an admin and the starter still a member | Only reads |
| publish | `status = published`, `approved_by`, `published_at` | The same keyed UPDATE |

## The tools (`src/reports.ts`)

- **`start_sales_report`** (any member): records the run in `reports` and creates the Workflow instance with the **tenant envelope** as params. It returns the report ID at once.
- **`get_report_status`**: the step it's on, any error, and the summary once computed. It only covers the caller's own company's runs.
- **`approve_report`** (admins only): sends the `approval` event to that run.

## Authority at run time

Right before publishing, the run re-checks in the database that the approver is still an admin, and that the starter is still a member. If either has lost the right, the run ends as `refused` with a clear reason (a test covers this). A run nobody approves within 7 days also ends as `refused`.

## Testing a failed step

`test/reports.test.ts` uses Cloudflare's Workflow test helpers. They make the first page's read fail twice, as if the database were briefly down, then let it work. The run still finishes. You can see the same thing live in the dashboard: each retry shows as another attempt of the step.

## In the Cloudflare dashboard

Open **Workers & Pages → Workflows → learn-mcp-step-13-sales-report**. It lists each run, its steps, their attempts, and the one waiting for approval.

## Notes for the checker

- **The dedicated database is not separate on this live server:** Cloudflare's free plan allows 10 Hyperdrive configs per account, so `HYPERDRIVE_ENTERPRISE` points at the same config, and the same database, as `HYPERDRIVE`. An enterprise company here would not get its own database. No live company is on that tier, and row-level security still separates the companies. The tests use two separate databases, and the live servers of Steps 07 to 10 have two. Step 18's **staging** server has its own second database too.
- **Wrangler, not the Cloudflare CLI:** this step was built, tested and tagged while the bootcamp's stack used Wrangler (`wrangler.jsonc`). The Cloudflare CLI (`cf`, `cloudflare.config.ts`) became generally available on 2026-12-08, and the bootcamp switched its rules to it after these steps were built. This live step was left on Wrangler on purpose, so a working, graded server isn't changed; new steps follow the new rule.
- **Secrets:** every connection string and key lives only in git-ignored local files (`.env.*`, `.dev.vars`); none is in git. The `BETTER_AUTH_SECRET` value in `vitest.config.ts` is a made-up placeholder that only the tests use.
- **The live server and Python's default user agent:** Cloudflare blocks Python's default user agent on `workers.dev` addresses (error 1010, HTTP 403) before the Worker runs. Without it, a call without sign-in gets `401` with `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp"`, which is what Claude and ChatGPT use to sign in.

## Reflection

- **What I learned:** I learned how to run one long job as a Cloudflare Workflow: ordered steps, each retried on its own with backoff, and a status the model can check. The run can pause with step.waitForEvent until an admin approves, and while it waits it sleeps and costs nothing. If nobody approves within 7 days, it ends as refused. Right before publishing, it re-checks in the database that the approver is still an admin and the starter is still a member, so someone who was demoted or removed in the meantime can't get a report published.
- **What was hard, and how I got past it:** It was hard to see why the run must check permissions again right before publishing when the request had already been checked. I got past it by thinking about the time gap: a run can wait for days, so the approval was only valid when it was given. The test that demotes the admin mid-run showed the report ending as refused, which made it clear. Everything else was very easy
- **What I will learn next on my own:** I will learn how MCP Tasks let a long-running job report its progress to the app, using this Workflow as the engine behind it.
