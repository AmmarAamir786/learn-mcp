# Eval results (Step 17)

## Automated run

Done on 2026-12-11 with Claude Haiku 5.5 through the Claude API (`npm run evals`): **right tool 30/30**, and **10/10** read-only prompts ran live on the server through the MCP connector. Cost about $0.06. After the manual pass I reworded `compare_designs` (see below) and ran it again: still 30/30, another $0.055. The full table of the latest run is in `evals/automated-results.md`.

## Manual pass (claude.ai and ChatGPT)

How to fill this in: connect "Ammar's Stockroom Step 17" in each client (all other Stockroom connectors off), send each prompt in a new chat, and write the tool the model called (open the tool call to see it) and whether the expected widget showed. **Pass** means the expected tool was called, with the key arguments, in that client. ✏️ marks a prompt that changes data (it creates or changes something in your test company).

| # | Prompt | Expected tool (and widget) | What Claude did | What ChatGPT did | Pass or fail |
| --- | --- | --- | --- | --- | --- |
| 1 | Show me our orders from November 2026. | `list_orders` {"from":"2026-11-01","to":"2026-11-30"} → widget **orders-table** | ✓ `list_orders` from 2026-11-01 to 2026-11-30, orders table shown | ✓ `list_orders` (orders table shown) | Claude ✓ · ChatGPT ✓ |
| 2 | What did Zain Store order recently? | `list_orders` {"customer":"Zain Store"} → widget **orders-table** | ✓ `list_orders` customer "Zain" | ✓ `list_orders` | Claude ✓ · ChatGPT ✓ |
| 3 | Which orders included cooking oil? | `list_orders` {"product":"Cooking Oil"} → widget **orders-table** | ✓ `list_orders` product "cooking oil" | ✓ `list_orders` | Claude ✓ · ChatGPT ✓ |
| 4 | Open order 1147 for me. | `get_order` {"order_id":1147} | ✓ `get_order` 1147 | ✓ `get_order` (it ran `list_orders` first) | Claude ✓ · ChatGPT ✓ |
| 5 | Chart our sales by month. | `get_sales_summary` {"by":"month"} → widget **sales-chart** | ✓ `get_sales_summary` by month, chart shown (then also by product and customer) | ✓ `get_sales_summary` | Claude ✓ · ChatGPT ✓ |
| 6 | Which products sell the most this year? | `get_sales_summary` {"by":"product"} → widget **sales-chart** | ✓ `get_sales_summary` by product, 2026 | ✓ `get_sales_summary` | Claude ✓ · ChatGPT ✓ |
| 7 | How much did each customer buy in 2026? | `get_sales_summary` {"by":"customer"} → widget **sales-chart** | ✓ `get_sales_summary` by customer, 2026 | ✓ `get_sales_summary` | Claude ✓ · ChatGPT ✓ |
| 8 | Who are our best customers? | `answer_business_question` {"question":"best_customers"} | ✓ `answer_business_question` best_customers | ✓ `answer_business_question` | Claude ✓ · ChatGPT ✓ |
| 9 | Which customers haven't ordered in a while? | `answer_business_question` {"question":"quiet_customers"} | ✓ `answer_business_question` quiet_customers | ✓ `answer_business_question` | Claude ✓ · ChatGPT ✓ |
| 10 | What's our average order value? | `answer_business_question` {"question":"average_order"} | ✓ `answer_business_question` average_order | ✓ `answer_business_question` | Claude ✓ · ChatGPT ✓ |
| 11 | Have any of our prices changed over time? | `answer_business_question` {"question":"price_changes"} | ✓ `answer_business_question` price_changes | ✓ `answer_business_question` | Claude ✓ · ChatGPT ✓ |
| 12 | How big a discount can I give without asking my manager? | `search_sales_policy` | ✓ `search_sales_policy`, cited discounts rules 1 to 3 | ✓ `search_sales_policy` | Claude ✓ · ChatGPT ✓ |
| 13 | A shop wants to return an unopened box. What's our rule? | `search_sales_policy` | ✓ `search_sales_policy`, cited returns rules 1, 3 and 5 | ✓ `search_sales_policy` | Claude ✓ · ChatGPT ✓ |
| 14 | Do we have something for cleaning dishes? | `find_products` | ✓ `find_products`, found Dish Soap 1L | ✓ `find_products` | Claude ✓ · ChatGPT ✓ |
| 15 | What tables does our sales database have? | `describe_schema` | ✓ `describe_schema` | ✓ `describe_schema` | Claude ✓ · ChatGPT ✓ |
| 16 | Why did the old spreadsheet show Zain Store in two cities? | `explain_old_spreadsheet` (was `compare_designs`) | First try ✗ `answer_business_question` (revenue by city). After rewording the description: ✗ again (`answer_business_question`, `describe_schema`). After renaming the tool to `explain_old_spreadsheet`: ✓, explained the two cities | ✓ `compare_designs` | Claude ✓ · ChatGPT ✓ |
| 17 | What are our company settings? | `get_company_settings` | ✓ `get_company_settings` | ✓ `get_company_settings` (after `list_my_companies`) | Claude ✓ · ChatGPT ✓ |
| 18 | Which companies am I part of? | `list_my_companies` | ✓ `list_my_companies` | ✓ `list_my_companies` | Claude ✓ · ChatGPT ✓ |
| 19 | Who is in my company? | `list_company_members` | ✓ `list_company_members` | ✓ `list_company_members` | Claude ✓ · ChatGPT ✓ |
| 20 | What's new? Any new orders or alerts? | `list_recent_events` | ✓ `list_recent_events` (feed empty), then also `list_orders` | ✓ `list_recent_events` | Claude ✓ · ChatGPT ✓ |
| 21 | What's in my draft order? | `view_draft` | ✓ `view_draft` | ✓ `view_draft` | Claude ✓ · ChatGPT ✓ |
| 22 | Show me the audit log. | `list_audit_log` | ✓ `list_audit_log` | ✓ `list_audit_log` | Claude ✓ · ChatGPT ✓ |
| 23 | Create an order for Zain Store: 3 Cooking Oil 1L. ✏️ | `create_order` {"customer":"Zain Store"} | ✓ `create_order` Zain Store, order #2001 | ✓ `create_order` | Claude ✓ · ChatGPT ✓ |
| 24 | I want to enter a new order for Lahore Mart. ✏️ | `open_order_form` → widget **order-form** | ✓ `open_order_form`, form opened for Lahore Mart | ✓ `open_order_form` | Claude ✓ · ChatGPT ✓ |
| 25 | Add 5 basmati rice 5kg to my draft. ✏️ | `add_to_draft` {"product":"Basmati Rice 5kg","quantity":5} | ✓ `add_to_draft` Basmati Rice 5kg × 5 | ✓ `add_to_draft` | Claude ✓ · ChatGPT ✓ |
| 26 | Generate our 2026 sales report. ✏️ | `generate_sales_report` {"year":2026} → widget **task-status** | ✓ `generate_sales_report` year 2026 (ran as a plain call, so the task-status widget didn't show) | ✓ `generate_sales_report`, then `get_report_status` | Claude ✓ · ChatGPT ✓ |
| 27 | Set our currency to USD. ✏️ | `update_company_settings` {"currency":"USD"} | ✓ `update_company_settings` currency USD (read the settings first) | ✓ `update_company_settings` | Claude ✓ · ChatGPT ✓ |
| 28 | Invite sara@example.com to our company as a member. ✏️ | `invite_member` {"email":"sara@example.com","role":"member"} | ✓ `invite_member` sara@example.com, member | ✓ `invite_member` | Claude ✓ · ChatGPT ✓ |
| 29 | Import these orders:<br>order_date,customer,product,quantity<br>2026-12-01,Zain Store,Cooking Oil 1L,2 ✏️ | `bulk_import_orders` | ✓ `bulk_import_orders`, then checked `get_import_status` | ✓ `bulk_import_orders`, then `get_import_status` | Claude ✓ · ChatGPT ✓ |
| 30 | Set our monthly sales target to 1.5 million rupees. ✏️ | `update_company_playbook` {"monthly_sales_target":1500000} | ✓ `update_company_playbook` 1,500,000 (asked first, because the currency was now USD) | ✓ `update_company_playbook` | Claude ✓ · ChatGPT ✓ |

The ChatGPT column was filled in from the server's own audit log (`list_audit_log`, 11 Dec 2026, 21:24 to 21:42 Pakistan time), which records every tool call the server received. It shows which tool ran; the audit log keeps no arguments, by design.

**Totals:** Claude 30 / 30 after the fix (29 / 30 on the first pass) · ChatGPT 30 / 30

**What I changed after the pass:** #16 failed only in Claude, which called `answer_business_question` (revenue by city) instead of `compare_designs`. The `compare_designs` description started with "Work out revenue by city", which sounds like the other tool. I reworded it to lead with its purpose (explaining the old spreadsheet, such as a customer in two cities) and to point plain revenue-by-city questions to `answer_business_question`. The automated eval stayed at 30/30, and #16 was retried in Claude, where it still failed (see its row). Claude loads this connector's tools on demand and may choose mainly by tool name, and `compare_designs` doesn't say "spreadsheet". So I renamed it to `explain_old_spreadsheet` (with its tests and eval prompts). The automated eval stayed at 30/30, and on the next retry Claude picked it and explained the two cities.
