# Stockroom Inventory: threat model

## Assets

- Each company's stock, costs, suppliers (and their terms), purchase orders and the audit log, in Neon.
- Who belongs to which company, and their role (manager or staff), in D1.
- Sign-in tokens and secrets (`BETTER_AUTH_SECRET`, `REQUEST_STATE_KEY`, the `stockroom_app` password).

## Attackers and ways in

| Attacker | Way in |
| --- | --- |
| Another company's user | Any tool, with a valid token for their own company |
| Staff trying manager actions | Approving or cancelling orders, changing products or suppliers |
| A supplier, or anyone who writes text the model reads | Supplier terms, stock and order notes (prompt injection) |
| A removed or demoted user | A token that hasn't expired yet; an approval sent before a demotion |
| A malicious client | Forged arguments, extra fields, forged `requestState`, huge inputs, bursts of calls |

## Risks, ranked: fix and test

| # | Risk | Fix | Test |
| --- | --- | --- | --- |
| 1 | Cross-company access | The company comes only from the token. Forced row-level security on all 7 tables, `forTenant` for every query, `org_id = $1` in every query, and tenant-built Durable Object names | `test/isolation.test.ts` (data matrix, no-company check, query check, tool sweep), `test/purchase-orders.test.ts` (separate drafts) |
| 2 | Token misuse | The signature (Better Auth), then issuer, audience and expiry (`checkClaims`) | `test/hardening.test.ts` |
| 3 | Staff doing manager actions | The role is read from the database on every request; manager-only tools check it | `test/inventory.test.ts`, `test/purchase-orders.test.ts` (403s) |
| 4 | A demoted manager's approval | The Workflow re-checks the approver's role right before approving | `purchase-orders.test.ts`: "an approval from someone who is no longer a manager" |
| 5 | Destructive actions without consent | Cancelling a PO: the manager types the PO number. Clearing a draft: type CLEAR. Removing a member: type their email. HMAC-sealed `requestState`, bound to company and user, with a two-call fallback | `purchase-orders.test.ts` (cancel) |
| 6 | Prompt injection in supplier terms and notes | Tools never act on text they read. Read results end with an "untrusted data" note. Widgets escape text (React) | `hardening.test.ts`: injected terms and notes cause no write |
| 7 | Bad or huge input | Zod schemas (SKU format, quantity ranges, lengths, enums), database CHECKs, and no stock below zero | `inventory.test.ts`: invalid input refused, stock can't go negative |
| 8 | Secrets leaking | Secrets only in Wrangler secrets and git-ignored files. Logs keep only names, codes and IDs | `hardening.test.ts` |
| 9 | Bursts of writes | 20 writes per user per minute (`UserState` Durable Object) | `hardening.test.ts` |
| 10 | No trail | Append-only `audit_log` (user, tool, time, outcome) | `hardening.test.ts` |

## Known limits

- Purchase orders are marked "sent" but not emailed to the supplier yet.
- There are no per-tool OAuth scopes: the database role decides.
