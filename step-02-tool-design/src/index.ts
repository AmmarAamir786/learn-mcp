import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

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

// Builds a new MCP server. The handler below calls this for every request,
// so one person's request can never mix with another's.
function createServer() {
  const server = new McpServer({ name: "learn-mcp-step-02", version: "1.0.0" });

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
        page = await env.NOTES.list<NoteSummary>({ prefix: "note:", limit, cursor });
      } catch (error) {
        // KV refuses a cursor it didn't create. Any other failure is not about the input.
        if (!String(error).includes("cursor")) throw error;
        return {
          isError: true,
          content: [{ type: "text", text: "That cursor is not valid. Call list_notes again without a cursor to start from the first page." }],
        };
      }
      const notes = page.keys.flatMap((key) => (key.metadata ? [key.metadata] : []));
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
      const note = await env.NOTES.get<Note>(`note:${id}`, "json");
      if (!note) return noteNotFound(id);
      return {
        content: [{ type: "text", text: `${note.customer} (${note.kind}, ${note.createdAt}): ${note.text}` }],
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
      await env.NOTES.put(`note:${note.id}`, JSON.stringify(note), { metadata: summary });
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
      const note = await env.NOTES.get<Note>(`note:${id}`, "json");
      if (!note) return noteNotFound(id);
      await env.NOTES.delete(`note:${id}`);
      return {
        content: [{ type: "text", text: `Deleted the note about ${note.customer}.` }],
        structuredContent: { deletedId: id, customer: note.customer },
      };
    },
  );

  return server;
}

// Created once, when the Worker starts. It holds no request data.
const handler = createMcpHandler(createServer);

export default {
  fetch(request, env, ctx) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
