# Eval results (2026-12-23, claude-haiku-5-5)

**Choice only:** right tool 20/25, right tool and key arguments 20/25.

| # | Expected | Chosen | Tool | Args |
| --- | --- | --- | --- | --- |
| 1 | list_stock | list_stock | ✓ | ✓ |
| 2 | list_stock | list_stock | ✓ | ✓ |
| 3 | get_product | list_stock | ✗ | ✗ |
| 4 | get_product | get_product | ✓ | ✓ |
| 5 | record_stock_movement | record_stock_movement | ✓ | ✓ |
| 6 | record_stock_movement | list_stock | ✗ | ✗ |
| 7 | record_stock_movement | list_stock | ✗ | ✗ |
| 8 | open_reorder_form | open_reorder_form | ✓ | ✓ |
| 9 | open_reorder_form | open_reorder_form | ✓ | ✓ |
| 10 | create_purchase_order | list_stock | ✗ | ✗ |
| 11 | add_to_po_draft | add_to_po_draft | ✓ | ✓ |
| 12 | view_po_draft | view_po_draft | ✓ | ✓ |
| 13 | submit_po_draft | submit_po_draft | ✓ | ✓ |
| 14 | list_purchase_orders | list_purchase_orders | ✓ | ✓ |
| 15 | get_purchase_order | get_purchase_order | ✓ | ✓ |
| 16 | approve_purchase_order | get_purchase_order | ✗ | ✗ |
| 17 | receive_purchase_order | receive_purchase_order | ✓ | ✓ |
| 18 | cancel_purchase_order | cancel_purchase_order | ✓ | ✓ |
| 19 | show_inventory_dashboard | show_inventory_dashboard | ✓ | ✓ |
| 20 | list_suppliers | list_suppliers | ✓ | ✓ |
| 21 | save_product | save_product | ✓ | ✓ |
| 22 | save_supplier | save_supplier | ✓ | ✓ |
| 23 | list_company_members | list_company_members | ✓ | ✓ |
| 24 | invite_member | invite_member | ✓ | ✓ |
| 25 | list_audit_log | list_audit_log | ✓ | ✓ |

**Live, read-only, through the MCP connector:**

| # | Expected first tool | Tools it ran | OK |
| --- | --- | --- | --- |
| 1 | list_stock | list_stock | ✓ |
| 2 | list_stock | list_stock | ✓ |
| 3 | get_product | get_product | ✓ |
| 4 | get_product | get_product, list_stock | ✓ |
| 8 | open_reorder_form | open_reorder_form, list_stock | ✓ |
| 9 | open_reorder_form | open_reorder_form, list_stock | ✓ |
| 12 | view_po_draft | view_po_draft | ✓ |
| 14 | list_purchase_orders | list_purchase_orders | ✓ |
| 15 | get_purchase_order | get_purchase_order | ✓ |
| 19 | show_inventory_dashboard | show_inventory_dashboard, list_stock | ✓ |

The manual pass in claude.ai and ChatGPT is in evals/results.md.