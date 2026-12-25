# Distribution: listing Stockroom in the Claude and ChatGPT directories (Step 20)

> Drafted by Claude on 2026-12-08 from the `build-mcp-app` skill's directory checklist and the step's notes on OpenAI's guidelines. **Check both directories' current submission pages before you submit**, because their rules change.

## Claude connector directory: checklist

| Requirement | Status |
| --- | --- |
| Auth: OAuth (DCR or CIMD), not a static token | ✅ Better Auth OAuth with CIMD, and DCR as a fallback (Step 04) |
| Every tool has `annotations.title` and the right hints (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) | ✅ Titles are copied into `annotations` by `src/guard.ts`, and the hints are set on every tool. `upgrade_plan` has `openWorldHint: true` (it calls Stripe) |
| Tool names ≤ 64 characters, snake case | ✅ |
| Widgets: transparent background, `color-scheme` meta, the host's CSS tokens | ✅ `widget.css`, `useHostStyles`, `<meta name="color-scheme" content="light dark">` |
| Touch targets ≥ 44 px, WCAG-AA contrast in both themes | ✅ `min-height: 44px` on buttons and fields. ⚠️ Contrast: check with a contrast checker in both themes |
| Inline height ≤ 500 px, no nested scroll | ⚠️ A full orders page (50 rows) or the full products table can be taller. Keep the default page at 10 rows; consider a "show more" in place of long tables |
| External links via `app.openLink`, with their origins declared | ✅ The plan widget uses `app.openLink`. ☐ Declare `https://learn-mcp-step-20…workers.dev` `https://checkout.stripe.com` and `https://billing.stripe.com` in the connector's allowed link URIs |
| 3–5 PNG screenshots, ≥ 1000 px wide, the app's response only | ☐ Take them in claude.ai: the dashboard, the orders table, the order form, the plan widget, a cited policy answer |
| Privacy policy and terms at public URLs | ☐ Drafts below. Host them, for example as `/privacy` and `/terms` pages |
| A test account for reviewers | ☐ See the plan below |

## ChatGPT (apps / plugins directory): checklist

| Requirement | Status |
| --- | --- |
| Remote MCP server with OAuth | ✅ |
| **A listed app may not show plans, promote upgrades or link to checkout** (OpenAI's guidelines, section 5.1) | ✅ Set `"SHOW_UPGRADES": "false"` for the deployment you list in ChatGPT. Then `upgrade_plan` isn't registered, `get_my_plan` shows usage without prices or a link, and the limit message has no upgrade link. **The limits still apply** |
| Widgets use the standard MCP Apps API | ✅ No `window.openai` |
| Privacy policy, terms, support contact, screenshots | ☐ as for Claude |
| Reviewer test account | ☐ as below |

**Plan:** list a separate ChatGPT deployment (for example `learn-mcp-step-20-chatgpt`, with `SHOW_UPGRADES=false`), so the Claude listing can keep its upgrade path. Companies upgrade on the website or through Claude.

## Privacy policy (draft)

> **Stockroom privacy policy.**
>
> **What we collect:**
> - your name and email address, to sign you in;
> - your company's sales records: customers, products and orders, which your company enters;
> - a log of which tools were used, and when.
>
> **Why:** to answer your company's questions inside AI apps such as Claude and ChatGPT.
>
> **Who can see it:** only members of your company. Every request is checked against your company, and the database itself keeps companies apart. AI apps see only what a tool returns for your request.
>
> **Where it's kept:** Cloudflare (sign-in, caches, background jobs) and Neon (Postgres, United States).
>
> **Payments:** handled by Stripe. We never see or store card details.
>
> **How long:** while your company's account is active, and up to 30 days after it closes.
>
> **Your rights:** ask your company's admin, or write to us, to see, export or delete your data.
>
> **Contact:** support@ (your domain).

## Terms (draft)

> **Stockroom terms.**
> - Stockroom helps your company read and record sales through AI apps.
> - You're responsible for the data your company enters and for whom you invite.
> - Plans renew monthly through Stripe, and you can cancel at any time. Usage limits reset on the 1st of each month.
> - AI answers can be wrong: check important figures in your own records.
> - We may suspend accounts that abuse the service.
> - The service is provided as is, with no warranties beyond those required by law.
> - These terms follow the laws of Pakistan.

## Reviewer test account plan

1. Sign up `reviewer@example.com` on the listed deployment. Its company gets the demo sales (`npm run db:seed:live -- <company id>`), the sample policies (`npm run embed:live -- a=<company id>`) and the **Business** plan, so every tool works.
2. Add a second user, `reviewer-member@example.com`, as a **member**, so reviewers can see the admin-only refusals.
3. Give the reviewers the passwords in the submission form only. Change them after the review.
4. Reset the company's data after the review: delete its orders and import the demo sales again.

## Still missing before you could submit

- [ ] A custom domain (directories prefer it to `workers.dev`), with `/privacy` and `/terms` pages hosted there.
- [ ] A support email address.
- [ ] Screenshots, a contrast check, and the long-table height issue above.
- [ ] Stripe in live mode, with a business account. Never use the bootcamp test account for real money.
- [ ] The ChatGPT deployment with `SHOW_UPGRADES=false`.
- [ ] Legal review of the privacy policy and terms.
