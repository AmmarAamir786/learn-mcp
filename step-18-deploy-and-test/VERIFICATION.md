# Verification: Step 18, 22 December 2026, the release in commit 5120efe (production) and the commit this file is in

Four levels of verification, as in [Agentic Application Verification](../docs/agentic-app-verification.md), rerun on **staging** before release.

| Level | What ran | Result | Evidence |
| --- | --- | --- | --- |
| 1. Source code | Typecheck and the architecture check, in the CI/CD pipeline | pass | [CI/CD run](https://github.com/AmmarAamir786/learn-mcp/actions/runs/50997091358), `cicd-run.png` |
| 2. Automated tests | All Vitest tests (including the cross-tenant suite) and the retrieval eval in CI; the pipeline's eval step against staging was skipped because no fresh test token was set (see NOTES.md) | pass | CI/CD run above; `TEST-PLAN.md` results |
| 3. Browser | Claude in Chrome on claude.ai with the staging connector, as user 1: the oracle questions, the orders widget rendered for the date questions; plus the full `TEST-PLAN.md` run by hand in claude.ai and ChatGPT on staging and production | pass | `verification/browser/staging-oracle-run.jpg`, `claude*.png`, `chatgpt*.png` |
| 4. Domain | The 10 oracle cases from Step 17, compared on staging | 9 of 10; case 3 differs because of my own December test orders | `verification/oracle.md` |

## What failed and what I changed

- **Level 4, case 3 (all-time top products):** staging's totals include test orders I created on 18 and 22 December while running the test plan, so they differ from the oracle built on Step 17's data. Nothing in the code changed; the oracle case needs staging's own data (see the to-do in `verification/oracle.md`).
- **Level 2, the eval step in CI/CD:** it needs a fresh test token (they last about an hour), so it is skipped with a notice instead of failing every release.

## What this does not prove

- Production was checked by hand with the test plan, not with the oracle; the oracle ran on staging, as the release checklist asks.
- ChatGPT was not driven by an agent at level 3; it was tested by hand.
- Case 10 (another company) was a direct MCP call, not a browser check.
- Demo data and my test orders only, not real customer volumes.
