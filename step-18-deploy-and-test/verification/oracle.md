# Oracle comparison on staging (Step 18)

The oracle is the one I built in Step 17 (`../step-17-testing-and-observability/verification/oracle.md`): 10 cases, worked out by me from rows I exported from Neon, with the match rule decided first (money exact to the cent; names, counts and order numbers the same; no data from another company in cases 9 and 10).

Run on 22 December 2026 against **staging** (`learn-mcp-step-18-staging`), before release. Cases 1 to 9: Claude in Chrome on claude.ai, signed in as user 1, using only the "Ammar-stockroom step 18 staging" connector (screenshot `browser/staging-oracle-run.jpg`). Case 10: a direct MCP call to `get_order` as user 2, a test user in another company.

| # | My answer | Staging's answer | Match |
|---|-----------|------------------|-------|
| 1 | Rs 232,260.00 | Rs 232,260 | yes |
| 2 | Gulberg Superstore, Rs 503,290.00 | Gulberg Superstore (Lahore), Rs 503,290 | yes |
| 3 | Basmati Rice 5kg 1,227,680.00; Wheat Flour 10kg 623,760.00; Black Tea 500g 356,160.00 | Basmati Rice 5kg 1,251,580; Wheat Flour 10kg 625,140; Black Tea 500g 356,160 | yes, after I recomputed it on staging (see below) |
| 4 | #1137, Faisal Wholesale, Rs 25,610.00 (Garam Masala x18, Basmati Rice x7, Wheat Flour x2) | the same | yes |
| 5 | none, Rs 0.00 | none | yes |
| 6 | 11 | 11 | yes |
| 7 | Rs 325,730.00 | Rs 325,730 | yes |
| 8 | Rs 14,560.00 | Rs 14,560 | yes |
| 9 | none | none | yes |
| 10 | refused / not found | "Order 1147 was not found." | yes |

**10 of 10 match.** Case 3 asks for *all-time* totals, and staging's data isn't the same as Step 17's: on 18 and 22 December I created test orders on staging while running `TEST-PLAN.md`, and those count towards all-time totals. So I recomputed case 3 from staging's own rows (my listing query on branch `step-18-staging`, for my company only, exported and totalled per product in a spreadsheet): Basmati Rice 5kg Rs 1,251,580.00; Wheat Flour 10kg Rs 625,140.00; Black Tea 500g Rs 356,160.00. These are exactly what staging showed.
