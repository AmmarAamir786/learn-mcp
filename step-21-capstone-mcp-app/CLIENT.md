# Client record: Al-Makah Traders

> **How this was made:** Al-Makah Traders is a real wholesale business in Rawat, Islamabad. I got the meeting through a personal contact. I met the owner, Mr Aamir Saeed, on 23 December 2026, interviewed him and showed him the app. I was not allowed to record, so the answers below are **my summary of what he said, from my notes**. They are not his exact words. He agreed that anything already public about the business can be mentioned. I have kept out the staff and the suppliers, because he did not share them. I prepared my questions beforehand with AI help; they are the headings in section 2.

## 1. The client

| | |
|---|---|
| Business | Al-Makah Traders, wholesaler of groceries and household goods, Rawat, Islamabad |
| Customers | 120+ shops that their goods go to (no restaurants) |
| Owner | Mr Aamir Saeed, who decides and approves every purchase |
| Staff | Not disclosed |
| Suppliers | Not disclosed |

## 2. Interview (summary of his answers, not exact quotes)

**1. Tell me about your business.**
They are wholesalers of groceries and household goods: rice, flour, lentils, oil, tea, spices, soap and similar items. A small number of products move fast. Their goods go to more than 120 shops.

**2. How do you know how much of each product you have?**
Stock is counted by hand from time to time and written on paper. Between counts, the owner is guessing. When something runs low, staff tell him on WhatsApp, often by voice note, and he may only hear it later.

**3. When did you last run out of something?**
They have run out of a fast-moving item in a busy week. Shops went to someone else for a few days. He has never worked out what it cost him.

**4. Have you ordered too much, or the same thing twice?**
Yes. Two people phoned the supplier for the same item, and each thought the other had not. Nothing was written down, a double delivery came, and money was stuck in the godown (warehouse).

**5. Who decides what to order, and who places the order?**
He decides, and nothing is bought without him. But whoever is free makes the phone call, and that is how double orders happen.

**6. How do you know when a delivery is late?**
Usually when a customer asks for it and it isn't there. Nobody writes down the date it should arrive.

**7. Who would use the app every day? What do they use now?**
The person who looks after the stock, every day. He would check in the morning and when something needs his approval. They all use WhatsApp. They don't use ChatGPT or Claude and had only heard of them.

**8. What must never happen?**
An order must never go to a supplier without his yes. The stock count must never change without a record of who changed it.

**9. What would make you stop using it after a week?**
If the number in the app is not the number on the shelf, he goes back to paper. He would also stop if it takes longer than sending a WhatsApp voice note.

**10. What would one fewer stock-out a month be worth?**
He doesn't know the figure. He wants to see it work for a month first.

**How the meeting went:** he was short with me and quite blunt. He wanted to see what was in it for him, not hear about the technology. I take that as a fair test: a busy owner will only adopt something that saves him time from the first week.

## 3. What the client needs

| Problem | What the app must do |
|---|---|
| Stock is only known after a hand count | Show current stock at any time and record sales as they happen |
| Low stock goes unnoticed | Flag items below their reorder level |
| The same item was ordered twice | Keep one list of open orders that everyone can see |
| Phone orders are not written down | Record each order with its supplier, items and expected date |
| The owner must approve purchases | Let only the owner approve |
| Wrong numbers would end his trust | Keep a history of who changed what |

**Adoption risk:** the team uses WhatsApp, not Claude or ChatGPT, so the stock keeper's first week needs hands-on help. He also asked about WhatsApp directly (see section 4).

### Proposal

**What I will deliver:** Stockroom Inventory, connected to Claude or ChatGPT, for Al-Makah Traders.

**In scope:**
- Current stock for every product, from recorded sales, adjustments, counts and deliveries.
- A "running low" list and dashboard, based on each product's reorder level.
- Purchase orders with the supplier, items and expected arrival date, one shared list of open orders, and a warning before ordering the same product twice.
- Only the owner (manager) can approve or cancel an order. Staff can record stock and create orders.
- Deliveries received once, raising stock by exactly the ordered amount.
- A history of who changed what and when.
- Set-up: importing his products and suppliers, connecting the app, and hands-on help for the stock keeper in the first week.

**Out of scope (for now):**
- WhatsApp automation. He asked for it, but it is a separate project to quote later.
- Emailing purchase orders to suppliers.
- Accounting, invoices, payments and customer orders.
- Company single sign-on and a dedicated database.

**How we will know it works:** the acceptance tests in section 5, run on the app before he pays. The price is in section 6.

## 4. Demo feedback

- **Date, and who attended:** 23 December 2026, Mr Aamir Saeed (owner).
- **How the demo was run:** I guided him, and he typed the prompts himself in claude.ai, on the app's sample data, not his real stock.
- **What he liked:** he was impressed by the technology, because all of it was new to him.
- **What confused him:** most of it, because chatting with an AI app was new to him and his team.
- **What he asked for:** to help automate their WhatsApp.

## 5. Acceptance tests

I asked: *"What would you need to see to say yes and pay for this?"* The left column is my summary of what he asked for. The "Pass when" column is the measurable check I wrote from it, on the app's sample data.

| # | What the owner asked for | Pass when | Result |
|---|---|---|---|
| 1 | A sale recorded in the app takes exactly that much off the stock | Selling 4 bags of rice takes rice from 10 bags to exactly 6 | Passed on staging and production (23 Dec), and in claude.ai on staging on 24 Dec (10 to 6) |
| 2 | Nobody can sell what isn't in stock | With 10 bags in stock, a sale of 11 is not recorded and rice stays at 10 | Passed on staging and production (refused, rice stayed at 10) |
| 3 | Show everything that is low, and only that | On the untouched sample data, the low list is exactly 4 items: cooking oil, rice, dish soap, chilli powder | Passed on staging and production (23 Dec), and in claude.ai on staging on 24 Dec (exactly those 4) |
| 4 | Nothing is ordered without his yes | A stock keeper's attempt to approve is refused, and 0 orders change status | Passed on staging and production (refused, 0 changed) |
| 5 | When the delivery comes, the stock goes up by itself, once | Each item rises by exactly the ordered quantity; receiving the same order again adds 0 | Passed on staging and production (rice 10 to 70, second receive refused) |
| 6 | No double orders again | With 1 rice order open, asking to order rice again shows that order before a second is created | Passed in Claude on 23 Dec with Garam Masala: refused and showed PO #5008; created PO #5009 only after "yes" (`verification/client-tests-6-7.png`). Also passed on staging and production, and in claude.ai on staging (24 Dec) |
| 7 | Know what day an order should arrive | An order shows an expected date based on that supplier's delivery days | Passed in Claude on 23 Dec: PO #5008 to Karachi Foods, expected 2026-12-26 (`verification/client-tests-6-7.png`). Also passed on staging and production |
| 8 | See who changed the count | After 1 stock change, the history shows 1 new entry with the person, product, quantity and time | Failed on production at first (no person or time); fixed, then passed on staging and production |

Each test starts from fresh sample data. I worked out the expected answers myself from the sample data, in [verification/oracle.md](verification/oracle.md). Tests 6 and 7 were not in the app when I met him. I added them afterwards (no double orders, and an expected arrival date).

## 6. Price conversation

**Suggested price:** Rs 9,900 a month, plus Rs 25,000 one-time set-up.

**Reaction (summary):** he said he could think about the monthly price. He did not want to pay the set-up fee before seeing it work in his own shop. He said the plan was sized for a bigger team than his.

**Conclusion:** he will think about it. He has not said yes or no to either price.

**Agreed:** nothing yet.
