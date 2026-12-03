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

test("20 greet calls at the same time each get their own name back", async () => {
  const names = Array.from({ length: 20 }, (_, i) => `Person-${i}`);
  const replies = await Promise.all(names.map((name, i) => callTool(i, "greet", { name })));

  replies.forEach((reply, i) => {
    expect(reply.id).toBe(i);
    expect(reply.result.structuredContent.greeting).toBe(`Hello, ${names[i]}! Welcome to Stockroom.`);
  });
});

test("greet refuses an empty name", async () => {
  const reply = await callTool(1, "greet", { name: "" });
  expect(reply.error ?? reply.result.isError).toBeTruthy();
});

test("get_time uses the timezone it is given, and UTC without one", async () => {
  const karachi = await callTool(1, "get_time", { timezone: "Asia/Karachi" });
  expect(karachi.result.structuredContent.timezone).toBe("Asia/Karachi");
  const utc = await callTool(2, "get_time", {});
  expect(utc.result.structuredContent.timezone).toBe("UTC");
});

test("get_time explains the problem when the timezone is wrong", async () => {
  const reply = await callTool(1, "get_time", { timezone: "Mars/City" });
  expect(reply.result.isError).toBe(true);
  expect(reply.result.content[0].text).toContain("Mars/City");
});
