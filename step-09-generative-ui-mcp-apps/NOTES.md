**Live MCP URL:** https://learn-mcp-step-09.ammaraamir609.workers.dev/mcp

Route: FDE Hackathon
Hours: in class 0 · at home 1 · total 1   (my own hours testing, reviewing and writing up this step in Claude and ChatGPT, estimated from my project's timeline; Claude wrote the code)

# Step 09 notes

The server now shows interactive widgets in the chat: an orders table, a sales chart and an order form. Each is a small React app. The model picks whichever fits what the user asked.

## The widgets

| Widget | Shown by tool | What the user can do in it | Tools it calls back |
| --- | --- | --- | --- |
| Orders table (`widgets/orders-table.tsx`) | `list_orders` | Read the orders, click **Next page** | `list_orders` (with the cursor) |
| Sales chart (`widgets/sales-chart.tsx`) | `get_sales_summary` | See bars by month, product or customer, and switch between them | `get_sales_summary` |
| Order form (`widgets/order-form.tsx`) | `open_order_form` (new) | Pick a customer, products and quantities, see the total, click **Create order** | `create_order` |

## How it works

1. A tool names its widget in `_meta.ui.resourceUri`, for example `ui://stockroom/orders-table.html` (see `src/widgets.ts`).
2. When the model calls that tool, the host (Claude or ChatGPT) reads the `ui://` resource. That's one self-contained HTML page, with the MIME type `text/html;profile=mcp-app`. The host shows it in a sandboxed iframe.
3. The host passes the tool's result to the widget (`ontoolresult`), and the widget draws it.
4. When the user clicks something, the widget calls a tool back through the host (`app.callServerTool`). The host sends that call with the user's own connection. So the server checks the token, the membership and the company again, exactly as for the model's calls. The widget never talks to the server or the database directly.

Only the standard MCP Apps API (`@modelcontextprotocol/ext-apps`) is used. There's no `window.openai` and nothing Claude-only, so the same widget works in both hosts.

## Tenant isolation

- The widget HTML is the same for every company and holds no data. A test reads each widget as two companies and checks they get identical bytes.
- The data comes only through tool results, and every tool runs `forTenant(ctx)` with the company from the verified token.
- The order form lists only the caller's own customers and products. It pre-selects a customer only if the company really has one by that name.

## Build

- `npm run build:widgets` builds each widget with Vite and `vite-plugin-singlefile` into one HTML file. React, the ext-apps library and the CSS are all inlined, because the host's iframe may not load scripts from elsewhere. It then writes `src/widgets.generated.ts` (git-ignored), which the server imports.
- `npm test`, `npm run dev`, `npm run deploy` and `npm run typecheck` all run the widget build first.
- Each widget is about 450 KB, mostly the ext-apps library and its dependencies. It's loaded once per widget, not with every tool result. Tool results stay small: at most 50 orders, 24 summary groups, or 200 customers and products.
- `npm run preview:widgets` opens a pretend host at http://localhost:5174 with sample data. Use it to try the widgets, Next page, regrouping, Create order and the dark theme without Claude.

## Theming

The widgets use the host's own CSS variables (`useHostStyles`), so they look native in each host. They also switch to dark when the host is dark, live, while open.

## Prompts that should each give a different widget

- **Table:** "Show me our orders from November."
- **Chart:** "Chart our sales by month this year."
- **Form:** "I want to enter a new order for Zain Store."
- **No widget, direct write:** "Create an order for Zain Store: 3 Cooking Oil 1L." (This should call `create_order` straight away.)

## Notes for the checker

- **Wrangler, not the Cloudflare CLI:** this step was built, tested and tagged while the bootcamp's stack used Wrangler (`wrangler.jsonc`). The Cloudflare CLI (`cf`, `cloudflare.config.ts`) became generally available on 2026-12-08, and the bootcamp switched its rules to it after these steps were built. This live step was left on Wrangler on purpose, so a working, graded server isn't changed; new steps follow the new rule.
- **Secrets:** every connection string and key lives only in git-ignored local files (`.env.*`, `.dev.vars`); none is in git. The `BETTER_AUTH_SECRET` value in `vitest.config.ts` is a made-up placeholder that only the tests use.
- **The live server and Python's default user agent:** Cloudflare blocks Python's default user agent on `workers.dev` addresses (error 1010, HTTP 403) before the Worker runs. Without it, a call without sign-in gets `401` with `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp"`, which is what Claude and ChatGPT use to sign in.

## Reflection

- **What I learned:** I learned how a server can show a small React app (a widget) inside the chat. The widget is a ui:// resource that the chat app shows in a sandboxed iframe, so it can't see my other chats or cookies. I also learned to keep a short text summary next to the widget data, because some apps don't show widgets and the model reads the text. When the user does something in the widget, it tells the model with updateModelContext.
- **What was hard, and how I got past it:** After I created an order in the form, Claude said "I haven't created anything yet", and I thought something was broken. I got past it by checking the widget code and finding that it already calls updateModelContext after a successful create. That reply had been written when the form opened, before I clicked. A context update doesn't make the model speak again: the model reads it on my next message, so asking "what did I just do?" shows that Claude knows about the order.
- **What I will learn next on my own:** I will learn how to give the model reusable instructions (skills) through the server, including a shared skill and a separate one for each company.
