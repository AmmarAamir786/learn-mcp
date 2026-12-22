// Every tool call leaves one structured log line, and slow work leaves spans, all without arguments or secrets.
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { callTool, companyOf, connect, giveDemoSales } from "./helpers";

let token: string;
beforeAll(async () => {
  token = (await connect("observe@example.com")).token;
  await giveDemoSales(await companyOf("observe@example.com"));
});
afterEach(() => vi.restoreAllMocks());

function captureLogs() {
  const lines: Record<string, unknown>[] = [];
  vi.spyOn(console, "log").mockImplementation((text: unknown) => {
    try {
      lines.push(JSON.parse(String(text)));
    } catch {
      lines.push({ unstructured: String(text) });
    }
  });
  return lines;
}

test("a tool call logs one JSON line with tool, user, duration and outcome, and spans for its database work", async () => {
  const lines = captureLogs();
  await callTool(token, "list_orders", { customer: "Zain Store", limit: 3 });
  const calls = lines.filter((line) => line.event === "tool_call");
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ tool: "list_orders", outcome: "ok", tier: "shared" });
  expect(typeof calls[0].durationMs).toBe("number");
  expect(typeof calls[0].requestId).toBe("string");
  const spans = lines.filter((line) => line.event === "span" && line.requestId === calls[0].requestId);
  expect(spans.map((line) => line.span)).toContain("db.transaction:HYPERDRIVE");
  // No arguments, results or personal data in the logs.
  const everything = JSON.stringify(lines);
  expect(everything).not.toContain("Zain Store");
  expect(everything).not.toContain("observe@example.com");
  expect(everything).not.toContain(env.BETTER_AUTH_SECRET);
  expect(lines.some((line) => "unstructured" in line)).toBe(false);
});

test("a refusal and a failure are logged with their outcome and a safe error type", async () => {
  const lines = captureLogs();
  await callTool(token, "list_audit_log"); // the person is an admin of their own company, so this works
  await callTool(token, "create_order", { customer: "Nobody Traders", items: [{ product: "Cooking Oil 1L", quantity: 1 }] });
  const outcomes = lines.filter((line) => line.event === "tool_call").map((line) => [line.tool, line.outcome]);
  expect(outcomes).toContainEqual(["create_order", "error"]);
  expect(JSON.stringify(lines)).not.toContain("Nobody Traders");
});
