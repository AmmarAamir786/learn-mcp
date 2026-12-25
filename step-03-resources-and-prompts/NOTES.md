**Live MCP URL:** https://learn-mcp-step-03.ammaraamir609.workers.dev/mcp

Route: FDE Hackathon
Hours: in class 0 · at home 1 · total 1   (my own hours building, testing and writing up this step, estimated from my project's timeline)

# Step 03 notes

The customer notes server from Step 02, now with resources and a prompt. The notes are kept in their own Workers KV storage. There is no sign-in until Step 04, so only made-up notes belong here.

## Tool, resource or prompt?

| Feature | What it is | Why |
| --- | --- | --- |
| `list_notes`, `get_note` | Tools | The model looks up notes while it answers a question |
| `create_note`, `delete_note` | Tools | They change data, and resources can only be read |
| `note://{id}` | Resource | A person or app chooses a note to attach to a chat |
| `summarize_notes` | Prompt | A person picks the same request again and again |

**Should anything move?** Not now. `get_note` and `note://{id}` return the same text, but both are useful because some apps don't show resources. `summarize_notes` could become a skill in Step 10.

## Why prompts are rarely used today

A prompt only helps if the app shows it in a menu and the person remembers to pick it. A skill (Step 10) is a set of instructions for doing a task.

| | Prompt | Skill |
| --- | --- | --- |
| **Who picks it** | The person | Usually the model |
| **When it loads** | When the person picks it | When the task needs it |
| **Across apps** | Needs a menu in each app | Needs no menu, but apps are still adding support for skills from a server |

## What each app showed

- **Claude:** found the saved note with the tools (`claude.png`). Asked about prompts in the chat, it said there were none. The model only sees the tools, because prompts are for a person to pick.
- **ChatGPT:** found the saved note with the tools (`chatgpt.png`). OpenAI's guide to custom servers only mentions tools.
- **MCP Inspector:** shows the note as a resource (`inspector-resource.png`) and the message the prompt makes (`inspector-prompt.png`).

## See the "list changed" message

When a note is created or deleted, the server tells connected apps that the list of resources changed. To watch it, run each command in its own terminal, inside this folder:

1. `npm run dev`
2. `curl.exe -K requests/listen.txt`
3. `curl.exe -K requests/create-note.txt`

The second terminal then shows `notifications/resources/list_changed`.

Only an app that keeps a `subscriptions/listen` connection open gets the message, and only if it is connected to the same running copy of the server. That is fine here, because an app can always ask for the list again.

## Notes for the checker

- **Wrangler, not the Cloudflare CLI:** this step was built, tested and tagged while the bootcamp's stack used Wrangler (`wrangler.jsonc`). The Cloudflare CLI (`cf`, `cloudflare.config.ts`) became generally available on 2026-12-08, and the bootcamp switched its rules to it after this step was built. The live step was left on Wrangler on purpose, so a working, graded server isn't changed.
- **The live server and Python's default user agent:** Cloudflare blocks Python's default user agent on `workers.dev` addresses (error 1010, HTTP 403) before the Worker runs. A normal client, such as Claude, ChatGPT or curl, gets the server's tool list.

## Reflection

- **What I learned:** The model uses tools to look things up or change data, a person or app attaches a resource such as a note to a chat, and a person picks a prompt for a request they repeat often.
- **What was hard, and how I got past it:** It was hard to tell tools, resources and prompts apart, and Claude didn't show my prompt in the chat. I got past it by using the MCP Inspector, which shows all three.
- **What I will learn next on my own:** I will learn how sign-in (OAuth) works.
