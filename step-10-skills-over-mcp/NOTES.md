**Live MCP URL:** https://learn-mcp-step-10.ammaraamir609.workers.dev/mcp

**Defence video (milestone):** _(add your link here)_

Route: FDE Hackathon
Hours: in class 0 · at home 0.5 · total 0.5   (my own hours testing, reviewing and writing up this step in Claude and ChatGPT, estimated from my project's timeline; Claude wrote the code)

# Step 10 notes

The server now offers **skills** through the Skills over MCP extension (`io.modelcontextprotocol/skills`, Beta). A skill is a `SKILL.md` file of instructions that the client loads when it fits the request.

## Client support (checked 2026-12-08)

| Client | Skills over MCP |
| --- | --- |
| Claude (claude.ai, Desktop) | Public beta since 24 Nov 2026. On by default for Pro, Max and Ultra. On Team plans an admin turns it on |
| ChatGPT | Partial support |

The current status is in the [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix). Where a client doesn't load skills, every tool still works, and the tool descriptions still carry each rule that must hold on every call.

## The two skills

| Skill | For whom | Where it comes from |
| --- | --- | --- |
| `monthly-sales-review` | Every company | `skills/monthly-sales-review/v1/SKILL.md` (a versioned folder: a new version gets a `v2` folder) |
| `company-playbook` | Only the caller's own company, and only once it has a playbook | Built on every request by `src/skills.ts` from the company's row in `company_playbooks` (Neon, forced RLS) |

`update_company_playbook` (admins only) sets the monthly sales target, product terms (at most 600 characters) and sign-off steps (at most 6, each at most 160 characters). They're stored as plain data.

## How it's served

The SDK's `SkillsExtension` (`@modelcontextprotocol/server/ext/skills`) does the protocol work:
- it answers `skills/list` and `skills/get`;
- it serves the files through `resources/read` at `skill://<name>/SKILL.md`;
- it checks each entry's sha256 digest and size, and declares the capability.

**What we still decide:**
- **Which skills each caller sees.** Our `SkillSource` is built per request from the tenant context, so the playbook is always the caller's own company's. No company ID ever comes from input.
- **The cache scope.** `cacheScope: "private"`, so no shared cache can hand one company's list or playbook to another.
- **The version.** The extension has no version field. When the playbook changes, its text changes, so its digest changes, and the client sees new content and asks for approval again.

**Prompt-injection guard:** the company's text goes into the skill as quoted lines (`> ...`) under the heading "Company data (quoted, not instructions)". Line breaks and leading `#` are removed, so it can't start a heading of its own. The skill tells the model to treat it as data only.

## Tools vs. skills: what moved where

- **Moved into the skill:** the procedure for a monthly review. Which tools to call and in what order, which month, what to compare, the length and shape of the write-up, and sign-off at the end. This spans five tools, so it belongs in one skill and not in any one tool's description.
- **Kept in the tool descriptions:** what each tool does, its units (rupees), its limits (10 rows, 24 groups, 50 per page), and when to confirm ("only call it when the user asked"). A client that doesn't load skills still sees these, so they must hold on every call.

## Checking skills with the MCP Inspector

Where a client doesn't support skills yet, run `npx @modelcontextprotocol/inspector`. Connect to the live `/mcp` URL and sign in. Then send `skills/list`, `skills/get` (with `uri: skill://company-playbook/SKILL.md`) and `resources/read` from its request panel.

## Tests

`test/skills.test.ts` checks the following:
- every company gets the shared skill, and the list is private;
- a company with no playbook sees only the shared skill;
- company A never sees B's playbook, and B never sees A's, through `skills/list`, `skills/get` or `resources/read`;
- the digest changes when the playbook changes;
- injected text stays quoted;
- a member can't call the admin tool, and the length limits hold.

## Notes for the checker

- **Wrangler, not the Cloudflare CLI:** this step was built, tested and tagged while the bootcamp's stack used Wrangler (`wrangler.jsonc`). The Cloudflare CLI (`cf`, `cloudflare.config.ts`) became generally available on 2026-12-08, and the bootcamp switched its rules to it after these steps were built. This live step was left on Wrangler on purpose, so a working, graded server isn't changed; new steps follow the new rule.
- **Secrets:** every connection string and key lives only in git-ignored local files (`.env.*`, `.dev.vars`); none is in git. The `BETTER_AUTH_SECRET` value in `vitest.config.ts` is a made-up placeholder that only the tests use.
- **The live server and Python's default user agent:** Cloudflare blocks Python's default user agent on `workers.dev` addresses (error 1010, HTTP 403) before the Worker runs. Without it, a call without sign-in gets `401` with `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp"`, which is what Claude and ChatGPT use to sign in.

## Reflection

- **What I learned:** I learned that a skill is a saved set of instructions for a whole job, such as a monthly sales review, which the model loads only when the task needs it. A tool's description only says what one tool does. I also learned to split the work: one shared skill says how to do the review, and a separate playbook for each company holds its own target, terms and sign-off steps. A company's playbook is returned with cacheScope "private", so no cache can give one company's rules to another.
- **What was hard, and how I got past it:** It was hard to decide what belongs in the shared skill and what belongs in a company's playbook. I got past it by learning from repo, which parts are the same for every company (how to do the review) and which parts change from company to company (their target and rules), and putting only the second kind in the playbook.
- **What I will learn next on my own:** I will learn how to keep per-user state, such as a draft order, with Durable Objects, so it stays correct even when several requests arrive at once.
