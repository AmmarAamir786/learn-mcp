**Live MCP URL:** https://learn-mcp-step-01.ammaraamir609.workers.dev/mcp

# Step 01 notes

A small remote MCP server with two tools:

- `greet` says hello to a name.
- `get_time` gives the current time in a timezone.

## Commands

Run these inside `step-01-hello-world/`.

| Command | What it does |
| --- | --- |
| `npm install` | Downloads the packages |
| `npm run dev` | Runs the server on this computer, at `http://localhost:8787/mcp` |
| `npm run typecheck` | Checks the code for mistakes |
| `npm test` | Runs the tests |
| `npm run deploy` | Puts the server online |

To try the tools by hand, run `npm run dev`, then run `npx @modelcontextprotocol/inspector` in a second terminal. Connect to `http://localhost:8787/mcp` with Streamable HTTP.

## Why a new server is built for every request

Claude tried sharing one server between all requests. The tests still passed, because `greet` finishes instantly. When Claude made `greet` slower, so that requests overlapped, the server returned errors. Building a new one each time avoids this.

## Reflection

- **What I learned:** I learned how to build a small remote MCP server with two tools, greet and get_time, deploy it to Cloudflare Workers and connect it to Claude and ChatGPT. Each request gets its own new server, so requests don't interfere with each other.
- **What was hard, and how I got past it:** Understanding why the server must be created for every request was hard. I got past it by reading why one shared server gave errors when requests overlapped, and asking Claude to explain it with a simple example.
- **What I will learn next on my own:** I will learn how to write good tool descriptions and input schemas, so the model picks the right tool and sends valid input.
