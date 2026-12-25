**Live MCP URL:** https://learn-mcp-step-02.ammaraamir609.workers.dev/mcp

Route: FDE Hackathon
Hours: in class 0 · at home 1 · total 1   (my own hours building, testing and writing up this step, estimated from my project's timeline)

# Step 02 notes

A remote MCP server where sales reps save notes about their customers. It has four tools: `list_notes`, `get_note`, `create_note` and `delete_note`.

The notes are stored in Workers KV, in a namespace created with `npx wrangler kv namespace create learn-mcp-step-02-notes`. There is no sign-in until Step 04, so only made-up notes belong here.

`COMPARISON.md` compares a badly designed tool with a good one.

## Notes for the checker

- **Wrangler, not the Cloudflare CLI:** this step was built, tested and tagged while the bootcamp's stack used Wrangler (`wrangler.jsonc`). The Cloudflare CLI (`cf`, `cloudflare.config.ts`) became generally available on 2026-12-08, and the bootcamp switched its rules to it after this step was built. The live step was left on Wrangler on purpose, so a working, graded server isn't changed.
- **The live server and Python's default user agent:** Cloudflare blocks Python's default user agent on `workers.dev` addresses (error 1010, HTTP 403) before the Worker runs. A normal client, such as Claude, ChatGPT or curl, gets the server's tool list.

## Reflection

- **What I learned:** I learned that the model chooses a tool using only its name, description and inputs, never the code. A clear tool like create_note says what it does, limits its inputs and gives a useful error, while a vague one like "process" leaves the model guessing.
- **What was hard, and how I got past it:** Writing a clear tool description and tight inputs was hard, because the model only sees the name, description and inputs. I compared my create_note tool with a vague "process" tool to see the difference.
- **What I will learn next on my own:** I will learn the difference between tools, resources and prompts in MCP, and when to use each one.
