import { env } from "cloudflare:workers";
import { requireMcpAuth } from "@better-auth/mcp";
import { type McpRequestContext, McpServer, ResourceNotFoundError, ResourceTemplate } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { COMPANY_CLAIM, createAuth, getRole, type Role } from "./auth";
import { chooseCompanyPage, consentPage, signInPage } from "./pages";

// Who is calling. It comes from the checked token and the database, never from what the model sends.
type Caller = { userId: string; orgId: string; role: Role };

// What a saved note looks like.
const noteSchema = z.object({
  id: z.string(),
  customer: z.string(),
  kind: z.enum(["call", "meeting", "email", "other"]),
  text: z.string(),
  createdAt: z.string(),
});
type Note = z.infer<typeof noteSchema>;

// The short version shown in a list: the start of the text instead of all of it.
const noteSummarySchema = noteSchema.omit({ text: true }).extend({ preview: z.string() });
type NoteSummary = z.infer<typeof noteSummarySchema>;

const noteId = z
  .string()
  .regex(/^\d{13}-[0-9a-f]{8}$/, "This is not a note ID. Use list_notes to find the ID.")
  .describe("The note's ID, as returned by list_notes or create_note");

// KV lists keys in alphabetical order. Counting down from a big number puts the newest note first.
function newNoteId() {
  return `${9_999_999_999_999 - Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
}

// Tells the model what went wrong and what to do next.
function noteNotFound(id: string) {
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: `No note has the ID ${id}. Use list_notes to see the notes that exist. A note saved in the last minute may not show up yet.`,
      },
    ],
  };
}

// The full note as plain text. The get_note tool and the note resources both use it.
function noteAsText(note: Note) {
  return `${note.customer} (${note.kind}, ${note.createdAt}): ${note.text}`;
}

// Builds a new MCP server. The handler below calls this for every request,
// so one person's request can never mix with another's.
function createServer({ authInfo }: McpRequestContext) {
  // The code at the bottom of this file sets the caller. Without one, nothing works.
  const caller = authInfo?.extra?.caller as Caller | undefined;
  if (!caller) throw new Error("Nobody is signed in.");
  // Every note's key starts with the company and the person, so people only ever reach their own notes.
  const prefix = `org:${caller.orgId}:user:${caller.userId}:note:`;

  const server = new McpServer({ name: "learn-mcp-step-04", version: "1.0.0" });

  server.registerTool(
    "list_notes",
    {
      title: "List customer notes",
      description:
        "List saved notes about customers, newest first. Use it when the user asks what notes there are, or to find a note's ID. Shows only the start of each note; get_note returns the full text.",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(50).default(20).describe("How many notes to return"),
        cursor: z.string().max(1000).optional().describe("The nextCursor from the previous call, to get the next page"),
      }),
      outputSchema: z.object({ notes: z.array(noteSummarySchema), nextCursor: z.string().optional() }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async ({ limit, cursor }) => {
      let page;
      try {
        page = await env.NOTES.list<NoteSummary>({ prefix, limit, cursor });
      } catch (error) {
        // KV refuses a cursor it didn't create. Any other failure is not about the input.
        if (!String(error).includes("cursor")) throw error;
        return {
          isError: true,
          content: [{ type: "text", text: "That cursor is not valid. Call list_notes again without a cursor to start from the first page." }],
        };
      }
      // The check on the name is for safety, in case someone passes another person's cursor.
      const notes = page.keys.flatMap((key) => (key.metadata && key.name.startsWith(prefix) ? [key.metadata] : []));
      const nextCursor = page.list_complete ? undefined : page.cursor;

      const lines = notes.map((note) => `- ${note.id} | ${note.customer} (${note.kind}): ${note.preview}`);
      if (nextCursor) lines.push(`More notes exist. Pass this cursor to see them: ${nextCursor}`);
      return {
        content: [{ type: "text", text: lines.join("\n") || "There are no notes yet." }],
        structuredContent: { notes, nextCursor },
      };
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Read a customer note",
      description: "Read the full text of one saved customer note. Needs the note's ID, which list_notes returns.",
      inputSchema: z.object({ id: noteId }),
      outputSchema: noteSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async ({ id }) => {
      const note = await env.NOTES.get<Note>(`${prefix}${id}`, "json");
      if (!note) return noteNotFound(id);
      return {
        content: [{ type: "text", text: noteAsText(note) }],
        structuredContent: note,
      };
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Save a customer note",
      description:
        "Save a new note about a customer. Use it when the user wants to write down, log or remember something about a customer, such as a call or a request.",
      inputSchema: z.object({
        customer: z.string().trim().min(1).max(80).describe("The customer's name, for example Karachi Foods"),
        text: z
          .string()
          .trim()
          .min(1)
          .max(2000)
          .describe("What to remember, for example: Called Ali, wants a price list on Friday"),
        kind: noteSchema.shape.kind.default("other").describe("How the contact happened. Use other if it is not clear."),
      }),
      outputSchema: noteSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ customer, text, kind }) => {
      const note: Note = { id: newNoteId(), customer, kind, text, createdAt: new Date().toISOString() };
      const { text: fullText, ...rest } = note;
      // The summary is stored beside the note, so list_notes doesn't have to open every note.
      // KV allows 1,024 bytes for it, which is why the name and preview are short.
      // The "…" tells the model there is more to read with get_note.
      const letters = [...fullText];
      const preview = letters.length > 60 ? `${letters.slice(0, 60).join("")}…` : fullText;
      const summary: NoteSummary = { ...rest, preview };
      await env.NOTES.put(`${prefix}${note.id}`, JSON.stringify(note), { metadata: summary });
      handler.notify.resourcesChanged();
      return {
        content: [{ type: "text", text: `Saved the note about ${customer}. Its ID is ${note.id}.` }],
        structuredContent: note,
      };
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete a customer note",
      description:
        "Permanently delete one saved customer note. It cannot be undone. Use it only when the user asks to delete or remove a note. Needs the note's ID, which list_notes returns.",
      inputSchema: z.object({ id: noteId }),
      outputSchema: z.object({ deletedId: z.string(), customer: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ id }) => {
      const note = await env.NOTES.get<Note>(`${prefix}${id}`, "json");
      if (!note) return noteNotFound(id);
      await env.NOTES.delete(`${prefix}${id}`);
      handler.notify.resourcesChanged();
      return {
        content: [{ type: "text", text: `Deleted the note about ${note.customer}.` }],
        structuredContent: { deletedId: id, customer: note.customer },
      };
    },
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the people in the user's company with their email and role. Only company admins can use it. Use it when the user asks who is in their company or who the admins are.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        members: z.array(z.object({ name: z.string(), email: z.string(), role: z.string() })),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async () => {
      if (caller.role !== "admin") {
        return {
          isError: true,
          content: [{ type: "text", text: "403 Forbidden: only company admins can list members. Ask an admin of your company." }],
        };
      }
      const { results: members } = await env.DB.prepare(
        "SELECT user.name, user.email, member.role FROM member JOIN user ON user.id = member.userId WHERE member.organizationId = ? ORDER BY user.name LIMIT 100",
      )
        .bind(caller.orgId)
        .all<{ name: string; email: string; role: string }>();
      return {
        content: [{ type: "text", text: members.map((member) => `- ${member.name} (${member.email}): ${member.role}`).join("\n") }],
        structuredContent: { members },
      };
    },
  );

  // RESOURCES: every note also has an address, such as note://123, that a person or app can attach to a chat.
  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", {
      // Lists the 100 newest notes. Older ones are not listed, but can still be read by their address.
      list: async () => {
        const page = await env.NOTES.list<NoteSummary>({ prefix, limit: 100 });
        const notes = page.keys.flatMap((key) => (key.metadata ? [key.metadata] : []));
        return {
          resources: notes.map((note) => ({
            uri: `note://${note.id}`,
            name: `note-${note.id}`,
            title: `${note.customer} (${note.kind})`,
            description: note.preview,
          })),
        };
      },
    }),
    { title: "Customer note", description: "One saved note about a customer", mimeType: "text/plain" },
    async (uri, variables) => {
      const id = noteId.safeParse(variables.id);
      const note = id.success ? await env.NOTES.get<Note>(`${prefix}${id.data}`, "json") : null;
      if (!note) throw new ResourceNotFoundError(uri.href);
      return { contents: [{ uri: uri.href, mimeType: "text/plain", text: noteAsText(note) }] };
    },
  );

  // PROMPT: a ready-made message that a person picks from a menu. It does no work itself.
  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize my notes",
      description: "Summarize the customer notes saved in the last 7 days",
      argsSchema: z.object({
        // Some apps send empty text when the person leaves this box blank.
        tag: noteSchema.shape.kind
          .or(z.literal(""))
          .optional()
          .describe("Only this kind of note: call, meeting, email or other. Leave empty for all notes."),
      }),
    },
    ({ tag }) => {
      const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      const which = tag ? `customer notes of the kind "${tag}"` : "customer notes";
      const text = [
        `Summarize my ${which} saved since ${weekAgo}.`,
        "Use list_notes to find them, and get_note to read any note whose preview is cut short.",
        "If I attached notes to this chat as note:// resources, use those too.",
        "Group the summary by customer, and finish with a list of follow-ups.",
      ].join("\n");
      return { messages: [{ role: "user", content: { type: "text", text } }] };
    },
  );

  return server;
}

