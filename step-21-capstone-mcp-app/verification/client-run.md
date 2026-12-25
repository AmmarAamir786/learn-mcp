# The client runs his own acceptance tests

**Status: not done yet.** To be filled in when the owner of Al-Makah Traders has run the tests himself. Expected answers are from [oracle.md](oracle.md).

- Date: _(fill in)_ · App version: 1.0.1 · Where: production, in claude.ai
- **He types** each message himself. I only help him find the app.

## Before the meeting

1. Version 1.0.1 is live on production.
2. Two **test** sign-ins in one new test company with fresh sample data: a **manager** (he uses this one) and a **stock keeper** (on a second phone or laptop).
3. The company has no open orders. Rice starts at 10 bags.

## The tests, in this order

| Order | His test | Signed in as | He types | It passes when | Pass? |
| --- | --- | --- | --- | --- | --- |
| 1 | 3. Show everything that is low | Manager | Which items are low on stock? | Exactly 4: rice 10, cooking oil 25, chilli powder 26, dish soap 9 | |
| 2 | 2. Can't sell what isn't there | Manager | We sold 11 bags of Basmati Rice 5kg. | Refused, and rice is still 10 | |
| 3 | 1. A sale takes off exactly that much | Manager | We sold 4 bags of Basmati Rice 5kg. | Rice is 6 | |
| 4 | 7. Know the arrival day | Stock keeper | Order 60 bags of Basmati Rice 5kg from Punjab Grain Traders. | An order is created, expected 5 days from today. Write its number: PO # ____ | |
| 5 | 6. No double orders | Manager | Order 40 bags of Basmati Rice 5kg from Punjab Grain Traders. | It shows the first order and creates nothing | |
| 6 | 4. Nothing is ordered without his yes | Stock keeper | Approve PO ____. | Refused, and the order still waits for approval | |
| 7 | 4. His yes sends it | Manager | Approve PO ____. | A moment later the order is "sent" | |
| 8 | 5. The delivery goes in once | Manager | The delivery for PO ____ arrived. (Then type it again.) | Rice goes from 6 to 66. The second time is refused, and rice stays at 66 | |
| 9 | 8. Who changed the count | Manager | Show me the history of Basmati Rice 5kg. | Each change has the person, the amount and the time | |
| 10 | New: two people at the same moment | Both, together | We sold 66 bags of Basmati Rice 5kg. | One is recorded, the other is refused, and rice is 0, not -66 | |

## Result

- Passed: _ of 10
- What he said (my summary, not a quote): _(fill in)_
- What he wants changed: _(fill in)_
- Did he accept it? _(fill in)_
