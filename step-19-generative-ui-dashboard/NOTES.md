**Live MCP URL:** https://learn-mcp-step-19.ammar-stockroom.workers.dev/mcp

Route: FDE Hackathon
Hours: in class 0 · at home 1.5 · total 1.5   (my own hours testing, reviewing and writing up this step in Claude and ChatGPT, estimated from my project's timeline; Claude wrote the code)

# Step 19 notes

The sales server now builds its dashboard from what the user asks. The user says what they want in plain words, the model picks the tool and the intent, and the server chooses and fills the right blocks (KPI cards, charts, tables) with live Neon data. The widget only draws what it's sent.

## Ten example intents

| # | The user says | Tool and intent | Skill | Widget |
| --- | --- | --- | --- | --- |
| 1 | "How are we doing this year?" | `show_dashboard` overview | — | dashboard: KPIs, monthly chart, top products |
| 2 | "Show me the trend." | `show_dashboard` trend | — | dashboard: KPIs, monthly chart, best month |
| 3 | "Which products sell?" | `show_dashboard` products | — | dashboard: chart and full table |
| 4 | "Who are our customers? Who went quiet?" | `show_dashboard` customers | — | dashboard: chart, quiet customers table |
| 5 | "Monthly review for November" | `show_dashboard` month_review (+ `answer_business_question` quiet_customers) | `monthly-sales-review` v2, `company-playbook` | dashboard: KPIs vs last month and % of target |
| 6 | "Show me November's orders." | `list_orders` | — | orders table with Next page |
| 7 | "Chart revenue by customer." | `get_sales_summary` by customer | — | sales chart |
| 8 | "I need to enter an order." | `open_order_form` | — | order form |
| 9 | "Build our 2026 report." | `generate_sales_report` (a task) | — | task status, then the report |
| 10 | "What's our discount rule?" | `search_sales_policy` | — | none: a cited text answer |

## The widget library (`widgets/lib/components.tsx`)

`KpiCard`, `DataTable`, `BarChart`, `Section` and `Blocks` all take consistent props and use the host's theme variables. The orders table and the sales chart now use `DataTable` and `BarChart` too. The dashboard widget only draws the server's `blocks`, so adding a new view is a server change, not a new widget.

## Evals

`evals/dashboard-prompts.json` has 20 prompts, each with its expected tool and widget. Run the tool choice with `npm run evals -- --file=evals/dashboard-prompts.json --choice-only`, which writes `evals/dashboard-results.md`. Then fill in the manual pass for each client.

## Where generative UI worked well, and where a fixed UI would be better

**It worked well for:**
- **Open questions** ("how are we doing?"). The model maps loose wording to an intent, and the server picks the views. One tool covers many questions, with no menu to learn.
- **Follow-ups in context.** "Now by customer" changes the intent, and the dashboard's tabs let the user switch without typing.
- **Mixing views with text.** The model writes the story around the numbers, like a monthly review that uses the skill.

**A fixed UI would be better for:**
- **Daily routine screens,** the same view every morning. A bookmarked page is faster and cheaper than asking a model each time.
- **Dense data entry,** where a full form app with validation, keyboard shortcuts and many lines beats a chat widget.
- **Pixel-exact layouts and printing,** where a model choosing the layout adds variation people don't want.
- **Auditable reports,** where the same question must always show the same layout. That's why the server, not the model, decides the blocks for each intent.

## Testing in Claude and ChatGPT (22 December 2026)

Four intents gave four different dashboards in both clients: "How are we doing this year?" → overview, "Which products sell best?" → products, "Show the sales trend" → trend, "Do our monthly review for November" → month_review (`claude.png`, `chatgpt.png`).

**Two bugs found while testing, and fixed.** Claude read the dashboard carefully and spotted that its "change" arrows were wrong:

1. The monthly review showed November down 20.4%, but against October it is down 28.7%. The previous period was "the same number of days before", so November (30 days) was compared with 2 to 31 October and left out 1 October. Now whole calendar months compare with the same number of whole months before.
2. The year-to-date overview showed "+1,417%", against a previous period that held only one month of data. Now no change is shown when the previous period starts before the company's first order.

A new test covers both (`test/dashboard.test.ts`), the same fix is in Step 20, and after redeploying, November shows -28.7% (`claude-monthly-review-fixed.png`).

## My answers to the step questions

1. **Who decides what the dashboard shows?** They share the decision. The model reads what I ask, decides that a dashboard would help, and calls show_dashboard with an intent such as overview, products or customers, plus a date range if I mention one. The server then decides which blocks answer that intent (KPI cards, charts, tables), runs its own queries to fill them, and returns the blocks as structured data with a short text summary. The widget only draws what the server sends. So the model chooses the question, and the server controls the layout and the numbers.
2. **Why intents instead of model-written SQL or HTML?** A list of intents keeps the behaviour safe and predictable. If the model wrote its own SQL, it could write a wrong query that gives a confident but false total, a very slow one, or one that reaches data it should not see. Text stored in the records could also try to trick it into running something harmful. If it wrote its own HTML, it could produce broken or unsafe content inside the widget. With intents, I have written and tested every query and every kind of block in advance, the answers are consistent, and the responses stay small. The cost is that the dashboard can only answer the kinds of questions I have built.
3. **How does it stay tenant-safe?** The company never comes from the model or from the tool input, because show_dashboard only takes an intent and optional dates. It comes from the verified sign-in token, and membership is checked on each request. All the dashboard's data is loaded through forTenant, which sets the company for that transaction, so row-level security in Neon only returns that company's rows, and the queries also filter by org_id. The widget does not fetch data for another company; it only draws the blocks the server has already filtered.

## Notes for the checker

- **CI:** `.github/workflows/step-19-ci.yml` (added 25 December 2026) runs the typecheck, the architecture check, all tests and the retrieval eval on every push that changes the code. It deploys nothing; the deploying pipelines are in Steps 18 and 21.
- **The dedicated database is not separate on this live server:** Cloudflare's free plan allows 10 Hyperdrive configs per account, so `HYPERDRIVE_ENTERPRISE` points at the same config, and the same database, as `HYPERDRIVE`. An enterprise company here would not get its own database. No live company is on that tier, and row-level security still separates the companies. The tests use two separate databases, and the live servers of Steps 07 to 10 have two. Step 18's **staging** server has its own second database too.
- **Wrangler, not `cf`:** I built this step with Wrangler on 8 December 2026, before the bootcamp's rule changed to the Cloudflare CLI (`cf`) on 10 December. My fork took in the new rule on 22 December, before I finished and committed this step on 22 December, and I did not convert it: the server was already deployed and tested. So this step doesn't follow the current rule. Converting it (`cf migrate`) is still to do.
- **Secrets:** API tokens and connection strings live only in git-ignored local files (`.env.live`, `.dev.vars`); only the `.example` files are committed.
- **A Python request to `/mcp` gets 403:** that is Cloudflare's bot check (error 1010) blocking Python's default user agent. Real MCP clients get 401 with a `WWW-Authenticate` header pointing at the OAuth metadata.
- **The `pg` import:** only `src/db.ts` imports the driver; other files take the `Client` type from `./db`.

## Reflection

- **What I learned:** I learned how generative UI works in an MCP server: the model picks an intent from what I ask, and the server chooses which cards, charts and tables to show and fills them with live data. One widget can then answer many questions, and adding a new view is a server change, not a new widget. I also learned that a fixed screen is still better for daily routine views, heavy data entry and reports that must always look the same.
- **What was hard, and how I got past it:** The hard part was that the dashboard looked right but some of its "change" numbers were wrong. Testing in Claude, it spotted that the monthly review showed November down 20.4% when against October it was down 28.7%, because it compared the last 30 days before and left out 1 October. The yearly overview also showed +1,417% against a period with only one month of data. We fixed it so whole months are compared with whole months, no change is shown when the earlier period starts before the first order, and added a test for both.
- **What I will learn next on my own:** I will learn how to check the numbers on a dashboard against figures I work out myself, especially date edges, so a chart that looks correct can't hide a wrong total.
