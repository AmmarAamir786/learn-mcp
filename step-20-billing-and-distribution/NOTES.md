**Live MCP URL:** https://learn-mcp-step-20.ammar-stockroom.workers.dev/mcp

Route: FDE Hackathon
Hours: in class 0 · at home 2 · total 2   (my own hours setting up Stripe test mode, testing, reviewing and writing up this step in Claude and ChatGPT, estimated from my project's timeline; Claude wrote the code)

# Step 20 notes

The sales server now has three plans, monthly usage limits counted per company, payment through Stripe Checkout (test mode), and a draft for listing it in the Claude and ChatGPT directories ([DISTRIBUTION.md](DISTRIBUTION.md)).

## The plans

| Plan | Price a month | Tool calls a month | Imports and yearly reports |
| --- | --- | --- | --- |
| Free | Rs 0 | 300 | No |
| Pro | Rs 4,900 | 5,000 | Yes |
| Business | Rs 19,900 | 50,000 | Yes |

**Do they cover the costs?** One company's call costs a few database queries (Neon), one Worker request, and at most one embedding.
- A Pro company at its full 5,000 calls is far below the Workers Paid ($5) and Neon Launch included usage.
- So Rs 4,900 covers its share many times over, and Free is capped low enough to stay inside the free tiers.

Heavier tools count as more calls:
- a yearly report: 100 calls per year it covers;
- a CSV import: 10 calls;
- a queued report started with `start_sales_report`: 100.

## Where each check lives (book lessons 17.9 and 20.15)

| Question | Where it's answered |
| --- | --- |
| **Who has paid?** | Only Stripe's **verified webhook** changes `company_plans`. The webhook finds the company from the Checkout session the server created and recorded for it. It never uses metadata or anything a client sent |
| **How much have they used?** | One `CompanyUsage` Durable Object per company (`org:<orgId>:usage`) counts the month's calls one at a time. The count is reserved before the tool runs, and given back for refusals and questions |
| **On every call?** | `meterUsage` (`src/billing.ts`) wraps every tool. `get_my_plan` and `upgrade_plan` are free, so a company at its limit can still see why, and upgrade |
| **Paid features in background work?** | The import consumer and the report Workflow re-check the plan right before they act. A plan canceled while work was queued stops it |
| **Payment?** | Only on Stripe's page, outside the chat: a URL-mode elicitation, or a plain link as the fallback. Never a form asking for card details |
| **A large share of the plan?** | A multi-year report first asks the user to type REPORT, after stating how many of the month's calls it uses (Step 16's sealed confirmation) |

**The webhook's narrow lookup:** it arrives with no user, so forced row-level security hides everything. It sets `app.stripe_session` (or `app.stripe_subscription`) for one transaction. A separate SELECT-only policy (`stripe_lookup`) on `checkout_sessions` then shows exactly that one row. Then it sets the tenant with `forTenant` before changing the plan.

## The billing tests (`test/billing.test.ts`)

All of these pass:
- ✅ A member who isn't an owner or admin can't upgrade (403).
- ✅ A webhook for company A's checkout changes A only, even when its metadata and `client_reference_id` name B. A session the server never made changes nothing.
- ✅ The same event twice changes the plan once ("duplicate").
- ✅ An older event arriving after a newer cancellation doesn't undo it ("older").
- ✅ A bad or missing signature gets 400.
- ✅ With 5 calls left, 20 calls at once give exactly 5 allowed.
- ✅ A plan canceled while an import was queued stops the import at its run-time check.
- ✅ Pro to Business changes the same subscription on Stripe's confirm page, and never starts a second one.
- ✅ If two checkouts are paid anyway, the extra subscription is canceled, and its ending doesn't drop the company to Free.
- ✅ An upgrade opens Stripe's checkout through a URL-mode elicitation, and no card details are ever asked for.

## Stripe setup (done 22 December 2026, test mode)

1. Make a **bootcamp-only Stripe account**, and stay in **Test mode**.
2. Put its test secret key in a git-ignored `.env.stripe` as `STRIPE_SECRET_KEY=sk_test_...`.
3. Run `npm run stripe:setup:live`. It creates the products and prices and the webhook endpoint, and sets both Stripe secrets on the Worker. It refuses live keys.

**To test a purchase:** in Claude, say "Upgrade us to Pro" and pay on Stripe's page with the test card `4242 4242 4242 4242`. Then "What's my plan?" shows Pro.

**Changing plan (fixed 25 December 2026):** an upgrade from Pro to Business used to open a new checkout, which started a second subscription without ending the first. The customer could pay for both, and when the old one ended the company dropped to Free. Now a company that already pays goes to Stripe's page for changing that same subscription, the webhook listens for `customer.subscription.updated`, and only the company's current subscription can change its plan. **This fix is on the live server since 27 December 2026** (`npm run stripe:portal:live`, then a deploy; Stripe test mode). The first run of that script failed, because Stripe allows changing a plan only if the customer can also change their card, so the page now allows that too. Checked after the deploy: Stripe makes the change-plan page for an existing Pro subscription, and the webhook gets the change event. *A full upgrade from Pro to Business, clicked through on the live page, has not been tried yet.*

## A ChatGPT listing

