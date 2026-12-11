# Observability: where to look when something breaks

## What the server records

| Signal | Where it comes from | What it contains |
| --- | --- | --- |
| **Tool-call log line** | `src/guard.ts` → `logEvent("tool_call", …)` | `tool`, `org`, `user` (opaque IDs), `requestId`, `tier`, `durationMs`, `outcome` (ok, error, needs_input, task, failed), `errorType` |
| **Spans** | `src/observe.ts` → `span(...)` | `db.transaction:<binding>`, `queue.send:<queue>`, `workflow.create:sales-report`, each with `requestId`, `durationMs`, `ok`, `errorType` |
| **Error lines** | `console.error` in the consumers and tools | A short code (`import_retry`, `events_retry`, `audit_failed`…), with no row data |
| **Automatic traces** | `wrangler.jsonc` → `observability.traces` | Each request with its subrequests: Hyperdrive, KV, D1, queues, Durable Objects, Workers AI |
| **Audit log** | Neon `audit_log` | Who called which tool, when, and the outcome. Admins read it with `list_audit_log` |

Logs never contain secrets, tokens, tool arguments, results, names or emails. Tests check this (`test/observability.test.ts`, `test/hardening.test.ts`).

## Where to look

1. **A user says "it failed"**
   - Cloudflare dashboard → **Workers & Pages → learn-mcp-step-17 → Logs**.
   - Filter `event = tool_call` and `outcome = failed` (or `error`). Note the `requestId`.
   - Then filter by that `requestId` to see its spans: which one failed (`ok: false`), how long it took, and its `errorType`. For example, `error:57P01` means the database connection dropped.
2. **It's slow:** in the same logs, sort `tool_call` lines by `durationMs`. Then look at the spans of a slow `requestId`: is the time in `db.transaction` (the database), `queue.send`, or `workflow.create`?
3. **A request in context:** open **Traces** for the Worker. It shows one trace per request, with every subrequest timed.
4. **Imports or events don't finish:**
   - **Storage & Databases → Queues** → `learn-mcp-step-17-order-imports` or `-events`: the backlog, retries, and the dead-letter queue.
   - The Worker's logs, filtered `error = import_retry` or `events_retry`.
5. **A report is stuck:** **Workflows → learn-mcp-step-17-sales-report**. Each run shows its steps, retries, and the step it's waiting on.
6. **The database:**
   - **Hyperdrive → learn-mcp-step-17 → Metrics** shows queries, connections and latency.
   - The Neon console → **Monitoring** shows CPU, connections and slow queries.
7. **"Who did that?"** As an admin, ask "Show the audit log" (`list_audit_log`).

## Not covered yet

Custom spans are structured log lines, not OpenTelemetry spans. Workers' automatic tracing records bindings and fetches, but not our own code's steps. When the book's later lessons add an OpenTelemetry exporter, `span()` is the one place to change.
