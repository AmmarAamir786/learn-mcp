**Live MCP URL:** https://learn-mcp-step-11.ammaraamir609.workers.dev/mcp

Route: FDE Hackathon
Hours: in class 0 · at home 1 · total 1   (my own hours testing, reviewing and writing up this step in Claude and ChatGPT, estimated from my project's timeline; Claude wrote the code)

# Step 11 notes

Each signed-in user now has their own small, strongly consistent state in a **Durable Object**. It holds a draft order that's built up over several messages, and a rate limit on changes.

## Durable Objects in plain words

- **What it is:** a tiny server with its own storage. Cloudflare runs exactly one copy of each named object, anywhere in the world, and it handles one request at a time.
- **Naming:** you get an object by its name. The same name always reaches the same object.
- **Storage:** SQLite inside the object. It survives restarts, and reads and writes are instant.
- **Consistency:** one request at a time, so two simultaneous calls can never both read "19 calls so far" and both go through.
- **Alarms:** an object can ask to be woken at a set time, even if no request comes.
- **When no requests arrive:** Cloudflare removes the object from memory (it "hibernates"). Its storage stays. The next request, or the alarm, loads it again. While it sleeps it costs nothing.

## What's new

| Part | File |
| --- | --- |
| `UserState` Durable Object: the draft, a sliding-window rate limit, and an alarm that clears a draft idle for 24 hours | `src/user-state.ts` |
| `add_to_draft`, `view_draft`, `clear_draft`, `submit_draft`, and the rate limit on every write tool | `src/draft.ts` |
| `createOrder()`, shared by `create_order` and `submit_draft` (the same checks, the same transaction) | `src/sales.ts` |
| Binding and SQLite migration | `wrangler.jsonc` (`durable_objects`, `migrations`) |

## Design decisions

- **Name:** `org:<orgId>:user:<userId>`, from `tenantObjectName(ctx)`, using the verified token only. A name from tool input would let anyone reach anyone's draft. The company is in the name, so the same user ID in two companies gets two objects (a test checks this).
- **The /mcp handler stays stateless.** `createMcpHandler` builds a new server for every request. The old `McpAgent` pattern made one Durable Object per MCP *session* and kept the whole server inside it. The 2026-07-28 spec removed protocol sessions. Our state is per *user and company*, so it doesn't matter which request or client it comes from: Claude and ChatGPT share the same draft.
- **submit_draft** clears the draft only after the order is saved, and only if the draft is still the version that was submitted. So a line added in the meantime is never lost.
- **Rate limit:** at most 20 write-tool calls per user per minute, over a sliding window. It's checked in one place (`limitWrites`) for every tool marked `readOnlyHint: false`, so a new write tool can't forget it. When the limit is reached, the reply is `429 Too many changes ... Wait N seconds`, and nothing is changed.

## Tests

`test/draft.test.ts` checks the following:
- building a draft and submitting it;
- refusals keep the draft;
- the same user ID in two companies gets two objects;
- 25 truly simultaneous write calls give exactly 20 allowed and 5 refused;
- the alarm clears only a draft that has been idle for a day.

## In the Cloudflare dashboard

Open **Workers & Pages → learn-mcp-step-11 → Durable Objects**. You can see the `UserState` class, its objects and their storage.

## A free-plan limit, and what I did about it

Cloudflare's free plan allows at most **10 Hyperdrive configs per account**, and Steps 06 to 10 already use 9 of them (Steps 07–10 use 2 each).
- So on the live server, the `HYPERDRIVE_ENTERPRISE` binding points at the same config as `HYPERDRIVE`. No live company is on the dedicated tier from this step on.
- The dedicated tier still works and is still tested: the tests use two separate databases, and Steps 07–10's live servers show it.
- With Workers Paid (25 configs), the enterprise binding would get its own config again.

## Notes for the checker

- **Wrangler, not the Cloudflare CLI:** this step was built, tested and tagged while the bootcamp's stack used Wrangler (`wrangler.jsonc`). The Cloudflare CLI (`cf`, `cloudflare.config.ts`) became generally available on 2026-12-08, and the bootcamp switched its rules to it after these steps were built. This live step was left on Wrangler on purpose, so a working, graded server isn't changed; new steps follow the new rule.
- **Secrets:** every connection string and key lives only in git-ignored local files (`.env.*`, `.dev.vars`); none is in git. The `BETTER_AUTH_SECRET` value in `vitest.config.ts` is a made-up placeholder that only the tests use.
- **The live server and Python's default user agent:** Cloudflare blocks Python's default user agent on `workers.dev` addresses (error 1010, HTTP 403) before the Worker runs. Without it, a call without sign-in gets `401` with `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp"`, which is what Claude and ChatGPT use to sign in.

## Reflection

- **What I learned:** I learned how to keep per-user state in a Durable Object. Its name is built from the verified company and user in the token, never from tool input, so people only reach their own draft. The object handles one request at a time, so edits don't overwrite each other, and it also holds the rate limit (20 changes a minute), because the Worker has no memory shared between requests. A draft order is added to, viewed and then submitted as one order.
- **What was hard, and how I got past it:** ChatGPT found a gap in my draft tools. Its "Add 2 cooking oil" started a new draft with no customer, and submitting failed with "the draft has no customer". My error said to use add_to_draft, but that tool also needed a product, so there was no way to set only the customer. The server stayed correct and saved no bad order. I fixed it by letting add_to_draft set just the customer, added a test and redeployed. ChatGPT still refused because it keeps the tool list it saved when I first connected, so after changing a tool the app has to be refreshed before the change shows up.
- **What I will learn next on my own:** I will learn how to do slow, bulk work in the background with Queues, so a big import doesn't run inside a single tool call.
