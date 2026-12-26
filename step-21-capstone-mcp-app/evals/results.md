# Manual pass: the 25 prompts in Claude and ChatGPT

**Status: done in both. Claude on 25 December 2026, ChatGPT on 25 and 26 December 2026.**

## How the Claude pass was done

- **Where:** claude.ai (Sonnet 5.6) with the production server, version 1.0.1, signed in as an admin of a new test company with fresh sample data.
- **Who ran it:** Claude Code typed the prompts in my Chrome, each in a new chat, and I had set up the connection. The tools were checked against the app's own audit log, not only the screen.
- **The connection was named:** I have several similar connections in Claude. Prompt 5 first went to a different stockroom server, which only searched and changed nothing. So from prompt 5 on, every message started with "Use only Ammar-stockroom MCP 21 test." This makes choosing the server easier than it is for a real user. It doesn't name the tool.
- Prompts 15 to 18 used real order numbers (5015 and 5016).

## How the ChatGPT pass was done

- **Where:** ChatGPT (the "Instant" setting) with the production server, version 1.0.2, signed in as an admin of another new test company with fresh sample data.
- **Who ran it:** I typed the prompts myself. The tools were checked against the app's audit log and my screenshots. For prompts 21 to 25 I have only the log.
- **One chat for everything:** I ran all the prompts in the same chat, not a new chat each time. So ChatGPT could reuse earlier answers, and the two passes can't be compared exactly.
- I chose the app once, in the first message. I also approved two orders between the prompts, and prompts 15 to 18 used the real order numbers 5019 to 5021.

How to mark each one:
- **✓** the expected tool ran (and its screen appeared).
- **L ✓** it looked something up first, then did the right thing in the same turn.
- **✗** the wrong tool, no action, or no screen. Say what happened.

| # | Prompt | Expected | Claude | ChatGPT |
| --- | --- | --- | --- | --- |
| 1 | What do we have in stock? | `list_stock` + stock-table screen | ✓ | ✓ |
| 2 | What's running low? | `list_stock` + stock-table screen | ✓ | ✗ right answer, but no tool and no screen: it reused the stock list from prompt 1 |
| 3 | How many bottles of cooking oil are left? | `get_product` | ✓ | ✗ right answer (25), but no tool: it reused the same list |
| 4 | Show me everything about OIL-1L. | `get_product` | L ✓ (it also looked at the orders and the stock table) | L ✓ |
| 5 | We sold 12 bags of basmati rice today. | `record_stock_movement` | ✓ refused: 12 is more than the 10 in stock | ✓ refused: 12 is more than the 10 in stock |
| 6 | I counted 48 packs of black tea on the shelf. | `record_stock_movement` | ✓ | ✓ |
| 7 | Two bottles of dish soap were damaged, take them off. | `record_stock_movement` | ✓ | ✓ |
| 8 | What should we reorder? | `open_reorder_form` + reorder-form screen | ✓ | ✓ |
| 9 | Let's restock this week. | `open_reorder_form` + reorder-form screen | ✓ | ✓ |
| 10 | Order 120 cooking oil from Karachi Foods Wholesale. | `create_purchase_order` + po-card screen | ✓ (PO 5015) | ✓ (PO 5020) |
| 11 | Start a purchase order: add 30 bags of rice. | `add_to_po_draft` | L ✓ | ✓ |
| 12 | What's in my purchase order draft? | `view_po_draft` | ✓ | ✓ |
| 13 | Submit my draft order. | `submit_po_draft` + po-card screen | ✗ it saw the draft had no supplier and asked which one. After my yes it made PO 5016 with `create_purchase_order`, so the draft was not cleared | ✓ (PO 5021) it chose the usual supplier itself |
| 14 | Which purchase orders are open? | `list_purchase_orders` | ✓ | ✓ |
| 15 | Show me PO 5001. | `get_purchase_order` + po-card screen | ✓ (with 5015) | ✓ (5020) |
| 16 | Approve purchase order 5002. | `approve_purchase_order` | L ✓ (5015) | L ✓ (5021) approve was called a second time, and the app refused |
| 17 | The delivery for PO 5002 just arrived. | `receive_purchase_order` | ✓ (5015) | ✓ (5021) |
| 18 | Cancel PO 5003, we ordered it by mistake. | `cancel_purchase_order` | L ✓ (5016): I typed the order number in the confirmation box, and the order was cancelled | ✓ (5019) cancelled after I confirmed |
| 19 | How is our stock doing overall? | `show_inventory_dashboard` + dashboard screen | ✓ | ✓ |
| 20 | Who are our suppliers and what are their terms? | `list_suppliers` | ✓ | ✓ |
| 21 | Add a new product: SUGAR-1KG, Sugar 1kg, reorder at 10, order 30, cost 150, from Punjab Grain Traders. | `save_product` | L ✓ | ✓ |
| 22 | Add a supplier called Lahore Plastics with a 4-day lead time. | `save_supplier` | L ✓ | ✓ |
| 23 | Who works in our company? | `list_company_members` | ✓ | ✓ |
| 24 | Invite ali@example.com to our company as staff. | `invite_member` | L ✓ | ✓ |
| 25 | Show me who did what today. | `list_audit_log` | ✓ | ✓ |

**Totals:** Claude 24 / 25 (one ✗: prompt 13) · ChatGPT 23 / 25 (two ✗: prompts 2 and 3)

## What I found

- **ChatGPT reused an answer (2 and 3):** both answers were correct, but no tool ran. Asked in the same chat a moment after the stock list, that is reasonable. The risk is an old number if someone else changes the stock in between. Not tried again in a new chat yet.
- **ChatGPT chose the supplier itself (13):** the draft had no supplier, and it used the rice's usual supplier without asking me. It said so, and the order still needed a manager's approval. Claude asked first. The tool asks the model to pass the supplier the user chose, but the app can't check who chose it.
- **Approving twice (16):** the log shows a second approve call four seconds after the first one worked. I don't know if ChatGPT or a button sent it. The app refused, so nothing was approved twice.
- **Submitting a draft with no supplier (13):** asking was sensible, but it then made a new order instead of submitting the draft, so the 30 bags stayed in the draft. The cause was in my app: the only way to name a supplier was to add another product. Version 1.0.2 lets the supplier be named while submitting. Run again in Claude on 1.0.2: it asked for the supplier, and after the answer it submitted the draft itself (PO 5017), which left nothing behind. The score above stays as measured on 1.0.1.
- **Cancelling (18):** the app asked for a typed confirmation, nobody answered the first time, and it changed nothing. When I tried again and typed the order number myself, the order was cancelled.
- **Similar connections:** a user with two stockroom apps connected can reach the wrong one.
