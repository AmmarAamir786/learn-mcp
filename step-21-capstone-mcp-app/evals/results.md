# Manual pass: the 25 prompts in Claude and ChatGPT

**Status: not done yet.** The columns are empty until I have run each prompt myself.

- Server and version: _(fill in)_ · Date: _(fill in)_
- Use a **test** company with fresh sample data in each client, signed in as a manager.
- Do prompts 16 to 18 with real order numbers: approve and receive an order you just created, and cancel another one. Write the numbers you used.

How to mark each one:
- **✓** the expected tool ran (and its screen appeared).
- **L ✓** it looked something up first, then did the right thing in the same turn.
- **✗** the wrong tool, no action, or no screen. Say what happened.

| # | Prompt | Expected | Claude | ChatGPT |
| --- | --- | --- | --- | --- |
| 1 | What do we have in stock? | `list_stock` + stock-table screen | | |
| 2 | What's running low? | `list_stock` + stock-table screen | | |
| 3 | How many bottles of cooking oil are left? | `get_product` | | |
| 4 | Show me everything about OIL-1L. | `get_product` | | |
| 5 | We sold 12 bags of basmati rice today. | `record_stock_movement` | | |
| 6 | I counted 48 packs of black tea on the shelf. | `record_stock_movement` | | |
| 7 | Two bottles of dish soap were damaged, take them off. | `record_stock_movement` | | |
| 8 | What should we reorder? | `open_reorder_form` + reorder-form screen | | |
| 9 | Let's restock this week. | `open_reorder_form` + reorder-form screen | | |
| 10 | Order 120 cooking oil from Karachi Foods Wholesale. | `create_purchase_order` + po-card screen | | |
| 11 | Start a purchase order: add 30 bags of rice. | `add_to_po_draft` | | |
| 12 | What's in my purchase order draft? | `view_po_draft` | | |
| 13 | Submit my draft order. | `submit_po_draft` + po-card screen | | |
| 14 | Which purchase orders are open? | `list_purchase_orders` | | |
| 15 | Show me PO 5001. | `get_purchase_order` + po-card screen | | |
| 16 | Approve purchase order 5002. | `approve_purchase_order` | | |
| 17 | The delivery for PO 5002 just arrived. | `receive_purchase_order` | | |
| 18 | Cancel PO 5003, we ordered it by mistake. | `cancel_purchase_order` | | |
| 19 | How is our stock doing overall? | `show_inventory_dashboard` + dashboard screen | | |
| 20 | Who are our suppliers and what are their terms? | `list_suppliers` | | |
| 21 | Add a new product: SUGAR-1KG, Sugar 1kg, reorder at 10, order 30, cost 150, from Punjab Grain Traders. | `save_product` | | |
| 22 | Add a supplier called Lahore Plastics with a 4-day lead time. | `save_supplier` | | |
| 23 | Who works in our company? | `list_company_members` | | |
| 24 | Invite ali@example.com to our company as staff. | `invite_member` | | |
| 25 | Show me who did what today. | `list_audit_log` | | |

**Totals:** Claude _ / 25 · ChatGPT _ / 25
