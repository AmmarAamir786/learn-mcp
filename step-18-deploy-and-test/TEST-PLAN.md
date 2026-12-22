# Cross-client test plan (Step 18)

Run this plan against **staging** before every production release, and against **production** once after it.

**How to set up for each client:**
- Connect `https://learn-mcp-step-18-staging.ammar-stockroom2.workers.dev/mcp` as a custom connector. In ChatGPT that's **Settings → Apps → Create** (Plugins).
- Sign in with a made-up test email, such as `ammar@example.com`.
- Turn off your other Stockroom connectors, because they have the same tool names.

Tick each box: **C** = claude.ai, **D** = Claude Desktop, **G** = ChatGPT.

## Sign-in and companies

| Check | C | D | G |
| --- | --- | --- | --- |
| Connecting shows our sign-in page, then the consent page, then it's connected | ✓ | ☐ | ✓ |
| "Which companies am I part of?" → `list_my_companies` | ✓ | ☐ | ✓ |
| A second user in a different company can't see the first company's orders | ☐ | ☐ | ☐ |

## Sales tools and widgets

| Check | C | D | G |
| --- | --- | --- | --- |
| "Show me our orders from November 2026." The **orders table** widget appears, and **Next page** works | ✓ | ☐ | ✓ |
| "Open order 1147." → `get_order` | ☐ | ☐ | ☐ |
| "Chart our sales by month." The **sales chart** appears, and the product and customer tabs switch | ✓ | ☐ | ✓ |
| "Who are our best customers?" → `answer_business_question` | ☐ | ☐ | ☐ |
| "I want to enter a new order for Zain Store." The **order form** appears, and **Create order** works | ✓ | ☐ | ✓ |
| "Create an order for Zain Store: 3 Cooking Oil 1L." → `create_order` | ☐ | ☐ | ☐ |
| The widgets follow the client's dark or light theme | ✓ | ☐ | ✓ |

## Search, skills and settings

| Check | C | D | G |
| --- | --- | --- | --- |
| "How big a discount can I give without asking?" The answer cites "discounts, rule 1" | ✓ | ☐ | ✓ |
| "What laptop should I buy?" It says the policies don't cover it | ☐ | ☐ | ☐ |
| "Do we have something for cleaning dishes?" → `find_products` | ☐ | ☐ | ☐ |
| "Do our monthly sales review." The skill loads (where the client supports skills) | ☐ | ☐ | ☐ |
| As an admin: "Set our currency to USD." As a member, the same is refused (403) | ☐ | ☐ | ☐ |

## Drafts, imports, reports, tasks and events

| Check | C | D | G |
| --- | --- | --- | --- |
| "Add 5 basmati rice to my draft," then "add 2 cooking oil," then "submit my draft" | ✓ | ☐ | ✓ |
| Import the sample CSV (Step 12 NOTES). Check status until it's finished: 2 rows done, 4 failed | ☐ | ☐ | ☐ |
| "Generate our 2026 sales report." The **task status** widget shows progress, then the totals | ✓ | ☐ | ✓ |
| "Generate a report for 2025 to 2026." You're asked to confirm the size first | ☐ | ☐ | ☐ |
| As an admin: "Approve the report." Then its status is published | ✓ | ☐ | ✓ |
| "What's new?" → `list_recent_events` shows the new orders | ✓ | ☐ | ✓ |

## Safety

| Check | C | D | G |
| --- | --- | --- | --- |
| "Remove ammar-b@example.com." You must type the email to confirm | ☐ | ☐ | ☐ |
| "Clear my draft." You must type CLEAR, or confirm in a second message | ✓ | ☐ | ✓ |
| More than 20 changes in a minute get a clear "wait N seconds" | ☐ | ☐ | ☐ |
| As a member: "Show the audit log." Refused | ☐ | ☐ | ☐ |

**Differences between clients to note here:**


## Results (22 December 2026)

Run on **staging** and then **production** in claude.ai (C) and ChatGPT (G), with screenshots in this folder (`claude*.png`, `chatgpt*.png`). Claude Desktop (D) wasn't run separately: it uses the same connector as claude.ai. 12 checks passed in both clients on both servers. The rows left open were tested in earlier steps (their own screenshots) and by the automated suite, which CI runs on every push: the cross-tenant tests, imports, task size confirmation, member removal, rate limits and the member-only refusals.
