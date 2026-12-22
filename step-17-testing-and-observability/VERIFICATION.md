# Verification: Step 17, 22 December 2026, the commit this file is in

Four levels of verification, as in [Agentic Application Verification](../docs/agentic-app-verification.md).

| Level | What ran | Result | Evidence |
| --- | --- | --- | --- |
| 1. Source code | Typecheck (`tsc`), the architecture check (`scripts/check-architecture.sh`, 10 rules in `ARCHITECTURE.md`), review of each change before commit | pass | [CI run](https://github.com/AmmarAamir786/learn-mcp/actions/runs/51001548101) (Step 17 workflow, green) |
| 2. Automated tests | 231 Vitest tests in the Workers runtime, including the cross-tenant suite, plus the retrieval eval; the 30-prompt tool-choice eval (Claude Haiku 5.5 through the Claude API and its MCP connector) and the manual pass in claude.ai and ChatGPT | pass; eval 30/30 and 10/10 live; manual pass Claude 30/30 after one fix, ChatGPT 30/30 | CI run above, `ci-test-report.png`, `evals/automated-results.md`, `evals/results.md` |
| 3. Browser | Claude in Chrome (my own Chrome, signed in to claude.ai by me) on claude.ai with the Step 17 connector, as user 1: the oracle questions; the orders widget rendered for each date question; no console errors from the app | pass | `verification/browser/*.jpg` |
| 4. Domain | 10 oracle cases I worked out myself from rows I exported from Neon, with a match rule decided first (money exact to the cent) | 10 of 10 | `verification/oracle.md` |

**Why Claude in Chrome:** I was already signed in to claude.ai in my own Chrome with my connector, so the agent could drive the real app as a user would, without ever typing a password.

## What failed and what I changed

- **Level 2, manual pass, prompt 16:** Claude picked `answer_business_question` instead of the spreadsheet-comparison tool. Rewording its description didn't help, so I renamed the tool `compare_designs` to `explain_old_spreadsheet`. The eval stayed at 30/30, and Claude then picked it.
- **Level 4, case 10:** my first cross-company case used order #1148, which exists in no company, so "not found" would prove nothing. I changed it to #1147, which exists only in company A.

## What this does not prove

- ChatGPT was not driven at level 3; it was tested by hand in the manual pass.
- Case 10 (another company) ran as a direct MCP call, not in a browser, because the browser was signed in as user 1 only.
- The oracle covers my test company's demo data, not real customer volumes or a busy day.
- The checks ran against the live server once; they say nothing about changes made after this commit.
