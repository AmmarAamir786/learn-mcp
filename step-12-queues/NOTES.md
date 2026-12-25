**Live MCP URL:** https://learn-mcp-step-12.ammar-stockroom.workers.dev/mcp

Route: FDE Hackathon
Hours: in class 0 · at home 0.5 · total 0.5   (my own hours testing, reviewing and writing up this step in Claude and ChatGPT, estimated from my project's timeline; Claude wrote the code)

# Step 12 notes

Bulk order imports now run in the background with **Cloudflare Queues**. The tool answers at once with an import ID. The Worker's queue consumer does the slow part, and `get_import_status` reports progress.

## Queues in plain words

- **Producer:** the code that puts a message on the queue. Here that's `bulk_import_orders`.
- **Consumer:** the code Cloudflare calls with batches of messages. Here that's this Worker's `queue()` handler.
- **Batching:** the consumer gets up to 5 messages at once, or whatever has arrived within 5 seconds.
- **At-least-once delivery:** a message is delivered at least once, and sometimes twice (for example, after a crash). So every write must be safe to repeat.
- **Retries:** if the consumer throws, the message comes back later, after 5, 10 or 15 seconds.
- **Dead-letter queue:** after 3 failed tries, the message moves to `learn-mcp-step-12-order-imports-dlq` instead of retrying forever.

## What's new

| Part | File |
| --- | --- |
| `imports` and `import_rows` tables, with forced RLS | `db/migrations/0011_imports.sql` |
| `bulk_import_orders`, `get_import_status`, the consumer and the dead-letter consumer | `src/imports.ts` |
| `createOrderIn()`: the order's insert inside a transaction the caller already opened | `src/sales.ts` |
| Queue bindings | `wrangler.jsonc` (`queues`) |

## How it stays correct

- **Message shape:** `{ envelope: { orgId, userId, requestId }, importId, rows: [{ row, cells }] }`. There are 50 rows per message.
- **Idempotent:** each row's order and its result row in `import_rows` (key: company, import, row number) are saved in **one transaction**. A repeated message finds the row done and skips it. A test delivers the same message twice and gets exactly 2 orders, not 4.
- **Authority at run time:** before each batch, the consumer re-checks in the database that the person who started the import is still a member of the company. If they were removed, the import becomes `refused` with a reason, and no more orders are created. A test removes the person mid-run.
- **The envelope must match:** the import must belong to that company and that person. If it doesn't, the message is dropped and never retried.
- **Which errors retry:**
  - A bad row (unknown customer or product, a bad date, a bad quantity) is **not** retried: it's recorded as failed with its reason, because it would fail the same way every time.
  - A temporary problem (the database unreachable) **is** retried: the consumer throws, and the message comes back later.
- **The dead-letter consumer** records any rows still without a result as failed ("could not be processed after several tries"). That way the import always finishes. (A dead-letter queue with no consumer keeps messages for 4 days, then deletes them.)
- **Every database write goes through the tenant router** (`forTenant`), so row-level security applies and dedicated companies stay in their own database.

## Sample CSV to try (rows 3 to 6 are wrong on purpose)

```
order_date,customer,product,quantity
2026-11-30,Zain Store,Cooking Oil 1L,5
2026-11-30,Zain Store,Basmati Rice 5kg,2
2026-11-30,Nobody Traders,Cooking Oil 1L,1
2026-11-30,Zain Store,Gold Bar,1
not-a-date,Zain Store,Cooking Oil 1L,1
2026-11-30,Zain Store,Cooking Oil 1L,0
```

Expected result: 2 rows imported, 4 failed. The failures are an unknown customer, an unknown product, a bad date and a quantity under 1.

## In the Cloudflare dashboard

Open **Storage & Databases → Queues**. Then open `learn-mcp-step-12-order-imports`, and its `-dlq`, to see messages, backlog and consumers.

## Looking ahead: file uploads

Today the CSV travels inside the tool call, so it passes through the model's context. That's why it's limited to 500 rows and 50,000 characters.

With MCP's **File Uploads extension** (an experimental draft), `bulk_import_orders` would change like this:
1. The tool returns a pre-signed upload URL for Cloudflare R2, under a key such as `org:<orgId>:imports:<importId>.csv`.
2. The client sends the file there directly over HTTPS, so the bytes never pass through the model.
3. The queue messages would carry only the R2 key and row ranges, and the consumer would read the file from R2.
4. The size limit could then rise to many thousands of rows.

## Notes for the checker

- **The dedicated database is not separate on this live server:** Cloudflare's free plan allows 10 Hyperdrive configs per account, so `HYPERDRIVE_ENTERPRISE` points at the same config, and the same database, as `HYPERDRIVE`. An enterprise company here would not get its own database. No live company is on that tier, and row-level security still separates the companies. The tests use two separate databases, and the live servers of Steps 07 to 10 have two. Step 18's **staging** server has its own second database too.
- **Wrangler, not the Cloudflare CLI:** this step was built, tested and tagged while the bootcamp's stack used Wrangler (`wrangler.jsonc`). The Cloudflare CLI (`cf`, `cloudflare.config.ts`) became generally available on 2026-12-08, and the bootcamp switched its rules to it after these steps were built. This live step was left on Wrangler on purpose, so a working, graded server isn't changed; new steps follow the new rule.
- **Secrets:** every connection string and key lives only in git-ignored local files (`.env.*`, `.dev.vars`); none is in git. The `BETTER_AUTH_SECRET` value in `vitest.config.ts` is a made-up placeholder that only the tests use.
- **The live server and Python's default user agent:** Cloudflare blocks Python's default user agent on `workers.dev` addresses (error 1010, HTTP 403) before the Worker runs. Without it, a call without sign-in gets `401` with `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp"`, which is what Claude and ChatGPT use to sign in.

## Reflection

- **What I learned:** I learned how to move slow work off the tool call. bulk_import_orders checks the request, puts the rows on a queue in batches of 50 and answers straight away, and a consumer imports them in the background while get_import_status shows progress. Queues deliver at least once, so each row's order and its result are saved in one transaction, and a repeated message is skipped. Every message carries the company, user and request ID, and the consumer re-checks that the user is still a member before writing.
- **What was hard, and how I got past it:** It was hard to decide which errors should be retried and which not. I got past it by thinking whether the same row would fail again: a bad row, such as an unknown customer, is recorded as failed with its reason and not retried, while a temporary problem like the database being unreachable is retried. A message that still fails after three tries goes to a dead-letter queue, where its rows are marked failed so the import always finishes.
- **What I will learn next on my own:** I will learn how to run one long job in ordered steps with Cloudflare Workflows, including waiting and retrying each step on its own.
