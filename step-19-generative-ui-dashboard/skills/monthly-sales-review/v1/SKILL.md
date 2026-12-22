---
name: monthly-sales-review
description: Run a monthly sales review for the user's Stockroom company. Use when the user asks for a monthly review, a month-end sales report, "how did we do last month", or what to do about this month's sales.
---

# Monthly sales review

A short, honest review of one month's sales for the signed-in company, with a chart, the facts behind it, and two or three recommendations. All data comes from this server's tools. The tools only ever return the user's own company's data.

## 1. Pick the month

- Use the month the user named. If they didn't, review the last full calendar month.
- Work out its first and last day (for example 2026-11-01 to 2026-11-30). You'll pass these as `from` and `to`.
- If the company has a playbook (the `company-playbook` skill), load it now. It holds the monthly sales target and the sign-off steps.

## 2. Get the numbers

1. **The trend:** call `get_sales_summary` with `by: "month"` and no dates. The sales chart widget shows every month, so the user sees this month in context. Note this month's revenue, orders and units, and those of the month before.
2. **What sold:** call `get_sales_summary` with `by: "product"` and this month's `from` and `to`.
3. **Who bought:** call `get_sales_summary` with `by: "customer"` and the same dates.
4. **Who went quiet:** call `answer_business_question` with `question: "quiet_customers"`.
5. **Optional, only if the user wants detail:** call `list_orders` with this month's dates. The orders table widget lets them page through it.

Don't call `create_order` or any tool that changes data during a review.

## 3. Write the review

Keep it under 200 words, in this order:

- **Headline:** this month's revenue against the month before, as a percentage. Compare it with the playbook's monthly target if there is one.
- **What drove it:** the top two products and the top two customers, with their revenue.
- **Watch:** one or two risks, such as a customer from the quiet list who used to buy every month, or a product whose sales fell.
- **Recommendations:** two or three concrete next steps, each tied to a number above. For example: "Call Murree Tea House: no order since 2026-09-14."

Money is in the company's currency (Pakistani rupees unless its settings say otherwise). Round to the nearest rupee. Never invent a number: if a tool returned nothing, say so.

## 4. Sign-off

If the playbook lists sign-off steps for a monthly review, end with them as a short checklist. Don't claim anything was approved.
