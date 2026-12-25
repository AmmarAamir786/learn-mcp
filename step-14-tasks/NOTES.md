**Live MCP URL:** https://learn-mcp-step-14.ammar-stockroom.workers.dev/mcp

Route: FDE Hackathon
Hours: in class 0 · at home 1 · total 1   (my own hours testing, reviewing and writing up this step in Claude and ChatGPT, estimated from my project's timeline; Claude wrote the code)

# Step 14 notes

The Step 13 sales-report Workflow is now also a standard **MCP task** (the Tasks extension, `io.modelcontextprotocol/tasks`). A client that supports Tasks can start the report, watch it, answer its question, cancel it and read the result, all with standard MCP methods.

## Client support (checked 2026-12-08)

| Client | Tasks |
| --- | --- |
| Claude (claude.ai, Desktop, Code) | Generally available since 24 Nov 2026 for Pro, Max and Ultra. Still rolling out to Team and Enterprise |
| ChatGPT | Check the [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) |

A client without Tasks support still works: `generate_sales_report` then answers like Step 13 (a report ID). `start_sales_report` and `get_report_status` are still there.

## The task lifecycle

```
generate_sales_report ──► task created (working)
                           │  tasks/get every 3 s (pollIntervalMs)
                           ├─► input_required  (only for more than one year: "this covers N years and M orders - build it?")
                           │      └─ tasks/update with the answer ──► working, or cancelled if the answer is no
                           ├─► completed       (the saved report is the task's result)
                           ├─► failed
                           └─► cancelled       (tasks/cancel terminates the Workflow run)
```

- **Task ID = Workflow instance ID = `report_id`** of the row in Neon. That row is the durable task store, so `tasks/get` works from any Worker, any time.
- **When it's "completed":** once the report is computed and saved. Publishing it still needs an admin's `approve_report`, as in Step 13. That's a separate job, and the task's result says so.
- **Progress:** the Tasks extension has no progress number. Progress goes in `statusMessage` ("Reading the orders.") and in the `TaskStatus` widget.
- **Who may do what:**
  - Every task method looks the task up through `forTenant`, so a task ID from another company gets the same "invalid params" (-32602) error as a made-up ID.
  - Only the person who started the task may answer its question.
  - When the answer arrives, the Workflow checks again that this person is still a member. A task whose starter was removed while it waited is cancelled with a clear reason.
  - Nobody answering within a day also cancels it.
- **Two things I learned from the SDK:**
  - It moves `io.modelcontextprotocol/*` keys from `_meta` into `mcpReq.envelope`. That's where the server reads whether the client declared Tasks.
  - It moves `inputResponses` into `mcpReq.inputResponses`.

## What's new

| Part | File |
| --- | --- |
| `generate_sales_report`, plus `tasks/get`, `tasks/update` and `tasks/cancel` | `src/reports.ts` |
| A year range, the size question (`step.waitForEvent("size-answer")`) and its checks | `src/report-workflow.ts` |
| `to_year` and `pending_input` columns | `db/migrations/0013_report_tasks.sql` |
| `TaskStatus` widget: progress, then the report | `widgets/task-status.tsx` |
| Tests: task created, fallback, another company refused, question and answer, decline, cancel terminates the run | `test/tasks.test.ts` |

## Test plan in each client

1. "Generate our 2026 sales report." The TaskStatus widget shows progress, then the totals.
2. "Generate a sales report for 2025 to 2026." The client should ask you to confirm the size (an elicitation form). Answer yes and watch it finish. Try again and answer no: it's cancelled.
3. Start a 2025–2026 report and cancel it from the client while it waits. `get_report_status` then shows `cancelled`.
4. Signed in as someone from another company, ask for that report ID. It's not found.

## Notes for the checker

- **The dedicated database is not separate on this live server:** Cloudflare's free plan allows 10 Hyperdrive configs per account, so `HYPERDRIVE_ENTERPRISE` points at the same config, and the same database, as `HYPERDRIVE`. An enterprise company here would not get its own database. No live company is on that tier, and row-level security still separates the companies. The tests use two separate databases, and the live servers of Steps 07 to 10 have two. Step 18's **staging** server has its own second database too.
- **Wrangler, not the Cloudflare CLI:** this step was built, tested and tagged while the bootcamp's stack used Wrangler (`wrangler.jsonc`). The Cloudflare CLI (`cf`, `cloudflare.config.ts`) became generally available on 2026-12-08, and the bootcamp switched its rules to it after these steps were built. This live step was left on Wrangler on purpose, so a working, graded server isn't changed; new steps follow the new rule.
- **Secrets:** every connection string and key lives only in git-ignored local files (`.env.*`, `.dev.vars`); none is in git. The `BETTER_AUTH_SECRET` value in `vitest.config.ts` is a made-up placeholder that only the tests use.
- **The live server and Python's default user agent:** Cloudflare blocks Python's default user agent on `workers.dev` addresses (error 1010, HTTP 403) before the Worker runs. Without it, a call without sign-in gets `401` with `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp"`, which is what Claude and ChatGPT use to sign in.

## Reflection

- **What I learned:** I learned how an MCP task differs from a normal tool call. A tool call waits for the answer, but a task gives the app a task ID straight away, which it checks with tasks/get, answers with tasks/update, cancels with tasks/cancel and reads the result from when it is completed. The task's state lives in the report row in Neon, with the task ID, Workflow ID and report ID all the same, so any Worker can answer tasks/get, and the server keeps nothing in memory. Only the person who started the report can answer its question, and the Workflow checks again that they are still a member.
- **What was hard, and how I got past it:** Claude showed the question "this covers 2 years and 147 orders, build it?" but couldn't answer it, because it was waiting in the task and the app had no way to send the answer back. I got past it by adding a plain tool, confirm_sales_report, that sends the user's answer (build true or false), and by making get_report_status tell the model to ask the user and then use that tool. So the report works even in apps that can't answer a task's question themselves.
- **What I will learn next on my own:** I will learn how MCP Events let the server tell the app that something happened, such as a finished report, without the app having to keep asking.
