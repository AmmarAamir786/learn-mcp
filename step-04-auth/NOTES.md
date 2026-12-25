**Live MCP URL:** https://learn-mcp-step-04.ammaraamir609.workers.dev/mcp

Route: FDE Hackathon
Hours: in class 0 · at home 4.5 · total 4.5   (my own hours building, testing and writing up this step, estimated from my project's timeline)

**Project defence video:** not recorded yet

# Step 04 notes

The customer notes server from Step 03, now behind sign-in. Each person sees only their own notes.

## How a request is checked

1. The app (Claude or ChatGPT) sends a token with every request. Without a valid one, the server replies 401 and says where to sign in.
2. The token says who the person is and which company they chose when they connected.
3. The server looks up the person's role in that company every time. Someone who was removed is refused on their next request.
4. Notes are saved under `org:<company>:user:<person>:note:<id>`, and the tools only look under the caller's own name.

## What we use

| Part | Job |
| --- | --- |
| Better Auth | Accounts, passwords, companies, roles and tokens |
| Cloudflare D1 | Stores the sign-in data |
| Workers KV | Stores the notes |

## How apps introduce themselves

Claude and ChatGPT use a Client ID Metadata Document: their ID is a web address that describes the app. The server only opens such addresses on `claude.ai` and `chatgpt.com`. The older way (Dynamic Client Registration) is kept for other apps.

## Limits to know

- The server doesn't check that people own their email address, so only made-up notes belong here.
- A Cloudflare Worker can't fully control which computer it connects to when it opens an app's address. The short list of trusted sites and refusing redirects reduce that risk.

## Run it on your computer

1. Copy `.dev.vars.example` to `.dev.vars` and replace the secret.
2. `npm install`, then `npm run dev`.

## Notes for the checker

- **Wrangler, not the Cloudflare CLI:** this step was built, tested and tagged while the bootcamp's stack used Wrangler (`wrangler.jsonc`). The Cloudflare CLI (`cf`, `cloudflare.config.ts`) became generally available on 2026-12-08, and the bootcamp switched its rules to it after this step was built. The live step was left on Wrangler on purpose, so a working, graded server isn't changed.
- **The live server and Python's default user agent:** Cloudflare blocks Python's default user agent on `workers.dev` addresses (error 1010, HTTP 403) before the Worker runs. Without it, a call without sign-in gets `401` with `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp"`, which is what Claude and ChatGPT use to sign in.

## Reflection

- **What I learned:** I learned that every request must carry a token that says who I am and which company I chose. The server checks my role each time, and saves notes under my company and user, so others can't see them.
- **What was hard, and how I got past it:** Understanding how sign-in works with Claude and ChatGPT was hard: the token, the company inside it, and the role check on each request. I got past it by following one request step by step and asking Claude to explain each step.
- **What I will learn next on my own:** I will learn the basics of relational databases and SQL, such as tables, keys and joins.
