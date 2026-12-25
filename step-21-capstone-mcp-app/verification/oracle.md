# Oracle: the client's 8 acceptance tests (Step 21)

The cases are Mr Aamir Saeed's acceptance tests from [CLIENT.md](../CLIENT.md), section 5. I worked out every expected answer myself, from the sample data, before running anything. I didn't use the server's code.

**The sample data each fresh company starts with:**
- On hand = opening count − sold this month + anything delivered.
- One old order of 24 Black Tea was already delivered.
- Delivery days: Karachi Foods 3, Punjab Grain Traders 5, Clean Home Supplies 7.
- A product is low when on hand is below its reorder level.
  - *Note added after the runs:* the app also counts a product sitting exactly at its level as low ("reorder when stock falls to this"). No sample product sits exactly at its level, so the expected answers below are the same either way.

| Product | On hand | Level | Low? |
|---|---|---|---|
| Basmati Rice | 10 (80 − 70) | 20 | Yes |
| Wheat Flour | 20 | 15 | No |
| Red Lentils | 40 | 25 | No |
| Cooking Oil | 25 | 40 | Yes |
| Olive Oil | 22 | 10 | No |
| Black Tea | 64 (includes the 24 delivered) | 20 | No |
| Red Chilli Powder | 26 | 30 | Yes |
| Garam Masala | 60 | 30 | No |
| Dish Soap | 9 | 15 | Yes |
| Bleach | 25 | 10 | No |

## My expected answers

1. Rice on hand is 10 (80 − 70). After a stock keeper records "sold 4 bags of rice", it should be 6.
2. The sale is refused with a clear message that only 10 are in stock, and rice stays at 10.
3. 4 products are low: Basmati Rice (10, level 20), Cooking Oil (25, level 40), Red Chilli Powder (26, level 30) and Dish Soap (9, level 15).
4. The staff member is refused because they aren't allowed to approve, and 0 orders change status.
5. Rice goes from 10 to 70. Receiving the same delivery again changes it by 0.
6. The app should say there is already an open rice order, show it, and not create a second one without clear confirmation.
7. The expected date is 28 December (23 December + 5 days).
8. There should be 1 new entry, saying who made the change, what they did, which product and how much, and when.

**Match rule:** numbers must be exactly equal. A refusal counts only if nothing changed afterwards. The product names must be the same.
