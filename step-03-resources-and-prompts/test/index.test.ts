import { exports } from "cloudflare:workers";
import { expect, test } from "vitest";

const PROTOCOL_VERSION = "2026-07-28";

// Sends one request to our Worker, as Claude or ChatGPT would.
// "name" is the tool, prompt or resource address being used, if there is one.
async function send(method: string, params: Record<string, unknown> = {}, name?: string) {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      // Real requests always carry a Host header. This one skips the network, so we add it.
      Host: "localhost",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": PROTOCOL_VERSION,
      "Mcp-Method": method,
      ...(name ? { "Mcp-Name": name } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  return response;
}

// Reads a whole reply: plain JSON, or an event stream whose "data:" line holds the JSON.
async function readReply(response: Response) {
  const body = await response.text();
  const data = body.split("\n").find((line) => line.startsWith("data:"));
  return JSON.parse(data ? data.slice(5) : body);
}

async function callTool(name: string, args: Record<string, unknown>) {
  return readReply(await send("tools/call", { name, arguments: args }, name));
}

async function readResource(uri: string) {
  return readReply(await send("resources/read", { uri }, uri));
}

async function getPrompt(args: Record<string, string>) {
  return readReply(await send("prompts/get", { name: "summarize_notes", arguments: args }, "summarize_notes"));
}

// Saves a note and returns it.
async function createNote(customer: string, text = "Wants a price list on Friday") {
  const reply = await callTool("create_note", { customer, text, kind: "call" });
  return reply.result.structuredContent;
}

test("a saved note can be read back", async () => {
  const note = await createNote("Karachi Foods");
  const reply = await callTool("get_note", { id: note.id });
  expect(reply.result.structuredContent).toEqual(note);
  expect(note).toMatchObject({ customer: "Karachi Foods", kind: "call", text: "Wants a price list on Friday" });
});

test("list_notes shows the newest note first, one page at a time", async () => {
  const older = await createNote("Older Shop");
  await new Promise((resolve) => setTimeout(resolve, 5));
  const newer = await createNote("Newer Shop");

  const first = (await callTool("list_notes", { limit: 1 })).result.structuredContent;
  expect(first.notes.map((note: { id: string }) => note.id)).toEqual([newer.id]);
  const second = (await callTool("list_notes", { limit: 1, cursor: first.nextCursor })).result.structuredContent;
  expect(second.notes.map((note: { id: string }) => note.id)).toEqual([older.id]);
});

test("the longest allowed name and text can be saved, in any language", async () => {
  const note = await createNote("\u06a9".repeat(80), "\u{1f600}".repeat(1000));
  expect(note.id).toBeTruthy();
});

test("list_notes marks a long note as shortened, and get_note has all of it", async () => {
  const text = "Wants a price list. ".repeat(10).trim();
  const note = await createNote("Long Note Shop", text);
  const { notes } = (await callTool("list_notes", {})).result.structuredContent;
  expect(notes.find((item: { id: string }) => item.id === note.id).preview).toMatch(/…$/);
  expect((await callTool("get_note", { id: note.id })).result.structuredContent.text).toBe(text);
});

test("a deleted note is gone, and the error says what to do next", async () => {
  const note = await createNote("Lahore Traders");
  const deleted = await callTool("delete_note", { id: note.id });
  expect(deleted.result.structuredContent).toEqual({ deletedId: note.id, customer: "Lahore Traders" });

  for (const tool of ["get_note", "delete_note"]) {
    const reply = await callTool(tool, { id: note.id });
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toContain("list_notes");
  }
});

test("wrong input is refused with a message the model can act on", async () => {
  const badId = await callTool("get_note", { id: "the Karachi one" });
  expect(JSON.stringify(badId)).toContain("Use list_notes to find the ID");
  const badKind = await callTool("create_note", { customer: "A", text: "B", kind: "fax" });
  expect(JSON.stringify(badKind)).toContain("kind");
  const noText = await callTool("create_note", { customer: "A", text: "  " });
  for (const reply of [badId, badKind, noText]) {
    expect(reply.error ?? reply.result.isError).toBeTruthy();
  }
});

test("a saved note is listed as a resource and can be read by its address", async () => {
  const note = await createNote("Multan Mart");
  const uri = `note://${note.id}`;

  const { resources } = (await readReply(await send("resources/list"))).result;
  expect(resources).toContainEqual(expect.objectContaining({ uri, title: "Multan Mart (call)" }));

  const [content] = (await readResource(uri)).result.contents;
  expect(content.uri).toBe(uri);
  expect(content.text).toContain("Multan Mart");
  expect(content.text).toContain(note.text);
});

test("reading a note that does not exist gives a clear error", async () => {
  const note = await createNote("Gone Shop");
  await callTool("delete_note", { id: note.id });
  for (const uri of [`note://${note.id}`, "note://anything"]) {
    expect((await readResource(uri)).error.data.uri).toBe(uri);
  }
});

test("the summarize_notes prompt can cover all notes or one kind", async () => {
  const { prompts } = (await readReply(await send("prompts/list"))).result;
  expect(prompts).toEqual([expect.objectContaining({ name: "summarize_notes" })]);
  expect(prompts[0].arguments).toEqual([expect.objectContaining({ name: "tag", required: false })]);

  const textOf = async (args: Record<string, string>) => (await getPrompt(args)).result.messages[0].content.text;
  expect(await textOf({})).toContain("list_notes");
  expect(await textOf({ tag: "" })).not.toContain("of the kind");
  expect(await textOf({ tag: "call" })).toContain('of the kind "call"');
  expect((await getPrompt({ tag: "fax" })).error).toBeTruthy();
});
