**Live MCP URL:** https://learn-mcp-step-15.ammar-stockroom.workers.dev/mcp

**Defence video (milestone):** _(add your link here)_

Route: FDE Hackathon
Hours: in class 0 · at home 1 · total 1   (my own hours testing, reviewing and writing up this step in Claude and ChatGPT, estimated from my project's timeline; Claude wrote the code)

# Step 15 notes

The server now tells clients when something happens, using the **Events extension** (`io.modelcontextprotocol/events`, Beta).

## Client support (checked 2026-12-08)

| Client | Events |
| --- | --- |
| Claude (claude.ai, Desktop, Code) | Not listed yet |
| ChatGPT | Webhook only |

The status comes from the [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix). Every client can use the **`list_recent_events`** tool as a fallback.

## How clients get events

| Mode | How | Offered here? |
| --- | --- | --- |
| **Poll** | The client calls `events/poll` with a cursor and gets anything newer. The cursor is the outbox's sequence number | Yes. It needs no state on the server |
| **Push** | The client opens `events/stream`, a long-lived stream that the server writes events into | **No.** This server is stateless (a new MCP server for every request), so it can't hold a stream open per subscriber. It would need a Durable Object to hold each stream |
| **Webhook** | The client registers an https URL with `events/subscribe`, and the server POSTs signed events to it | Yes |

## The two events

| Event | When | Payload (small, no personal data) |
| --- | --- | --- |
| `order.created` | An order is saved (`create_order`, `submit_draft`, CSV import) | `{ order_id, customer, total }` |
| `sales.threshold_reached` | This month's sales cross the company's `sales_threshold` setting | `{ month, total, threshold }`, once per company and month |

## The transactional outbox

```
create_order ─ one transaction ─► orders + order_items + event_outbox row
                                    │ after the commit
                                    ▼
                    queue learn-mcp-step-15-events ─► consumer ─► signed webhook POSTs
                    (+ a cron every 6 hours re-announces every company)
```

- A **rolled-back order never sends an event**: its outbox row rolls back with it.
- A **failed send after the commit never loses an event**: the row stays unpublished until a queue message, or the 6-hourly cron, publishes it.
- A **slow webhook never slows `create_order`**: the queue does the sending.
- **Duplicates:** every event has a stable `eventId`. The company's Durable Object records each (subscription, event) pair it delivered, so a re-announced or redelivered message never sends the same event twice (a test re-announces and checks). The `webhook-id` header is also the same on every retry, so receivers can drop copies too.

## Where subscriptions live: one Durable Object per company

The step asked me to choose between two places:
- **Per user, in their `UserState`:** simple. But a company-wide event like `sales.threshold_reached` would then have to find every subscribed user's object.
- **One object per company, `CompanyEvents`** (named `org:<orgId>:events`): one place to fan out from. It holds every member's subscriptions.

**I chose one per company**, because both events are company-wide, and delivery needs one list per company. Delivering only to subscribers in the same company is then automatic. Each subscription still records who made it. Before every delivery, the server re-checks that this person is still a member, and ends the subscription if not.

## Webhook safety

- **The URL is checked when subscribing:** https only, no user or password in it, and not localhost, `.local`, `.internal`, a single-word host, or a private or link-local IP (169.254.169.254 included).
- **It's checked again before every delivery:** the host is looked up with DNS over HTTPS, and the delivery is refused if it now points at a private address. Redirects are never followed (`redirect: "manual"`).
- **The endpoint must prove it wants our events:** a signed verification challenge that it must echo back.
- **Signatures** follow the Standard Webhooks format: `webhook-id`, `webhook-timestamp`, and `webhook-signature` (`v1,` + HMAC-SHA256 with the client's `whsec_` secret).
- **Subscriptions expire** after at most a day, unless refreshed. `events/unsubscribe` removes one early.

## From an event to a task or a widget (example flow)

1. A manager's AI app is subscribed to `sales.threshold_reached` by webhook.
2. The event `{ month: "2026-12", total: 1520000, threshold: 1500000 }` arrives.
3. The app's model treats it as information, not instructions, and offers: "December just passed your Rs 1.5M target. Shall I build the month's report?"
4. On yes, it calls `generate_sales_report` (a task with the TaskStatus widget), or `get_sales_summary` (the sales chart).

## Triggering each event and checking it arrived

- **`order.created`:** "Create an order for Zain Store: 1 Cooking Oil 1L." Then call `list_recent_events`, or poll.
- **`sales.threshold_reached`:** as an admin, set the threshold just above this month's sales ("set our sales threshold to …"). Then create one more order. `list_recent_events` shows it once.
- **Webhooks:** subscribe a test endpoint (for example a webhook.site URL that echoes the challenge) with the MCP Inspector's request panel, then create an order.

## Scheduled event check: every 6 hours in the code, off on the live server

The cron that re-announces events is only a backup for a lost queue message. It first ran every 5 minutes, which kept Neon awake all day (Neon sleeps after about 5 idle minutes) and used up the project's free compute, so the databases went offline. It is now every 6 hours in `wrangler.jsonc`, and switched off on the live server to save the free quota. New events are still sent straight away by the queue. A fresh `npm run deploy` turns the 6-hourly check back on.

## Notes for the checker

- **The dedicated database is not separate on this live server:** Cloudflare's free plan allows 10 Hyperdrive configs per account, so `HYPERDRIVE_ENTERPRISE` points at the same config, and the same database, as `HYPERDRIVE`. An enterprise company here would not get its own database. No live company is on that tier, and row-level security still separates the companies. The tests use two separate databases, and the live servers of Steps 07 to 10 have two. Step 18's **staging** server has its own second database too.
- **Wrangler, not the Cloudflare CLI:** this step was built, tested and tagged while the bootcamp's stack used Wrangler (`wrangler.jsonc`). The Cloudflare CLI (`cf`, `cloudflare.config.ts`) became generally available on 2026-12-08, and the bootcamp switched its rules to it after these steps were built. This live step was left on Wrangler on purpose, so a working, graded server isn't changed; new steps follow the new rule.
- **Secrets:** every connection string and key lives only in git-ignored local files (`.env.*`, `.dev.vars`); none is in git. The `BETTER_AUTH_SECRET` value in `vitest.config.ts` is a made-up placeholder that only the tests use.
- **The live server and Python's default user agent:** Cloudflare blocks Python's default user agent on `workers.dev` addresses (error 1010, HTTP 403) before the Worker runs. Without it, a call without sign-in gets `401` with `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp"`, which is what Claude and ChatGPT use to sign in.
- **The database driver:** only `src/db.ts` imports `pg`; other files take its `Client` type from `./db`.

## Reflection

- **What I learned:** I learned how a server tells apps that something happened, with the Events extension. An order and its event are saved in the same transaction (a transactional outbox), and a queue sends it afterwards, so a failed send never loses an event and a rolled-back order never sends one. Apps can poll for events or receive signed webhooks, one Durable Object per company holds the subscriptions, and the server re-checks that the subscriber is still a member before each delivery.
- **What was hard, and how I got past it:** Claude doesn't support the Events extension yet, so I couldn't just wait for an event to appear in the chat. I got past it by using the list_recent_events tool, a normal tool that any app can call, to check that the order and sales-target events were really being recorded.
- **What I will learn next on my own:** I will learn how to harden the server: write a threat model, limit what each tool can do, confirm risky actions with the user, and defend against prompt injection.