Set `"SHOW_UPGRADES": "false"` for the deployment you list in ChatGPT (OpenAI section 5.1). The limits still apply, but there's no plan promotion, no prices and no checkout link.

## Testing in Claude and ChatGPT (22 December 2026)

For the test only, I set the Free plan's limit to 10 calls a month (put back to 300 afterwards), so the limit could be reached in a few questions.

- **Claude** (my first company): after 10 calls a tool was refused with "used 10 of its 10 tool calls"; "Upgrade us to Pro" opened Stripe Checkout (test mode, card 4242 4242 4242 4242); then get_my_plan showed **Pro, 10 of 5,000** (`claude.png`).
- **ChatGPT** (signed in with a second email, so a second company on Free): the same flow, "Monthly usage limit reached, 10/10, the tool was not executed", Stripe Checkout, then **Pro, 5,000 calls**, and list_orders worked again (`chatgpt.png`).
- Each company was upgraded by its own checkout and its own verified webhook; neither upgrade or usage count touched the other.
- One thing I learned while testing: calls that come back as errors (for example "nothing found" on a company with no data) get their count refunded, so a company with no data never reaches the limit. That's the fairness rule working.

## My answers to the step questions

1. **What changed my plan to Pro?** My plan changed when Stripe sent a checkout.session.completed event to my server's /stripe/webhook address. The server checks Stripe's signature and its timestamp, checks that the payment isn't unpaid, finds which company the checkout session belongs to, and then updates that company's plan in the database. Each event is applied only once, and an older event can't undo a newer one. The redirect back isn't enough because it only happens in the browser: anyone can open that address without paying, or a person can pay and close the tab before being redirected. The chat saying "paid" is just text, which a user or a model can write whether or not money moved.
2. **Why a Durable Object per company, and why reserve first?** A Durable Object handles one request at a time for its company, so the count is exact even when several calls arrive together, and it is stored, so it isn't lost when the Worker restarts. Each company has its own object, so one company's usage never affects another's. The count is reserved before the tool runs because checking first and adding afterwards leaves a gap: if a company had one call left, several calls arriving at the same moment could all see room and all run. If the tool fails, is refused or only asks a question, the reserved count is given back, so the company isn't charged for work that didn't happen.
3. **Why Stripe's own page?** Card details are very sensitive. If I asked for them in the chat, they would be in the conversation history, seen by the model and possibly stored in logs, and my server would have to protect them and meet the card industry's security rules. On Stripe's own page, the user types the card directly to Stripe, and my server only gets a signed event saying the payment happened. The user can also see they are on Stripe's real address. My server sends them there with URL-mode elicitation, or gives a plain link if the app doesn't support it.

## Notes for the checker

- **CI:** `.github/workflows/step-20-ci.yml` (added 25 December 2026) runs the typecheck, the architecture check, all tests and the retrieval eval on every push that changes the code. It deploys nothing; the deploying pipelines are in Steps 18 and 21.
- **The dedicated database is not separate on this live server:** Cloudflare's free plan allows 10 Hyperdrive configs per account, so `HYPERDRIVE_ENTERPRISE` points at the same config, and the same database, as `HYPERDRIVE`. An enterprise company here would not get its own database. No live company is on that tier, and row-level security still separates the companies. The tests use two separate databases, and the live servers of Steps 07 to 10 have two. Step 18's **staging** server has its own second database too.
- **Wrangler, not `cf`:** I built this step with Wrangler on 8 December 2026, before the bootcamp's rule changed to the Cloudflare CLI (`cf`) on 10 December. My fork took in the new rule on 22 December, before I finished and committed this step on 22 December, and I did not convert it: the server was already deployed and tested. So this step doesn't follow the current rule. Converting it (`cf migrate`) is still to do.
- **Secrets and Stripe keys:** the Stripe test key is only in the git-ignored `.env.stripe` and in Worker secrets (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`); `npm run stripe:setup:live` refuses live keys. Connection strings live only in git-ignored `.env.*` files; only the `.example` files are committed.
- **A Python request to `/mcp` gets 403:** that is Cloudflare's bot check (error 1010) blocking Python's default user agent. Real MCP clients get 401 with a `WWW-Authenticate` header pointing at the OAuth metadata.
- **The `pg` import:** only `src/db.ts` imports the driver; other files take the `Client` type from `./db`.
- **Dashboard fix from Step 19:** KPI changes compare whole months with whole months, and show no change before the company's first order (with a test in `test/dashboard.test.ts`).

## Reflection

- **What I learned:** I learned how to charge for an MCP server. Only Stripe's signed webhook changes a company's plan, never the redirect or the chat. Each company has its own Durable Object that counts its tool calls, and the count is reserved before a tool runs, so calls arriving together can't pass the limit. Card details are typed only on Stripe's own page, never in the chat.
- **What was hard, and how I got past it:** Testing the limit was harder than I expected. The Free plan allows 300 calls, too many to use up by hand, so for the test the limit was set to 10 and put back to 300 afterwards. I also found that calls that come back as errors are refunded, so a company with no data never reached the limit. Once I understood that this was the fairness rule working, not a bug, I could test the refusal, pay with Stripe's test card and see the plan change to Pro.
- **What I will learn next on my own:** I will learn how to handle what happens after the first payment, such as a failed renewal or a downgrade, and how to decide prices from what each call actually costs.