// Created once, when the Worker starts. It holds no request data.
const handler = createMcpHandler(createServer);

// Checks the token, finds out who is calling, then lets the request through to the tools.
function handleMcp(request: Request) {
  // Browsers send this question before the real request. It carries no token and no data.
  if (request.method === "OPTIONS") return handler.fetch(request);

  const resource = `${env.BETTER_AUTH_URL}/mcp`;
  // Without a valid token, requireMcpAuth replies 401 and says where to sign in.
  const protectedHandler = requireMcpAuth(
    createAuth(env),
    async (checkedRequest, token) => {
      const userId = token.sub;
      const orgId = token[COMPANY_CLAIM];
      // The role is looked up every time, so removing someone works on their very next request.
      const role = userId && typeof orgId === "string" ? await getRole(env.DB, userId, orgId) : null;
      if (!userId || typeof orgId !== "string" || !role) {
        return Response.json({ error: "You are no longer in this company. Connect again to choose another." }, { status: 403 });
      }
      const caller: Caller = { userId, orgId, role };
      return handler.fetch(checkedRequest, {
        authInfo: { token: "checked", clientId: String(token.azp), scopes: [], extra: { caller } },
      });
    },
    { resource },
  );
  return protectedHandler(request);
}

export default {
  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === "/mcp") return handleMcp(request);
    if (pathname === "/sign-in") return signInPage();
    if (pathname === "/choose-company") return chooseCompanyPage(request, createAuth(env));
    if (pathname === "/consent") return consentPage(request, createAuth(env));
    // Better Auth answers these: sign-in, tokens, and the documents that tell apps where to sign in.
    if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/")) {
      return createAuth(env).handler(request);
    }
    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
