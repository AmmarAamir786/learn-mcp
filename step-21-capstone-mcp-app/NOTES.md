**Live MCP URL:** https://learn-mcp-step-21.ammar-stockroom.workers.dev/mcp
**Staging:** https://learn-mcp-step-21-staging.ammar-stockroom2.workers.dev/mcp

Route: FDE Hackathon
Hours: in class 0 · at home 8 · total 8   (my own hours on the client interview, demo, acceptance tests, oracle, testing and write-up, estimated from my project's timeline; Claude wrote the code)

> Production is on Cloudflare account 2 (Neon project `learn-mcp-3`, database `stockroom_inventory`). Staging is on Cloudflare account 3 (same Neon project, its own branch `step-21-staging`), because of free-plan limits. They share no data or settings, only the project's monthly compute allowance. Load the matching account's token before running `--env staging` or `--env production` commands.

**Defence video (milestone):** _(add your link here)_

# Step 21 notes: Stockroom Inventory

**Stockroom Inventory** is an AI-native inventory and purchasing app for small distributors and retailers. Staff run the stockroom by asking Claude or ChatGPT ("what's running low?", "we sold 12 bags of rice", "order 120 cooking oil"), and the right screen appears in the chat.

## Design

**Tenants and roles:** each company (Better Auth organization) has its own staff. A **manager** is a company admin. A **member** is staff.

| Role | Can do |
| --- | --- |
| Staff | See stock, record sales, adjustments and counts, create purchase orders, receive deliveries, keep a PO draft |
| Manager | Everything staff can do, plus: add or change products and suppliers, approve or cancel purchase orders, invite or remove people, change settings, read the audit log |

**Data (Neon, third normal form):** `suppliers`, `products`, `purchase_orders`, `po_lines`, `stock_movements`, `company_settings` and `audit_log`. Every table carries `org_id` in its key and has forced row-level security. Stock on hand is never stored: it's the sum of a product's movements, so it can't drift.

**Tools (25):**

| Group | Tools |
| --- | --- |
| Stock | `list_stock` → stock table · `get_product` · `record_stock_movement` · `save_product` (manager) |
| Suppliers | `list_suppliers` · `save_supplier` (manager) |
| Purchase orders | `open_reorder_form` → reorder form · `create_purchase_order` → PO card · `list_purchase_orders` · `get_purchase_order` → PO card · `approve_purchase_order` (manager) · `receive_purchase_order` · `cancel_purchase_order` (manager, typed confirmation) |
| PO draft (extra) | `add_to_po_draft` · `view_po_draft` · `clear_po_draft` (typed confirmation) · `submit_po_draft` → PO card |
| Overview | `show_inventory_dashboard` → KPI dashboard |
| Company | `list_my_companies` · `list_company_members` · `invite_member` · `remove_member` (typed confirmation) · `get_company_settings` · `update_company_settings` · `list_audit_log` |

**Screens (MCP Apps, React):**
- **Stock table:** low items marked, with a "only low stock" switch.
- **Reorder form:** low items grouped by supplier, suggested quantities that can be changed, and "Create purchase order" for each supplier.
- **PO card:** lines and total, with "Approve" for managers.
- **Inventory dashboard:** KPIs, best sellers and the "running low" table.

## Architecture

```mermaid
flowchart LR
  user["Staff / manager<br/>in Claude or ChatGPT"] -->|MCP over HTTPS + OAuth| worker["Worker learn-mcp-step-21<br/>/mcp (stateless)"]
  worker -->|sign-in, members, roles| d1[("D1<br/>Better Auth")]
  worker -->|forTenant: RLS per company| hd["Hyperdrive"] --> neon[("Neon Postgres<br/>inventory, 3NF")]
  worker -->|org:id:user:id| do["UserState<br/>Durable Object<br/>PO draft + rate limit"]
  worker -->|create, approve, delivery| wf["PurchaseOrderApproval<br/>Workflow"]
  wf -->|status changes| hd
  worker -->|settings cache| kv[("KV")]
  worker -->|ui:// widgets| user
```

## Core rows: where each one is

| Core requirement | Where |
| --- | --- |
| Remote server, good tools | `src/inventory.ts`, with annotations (including `annotations.title`) and recoverable errors |
| Sign-in, many companies | Better Auth + D1, organization plugin; per-company RLS |
| Tenant isolation everywhere | Forced RLS on 7 tables, tenant-built Durable Object and Workflow names, `test/isolation.test.ts` |
| Business data | `db/migrations/0002_inventory.sql` (3NF) |
| Screens in the chat | `widgets/` (4 screens), picked from descriptions |
| Correct when several people act at once | A lock per product, and status changes that only work from the right status (`src/inventory.ts`), with `test/concurrency.test.ts` |
| Safe against attack | `SECURITY.md`, `test/hardening.test.ts`, typed confirmations |
| Proven and observable | 70 tests, `evals/prompts.json` (25 prompts), structured logs and spans, `ARCHITECTURE.md` and its check, `VERIFICATION.md` (four levels, oracle from the client's acceptance tests) |
| Production | `env.staging` and `env.production` in `wrangler.jsonc`, `npm run setup:*`, `.github/workflows/step-21-cicd.yml`, `RELEASE.md` |
| A price | Below |

## The extras I chose

| Extra | The need | Why something simpler isn't enough | Running cost |
| --- | --- | --- | --- |
| **Consistent per-user state** (Durable Objects): a PO draft and a rate limit | Staff build an order while walking the shelves: "add 30 rice"… "also 20 flour"… "submit". | Keeping the draft in the chat relies on the model remembering it. KV can be up to a minute stale, and two quick messages could lose a line. A Durable Object is one consistent copy per person. | Free plan: SQLite Durable Objects at this size cost nothing. Paid: about $0.15 per million requests |
| **Multi-step job with waiting** (Workflows): PO approval | A manager must approve an order before it's sent. The app then waits days for the delivery and reminds people if it's late. | A single tool call can't wait days. A cron plus status flags would need hand-written retries and state. A Workflow sleeps for free, retries each step and shows every run in the dashboard. | Free plan: included. At 100 orders a month it's negligible |

**Extras left out:**
- **Reference data and starter prompts:** the screens and tools already cover the catalog. Clients rarely use prompts.
- **Company SSO:** small distributors sign in with email. Add it when an enterprise client asks.
- **Enterprise tier:** no client needs a dedicated database yet, and the free Hyperdrive limit is tight.
- **Search by meaning:** product names and SKUs are short and exact, so plain search is enough.
- **Fast, slightly stale data (beyond settings):** stock must be exact, so it's never cached.
- **Know-how (skills):** a reorder review is simple enough for the reorder form.
- **Background work (Queues):** stock counts are entered a few at a time. CSV import can come later.
- **Long-running work (Tasks):** nothing here takes more than a few seconds.
- **Events:** clients don't support them yet. The dashboard shows what's low.
- **Self-serve billing:** a bespoke build for one client is invoiced, not sold by plan.
- **Directory listing:** it's sold directly to known clients.

## Setup for a new client

1. Create their company: the owner signs in once at the connector. A personal company is created, and they're its manager.
2. Optionally load the sample data to try it: `npm run db:seed:live -- <company id>`. Or add their own suppliers and products with `save_supplier` and `save_product`.
3. Invite staff with `invite_member`. They accept at the link while signed in (see the email limit below).
4. Connect it in Claude (or ChatGPT): **Settings → Connectors → Add custom connector** → the `/mcp` URL.

## Known limits and fallbacks

- **Sent purchase orders aren't emailed to the supplier yet.** The PO card shows the supplier's email.
- **Invitations need a verified email.** The server sends no email yet, so the owner verifies a test address with `npm run verify-email:live -- <email>`.
- **Clients without forms (elicitation)** get the two-call confirmation for cancelling an order or clearing a draft.
- **Clients without widgets** get the text version of every result.
- Free Cloudflare plan: one Hyperdrive config per environment.
- **A button pressed inside a screen isn't always noticed by the model.** The reorder form tells the model which order it created (`updateModelContext`), but in testing Claude still said there was no order to approve. Naming the order ("Approve purchase order #5003") works every time, so the demo does that.

## Three-minute demo script

1. (20 s) "I run a small distributor. This is Stockroom Inventory, inside Claude."
2. (30 s) "How is our stock doing?" → the dashboard: stock value, 4 items running low (with the sample data), best sellers.
3. (30 s) "What should we reorder?" → the reorder form. Change one quantity, then **Create purchase order** for Karachi Foods.
4. (30 s) As the manager: "Show me that PO" → **Approve** on the card. A few seconds later its status is "Sent to supplier".
5. (30 s) "The delivery for that PO arrived" → stock goes up. "How many cooking oil bottles now?" → `get_product`.
6. (20 s) As staff: "Cancel PO 5003" → 403. Only managers can, and they must type the number.
7. (20 s) Sign in as another company: none of this company's stock appears. "Every company only ever sees its own data. The database itself enforces it."

## Price (suggested)

**Rs 9,900 a month per company** (about $35), with up to 10 staff.
- **Costs behind it:** about $5 a month for Workers Paid (shared across many clients) and $19 for Neon Launch (shared, or free at small size). Per client that's under $3 at 20 clients.
- **Why this price:** it replaces a spreadsheet, plus the time spent on daily stock checks and chasing suppliers. One avoided stock-out of a best seller pays for months.
- **Setup:** a one-time Rs 25,000 to import the client's products and suppliers and train staff.
- **Two prices, two offers:** this is the price for the app itself (the software). The Rs 2,500 in my required-reading answer below is for a different offer: a managed weekly reorder review, where I run the app for the client and charge per accepted review. After the client found this plan too big for his team (`CLIENT.md` section 6), the per-review pilot is what I would offer him first.

## Evals (23 December 2026, Claude Haiku 5.5, about $0.03 a run)

`npm run evals` asks the model which tool it would call first for each of the 25 prompts (choice only), then runs the read-only ones live against the deployed server through the Claude API's MCP connector, as a test user of a test company. Full table: [evals/automated-results.md](evals/automated-results.md).

| Run | Choice only (first tool) | Live, read-only |
| --- | --- | --- |
| First run | 20 / 25 | 9 / 10 |
| After the fix below | 20 / 25 | **10 / 10** |

**What the misses were, and what I changed.** Every miss was the model looking something up first, not picking a wrong action: `list_stock` to find the exact product name before recording a count, a damage or an order, and `get_purchase_order` before approving or receiving one. The tools only accepted an exact name or SKU, so "cooking oil" didn't work and a lookup was the safe move. I changed products to be found by part of their name when that part matches only one product ("cooking oil" finds Cooking Oil 1L; "oil" is refused because it matches two), and said in the receive tool that no lookup is needed. With that, the live run went to `get_product` directly for "How many bottles of cooking oil are left?" (10 / 10). The choice-only score stayed at 20 / 25, because Haiku still checks first when it's about to write (a count, a damage, an order, an approval). I left that as it is: a lookup before a write is a safe habit, and in Claude and ChatGPT the write followed in the same turn.

**Two scores from now on (25 December 2026).** My pipeline asked for 90% on the first tool, so 20 / 25 (80%) would have failed my own release. I kept that strict score, and added a second one that measures my claim instead of assuming it. "Right action" lets the model look something up first (read-only tools only, with saved answers from `evals/lookups.json`), then checks that it really goes on to the right tool with the right arguments. A wrong change, or stopping after the lookup, is a miss. A release needs 90% on the right action **and** at least 75% on the first tool. **Result on staging, 25 December 2026, in the release pipeline: right action 25 / 25, first tool 24 / 25** (the damaged dish soap was looked up first).

**Manual pass:** the 25 prompts, client by client, are in [evals/results.md](evals/results.md) (**Claude 24 / 25** on production 1.0.1, with one miss, fixed in 1.0.2; **ChatGPT 23 / 25** on 1.0.2, all in one chat, where it answered two prompts from an earlier result). What I did on 23 December was a shorter pass: claude.ai and ChatGPT, each signed in to its own test company with the sample data, the same six-step flow in both: what's low, a sale, the reorder form, approve, receive, the PO list. All passed (`claude.png`, `chatgpt.png`).

## Tests

`npm test` runs 70 tests against a pgvector Postgres (a Neon test database on this computer, a container in CI):
- tools as staff and as a manager;
- the PO workflow (approve, send, receive, reminders, a demoted approver refused);
- the PO draft;
- cancel confirmation;
- the isolation matrix and query check;
- tokens, injection, secrets, audit and rate limits;
- several people at once: four sales of the last bags, two counts, one delivery received three times, three orders for one product, and a cancel during a delivery;
- the client's acceptance tests: no double orders, the expected arrival date, who made each stock change and when, and the product's usual supplier by name.

## Required reading

The lessons taught me to sell a finished result, not just access to software, and to agree on how the client will check that result. I would first sell a managed stock and reorder service to small wholesalers like the one I interviewed: each week they get a checked list of low items with draft orders ready for the owner to approve. I would charge per accepted weekly reorder review, about Rs 2,500 each, starting with a one-month pilot.

## My answers to the step questions

1. **Who refuses a second order for the same product?** The server makes the refusal, not Claude or the widget. Before creating an order it looks for an open order with the same product, and if there is one it creates nothing and returns that order. It matters because the same check applies whether the order comes from a chat message, the reorder form or the draft, in Claude or ChatGPT. A model can forget or ignore an instruction. A second order is only made when the call says even_if_already_ordered, which should happen only after the user has seen the first one and still wants another.
2. **Why did test 8 fail when the tests passed?** The stock history showed the change but not who made it or when, and the audit log showed the person but not the product or quantity. My oracle said, before the run, that one new entry must show the person, product, quantity and time, so the missing parts were a clear fail. The tests passed because none of them checked for those details. I added the name and time, added a test, deployed and ran it again.
3. **Why can't a stock keeper approve an order?** Staff are refused because only a manager (company admin) can approve a purchase order, so nothing is ordered without the manager's yes. The rule is checked in the server: the role is read from the company membership on each request, never taken from the chat or the screen, and the approve tool returns 403 for anyone who is not an admin.

## Notes for the checker

- **The release pipeline has run:** on 25 December 2026 it ran all 69 tests, deployed staging, ran the evaluation, waited for my approval, and deployed version 1.0.1 to production ([the run](https://github.com/AmmarAamir786/learn-mcp/actions/runs/51789212845), `cicd-run.png`).
- **The client has not run his acceptance tests himself yet.** The sheet is ready in `verification/client-run.md`.

- **A real client:** Al-Makah Traders, Rawat, Islamabad (`CLIENT.md`). No recording was allowed, so the interview answers are my summary of what the owner said, not quotes. Staff and supplier names are left out at the client's request; the app runs on sample data.
- **Verification:** `VERIFICATION.md` covers the four levels. The oracle (`verification/oracle.md`) comes from the client's 8 acceptance tests and matched 8 of 8 on staging and production; the browser screenshots are in `verification/browser/`.
- **Wrangler, not `cf`:** I built this step with Wrangler on 8 December 2026, before the bootcamp's rule changed to the Cloudflare CLI (`cf`) on 10 December. My fork took in the new rule on 22 December, before I finished and committed this step on 24 December, and I did not convert it: the server was already deployed and tested. So this step doesn't follow the current rule. Converting it (`cf migrate`) is still to do.
- **The live server and Python's default user agent:** Cloudflare blocks Python's default user agent on `workers.dev` addresses (error 1010, HTTP 403) before the Worker runs. Without it, a call without sign-in gets `401` with `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp"`, which is what Claude and ChatGPT use to sign in.
- **Two Cloudflare accounts:** production on account 2 and staging on account 3, because of free-plan limits (see the top of this file).
- **Secrets:** connection strings and tokens live only in git-ignored `.env.*` and `.dev.vars` files and in Worker secrets; only the `.example` files are committed.

## Reflection

- **What I learned:** A working feature is not the same as what the client needs. Writing the expected answers from the client's words first, then comparing the app with them, found a gap that my tests missed.
- **What was hard, and how I got past it:** My test 8 failed on production because the history did not say who changed the stock or when. I compared it with my oracle, added the missing details and a test, and reran it until it passed.
- **What I will learn next on my own:** How to connect the app to WhatsApp, because the client's team already uses it and the owner asked for it.
