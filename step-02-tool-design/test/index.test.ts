import { exports } from "cloudflare:workers";
import { expect, test } from "vitest";

const PROTOCOL_VERSION = "2026-07-28";

// Sends one tools/call request to our Worker, as Claude or ChatGPT would.
async function callTool(id: number, name: string, args: Record<string, unknown>) {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      // Real requests always carry a Host header. This one skips the network, so we add it.
      Host: "localhost",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": PROTOCOL_VERSION,
      "Mcp-Method": "tools/call",
      "Mcp-Name": name,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: {
        name,
        arguments: args,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  const body = await response.text();
  expect(response.status, body).toBe(200);
  // The reply is plain JSON, or an event stream whose "data:" line holds the JSON.
  const data = body.split("\n").find((line) => line.startsWith("data:"));
  return JSON.parse(data ? data.slice(5) : body);
}

// Saves a note and returns it.
async function createNote(customer: string, text = "Wants a price list on Friday") {
  const reply = await callTool(1, "create_note", { customer, text, kind: "call" });
  return reply.result.structuredContent;
}

test("a saved note can be read back", async () => {
  const note = await createNote("Karachi Foods");
  const reply = await callTool(2, "get_note", { id: note.id });
  expect(reply.result.structuredContent).toEqual(note);
  expect(note).toMatchObject({ customer: "Karachi Foods", kind: "call", text: "Wants a price list on Friday" });
});

test("list_notes shows the newest note first, one page at a time", async () => {
  const older = await createNote("Older Shop");
  await new Promise((resolve) => setTimeout(resolve, 5));
  const newer = await createNote("Newer Shop");

  const first = (await callTool(1, "list_notes", { limit: 1 })).result.structuredContent;
  expect(first.notes.map((note: { id: string }) => note.id)).toEqual([newer.id]);
  const second = (await callTool(2, "list_notes", { limit: 1, cursor: first.nextCursor })).result.structuredContent;
  expect(second.notes.map((note: { id: string }) => note.id)).toEqual([older.id]);
});

test("the longest allowed name and text can be saved, in any language", async () => {
  const note = await createNote("\u06a9".repeat(80), "\u{1f600}".repeat(1000));
  expect(note.id).toBeTruthy();
});

test("list_notes marks a long note as shortened, and get_note has all of it", async () => {
  const text = "Wants a price list. ".repeat(10).trim();
  const note = await createNote("Long Note Shop", text);
  const { notes } = (await callTool(2, "list_notes", {})).result.structuredContent;
  expect(notes.find((item: { id: string }) => item.id === note.id).preview).toMatch(/…$/);
  expect((await callTool(3, "get_note", { id: note.id })).result.structuredContent.text).toBe(text);
});

test("a deleted note is gone, and the error says what to do next", async () => {
  const note = await createNote("Lahore Traders");
  const deleted = await callTool(2, "delete_note", { id: note.id });
  expect(deleted.result.structuredContent).toEqual({ deletedId: note.id, customer: "Lahore Traders" });

  for (const tool of ["get_note", "delete_note"]) {
    const reply = await callTool(3, tool, { id: note.id });
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toContain("list_notes");
  }
});

test("wrong input is refused with a message the model can act on", async () => {
  const badId = await callTool(1, "get_note", { id: "the Karachi one" });
  expect(JSON.stringify(badId)).toContain("Use list_notes to find the ID");
  const badKind = await callTool(2, "create_note", { customer: "A", text: "B", kind: "fax" });
  expect(JSON.stringify(badKind)).toContain("kind");
  const noText = await callTool(3, "create_note", { customer: "A", text: "  " });
  for (const reply of [badId, badKind, noText]) {
    expect(reply.error ?? reply.result.isError).toBeTruthy();
  }
});
