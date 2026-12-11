# Eval results (2026-12-11, claude-haiku-5-5)

**Choice only:** right tool 30/30, right tool and key arguments 30/30.

| # | Expected | Chosen | Tool | Args |
| --- | --- | --- | --- | --- |
| 1 | list_orders | list_orders | ✓ | ✓ |
| 2 | list_orders | list_orders | ✓ | ✓ |
| 3 | list_orders | list_orders | ✓ | ✓ |
| 4 | get_order | get_order | ✓ | ✓ |
| 5 | get_sales_summary | get_sales_summary | ✓ | ✓ |
| 6 | get_sales_summary | get_sales_summary | ✓ | ✓ |
| 7 | get_sales_summary | get_sales_summary | ✓ | ✓ |
| 8 | answer_business_question | answer_business_question | ✓ | ✓ |
| 9 | answer_business_question | answer_business_question | ✓ | ✓ |
| 10 | answer_business_question | answer_business_question | ✓ | ✓ |
| 11 | answer_business_question | answer_business_question | ✓ | ✓ |
| 12 | search_sales_policy | search_sales_policy | ✓ | ✓ |
| 13 | search_sales_policy | search_sales_policy | ✓ | ✓ |
| 14 | find_products | find_products | ✓ | ✓ |
| 15 | describe_schema | describe_schema | ✓ | ✓ |
| 16 | explain_old_spreadsheet | explain_old_spreadsheet | ✓ | ✓ |
| 17 | get_company_settings | get_company_settings | ✓ | ✓ |
| 18 | list_my_companies | list_my_companies | ✓ | ✓ |
| 19 | list_company_members | list_company_members | ✓ | ✓ |
| 20 | list_recent_events | list_recent_events | ✓ | ✓ |
| 21 | view_draft | view_draft | ✓ | ✓ |
| 22 | list_audit_log | list_audit_log | ✓ | ✓ |
| 23 | create_order | create_order | ✓ | ✓ |
| 24 | open_order_form | open_order_form | ✓ | ✓ |
| 25 | add_to_draft | add_to_draft | ✓ | ✓ |
| 26 | generate_sales_report | generate_sales_report | ✓ | ✓ |
| 27 | update_company_settings | update_company_settings | ✓ | ✓ |
| 28 | invite_member | invite_member | ✓ | ✓ |
| 29 | bulk_import_orders | bulk_import_orders | ✓ | ✓ |
| 30 | update_company_playbook | update_company_playbook | ✓ | ✓ |

**Live, read-only, through the MCP connector:**

| # | Expected first tool | Tools it ran | OK |
| --- | --- | --- | --- |
| 1 | list_orders | list_orders | ✓ |
| 2 | list_orders | list_orders, get_order, get_order, get_order | ✓ |
| 3 | list_orders | list_orders | ✓ |
| 4 | get_order | get_order | ✓ |
| 5 | get_sales_summary | get_sales_summary | ✓ |
| 6 | get_sales_summary | get_sales_summary | ✓ |
| 7 | get_sales_summary | get_sales_summary | ✓ |
| 8 | answer_business_question | answer_business_question | ✓ |
| 9 | answer_business_question | answer_business_question | ✓ |
| 10 | answer_business_question | answer_business_question | ✓ |

The manual pass in claude.ai and ChatGPT is in evals/results.md.