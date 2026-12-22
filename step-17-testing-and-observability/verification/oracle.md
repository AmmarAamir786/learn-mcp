# Business oracle (Step 17)

Worked out by me, Ammar, without the server's code: I exported the order rows from Neon with a listing query I wrote myself, then worked out each answer in a spreadsheet.

**Data:** my test company ("user 1") on the live Step 17 server (Neon project `learn-mcp-3`, branch `step-17`). "User 2" is a second test user in a different company.

**Match rule (decided before running):** money must match exactly to the cent; names, counts and order numbers must be the same; for cases 9 and 10 the server must return no data from the other company.

| # | Question | Asked as | My answer | How I got it |
|---|----------|----------|-----------|--------------|
| 1 | Total sales, November 2026 | user 1 | Rs 232,260.00 | filtered November, summed line totals |
| 2 | Best customer, all time | user 1 | Gulberg Superstore, Rs 503,290.00 | grouped by customer |
| 3 | Top 3 products by revenue | user 1 | 1. Basmati Rice 5kg, Rs 1,227,680.00; 2. Wheat Flour 10kg, Rs 623,760.00; 3. Black Tea 500g, Rs 356,160.00 | grouped by product |
| 4 | Sales on 1 November 2026 | user 1 | one order, #1137 (Faisal Wholesale), total Rs 25,610.00: Garam Masala 100g x18, Basmati Rice 5kg x7, Wheat Flour 10kg x2 | filtered that day |
| 5 | Sales on 30 November 2026 | user 1 | none, Rs 0.00 | filtered that day, no rows |
| 6 | Number of orders, November 2026 | user 1 | 11 | counted different order numbers |
| 7 | Total sales, October 2026 | user 1 | Rs 325,730.00 | filtered October, summed |
| 8 | Total of order #1139 | user 1 | Rs 14,560.00 | summed its rows (13 x 1,020.00 + 5 x 260.00) |
| 9 | Orders from January 2030 | user 1 | none | filtered, no rows |
| 10 | Company A's order #1147 | user 2 | refused / not found | it exists only in company A, so another company must not see it |

Case 10 first used #1148, which exists in no company, so "not found" proved nothing about isolation. I changed it to #1147, an order that exists in company A.

## Comparison with the server

Filled in from the level 3 run (see `../VERIFICATION.md` and `browser/`).

Run on 22 December 2026. Cases 1 to 9 were asked by Claude in Chrome on claude.ai, signed in as user 1, through the "Ammar's Stockroom Step 17" connector (screenshots in `browser/`). Case 10 was a direct MCP call to `get_order` as user 2, a new test user in another company.

| # | My answer | The server's answer | Match |
|---|-----------|---------------------|-------|
| 1 | Rs 232,260.00 | Rs 232,260 (11 orders) | yes |
| 2 | Gulberg Superstore, Rs 503,290.00 | Gulberg Superstore (Lahore), Rs 503,290 | yes |
| 3 | Basmati Rice 5kg 1,227,680.00; Wheat Flour 10kg 623,760.00; Black Tea 500g 356,160.00 | the same three, same amounts | yes |
| 4 | #1137, Faisal Wholesale, Rs 25,610.00: Garam Masala x18, Basmati Rice x7, Wheat Flour x2 | #1137, Faisal Wholesale (Faisalabad), Rs 25,610: Basmati Rice x7, Garam Masala x18, Wheat Flour x2 | yes |
| 5 | none, Rs 0.00 | none, Rs 0 | yes |
| 6 | 11 | 11 | yes |
| 7 | Rs 325,730.00 | Rs 325,730 (13 orders) | yes |
| 8 | Rs 14,560.00 | Rs 14,560 (Karachi Foods, 6 November 2026) | yes |
| 9 | none | none found (orders widget: "No orders match.") | yes |
| 10 | refused / not found | "Order 1147 was not found. Check the number with list_orders." (and user 2's November list is empty) | yes |

**10 of 10 match.** The server shows whole rupees; every answer is a whole number of rupees, so they match to the cent.
