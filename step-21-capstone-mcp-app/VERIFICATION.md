# Verification: Step 21, 24 December 2026, the commit this file is in

Four levels of verification, as in [Agentic Application Verification](../docs/agentic-app-verification.md). The oracle cases are the 8 acceptance tests I agreed with the client, Al-Makah Traders (`CLIENT.md` section 5), and I worked out each answer myself in `verification/oracle.md` before the runs.

| Level | What ran | Result | Evidence |
| --- | --- | --- | --- |
| 1. Source code | Typecheck (`npm run typecheck`) and the architecture check (`scripts/check-architecture.sh`), run locally on 23 and 24 December | pass | `ARCHITECTURE.md` lists the rules the check enforces |
| 2. Automated tests | All Vitest tests in the Workers runtime, including the cross-tenant suite and the new tests for no double orders, the expected arrival date and who made each stock change | 63 of 63 pass | `test/` |
| 3. Browser | Claude in Chrome on claude.ai with the staging connector, signed in as my own staging test account with fresh sample data: tests 3, 1 and 6 typed as a stock keeper would | pass (one friction point, fixed and rerun, below) | `verification/browser/` |
| 4. Domain | The 8 acceptance tests, called directly over MCP with fresh test companies, compared with my oracle answers | Staging 8 of 8; production 8 of 8 (after the fix below) | `verification/oracle.md`, `verification/runs/` |

## Level 3 in detail

| Test | What I typed in claude.ai | What happened | Matches the oracle? |
| --- | --- | --- | --- |
| 3. Show everything that is low | "which items are low on stock right now?" | The stock widget listed exactly 4: Basmati Rice 5kg (10), Cooking Oil 1L (25), Dish Soap 1L (9), Red Chilli Powder 200g (26) | Yes |
| 1. A sale takes exactly that much off | "We just sold 4 bags of Basmati Rice 5kg…" | Recorded; rice 10 to 6. The database also shows 6 | Yes |
| 6. No double orders | First order of 60 bags, then "Order 40 more bags…" | PO #5005 created (expected 29 December, test 7 as well). The second ask was refused and Claude showed PO #5005 and asked whether I still wanted another. The database shows only PO #5005 open | Yes |

## What failed and what I changed

- **Level 4, test 8 on production (first run):** the stock history showed the change but not who made it or when, and the audit log showed the person but not the product or quantity. I added the person's name and the time to each stock change in `get_product`, added a test, deployed and reran it: 3 entries after 2, with `oracle21-c`, `sale -4` and the time. Pass.
- **Tests 6 and 7** were not in the app when I met the client; I added them afterwards, with tests, and checked them in Claude on 23 December (`verification/client-tests-6-7.png`).
- **Level 3, "its usual supplier":** when I asked for rice "from its usual supplier", Claude could not tell which supplier that was, because `get_product` returned only the supplier's ID, not its name. It asked me instead of guessing, which was safe, but a stock keeper would expect it to know. After reading this, I had `get_product` return the supplier's name too (with a test), reran all 63 tests (pass), deployed to staging and production, and asked again in a new claude.ai chat: "36 bottles of Dish Soap 1L from its usual supplier" created PO #5006 to Clean Home Supplies, expected 31 December, without asking (`verification/browser/usual-supplier-after-fix.jpg`).

## After my review of 25 December 2026

I sent several requests at the same moment to a local copy, and three of the client's rules broke: rice went from 10 to -10, a delivery was added twice, and two orders were created for one product. The app checked first and saved afterwards, with nothing stopping a second request in between, and my tests never sent requests together.

- **Tests first:** `test/concurrency.test.ts` has 6 tests. On the old code all 6 failed: rice went to -30 with four sales, the oil rose by 300 instead of 100, and three orders were created instead of one. They also showed that two people entering the same count applied the difference twice, and that an order could be cancelled after its stock was added.
- **The fix:** a sale, count, adjustment or order first locks its products, so a second request waits and then sees what the first one saved. A delivery changes the order from sent to received first, and adds the stock only if that worked. Cancelling works only on an order that is still open.
- **After the fix:** all 6 pass, and so do the other 63.
- **The table above is from 24 December**, before this fix. On the new version:
  - **Level 2:** 69 of 69 tests in the release pipeline.
  - **Level 3:** the 25 prompts in claude.ai on production, 24 of 25 (`evals/results.md`). The one miss is fixed in 1.0.2. In ChatGPT, on 1.0.2, 23 of 25: two right answers came from an earlier result in the same chat, with no tool call.
  - **Level 4:** on 26 December, 8 of 8 answers matched my oracle on version 1.0.2 (`verification/runs/local-1.0.2-2026-12-26.txt`). This ran on my computer with a test database, *not* on the live server, because a live run needs new test accounts there. Test 7's date moves with the day of the run, so I compared the 5 days: ordered 26 December, expected 31 December.

## What this does not prove

- The data is the sample data, not Al-Makah Traders' real stock or volumes.
- ChatGPT was tested by hand, not driven by an agent.
- Level 4 ran by direct MCP calls, not through a chat; only tests 1, 3 and 6 were also run in the browser.
- The table above was measured on my machine. The CI/CD pipeline first ran on 25 December 2026, for version 1.0.1 (`cicd-run.png`).
- `list_stock`'s low filter counts items at or below the reorder level, while my oracle says "below". No item sits exactly on its level in the sample data, so the runs could not tell them apart.
