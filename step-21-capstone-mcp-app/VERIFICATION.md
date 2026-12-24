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

## What this does not prove

- The data is the sample data, not Al-Makah Traders' real stock or volumes.
- ChatGPT was tested by hand, not driven by an agent.
- Level 4 ran by direct MCP calls, not through a chat; only tests 1, 3 and 6 were also run in the browser.
- The CI/CD pipeline (`.github/workflows/step-21-cicd.yml`) has not run yet for this commit; levels 1 and 2 ran on my machine.
- `list_stock`'s low filter counts items at or below the reorder level, while my oracle says "below". No item sits exactly on its level in the sample data, so the runs could not tell them apart.
