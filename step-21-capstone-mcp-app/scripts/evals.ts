// The eval run for Stockroom Inventory. Two parts:
//   1. Choice only: send each of the 25 prompts to Claude with this server's real tool definitions (read from the
//      server's tools/list). Nothing runs on the server. Each prompt gets two scores:
//        * FIRST TOOL (strict): the very first tool it calls is the expected one.
//        * RIGHT ACTION: it reaches the expected tool, with the right arguments, after nothing but read-only lookups.
//          A lookup gets a saved answer from evals/lookups.json and the model goes on (at most MAX_LOOKUPS times).
//          Any other changing tool, or stopping before the action, is a miss. So "looked first, then did the right
//          thing" passes, and "looked, then did nothing or the wrong thing" does not.
//   2. Live, read-only: send the read-only prompts with the server attached through the Claude API's MCP
//      connector, so the tools really run (widgets don't show there; check them by hand).
// It writes evals/automated-results.md. The manual pass in Claude and ChatGPT is kept in evals/results.md.
// It costs a few cents a run with Haiku, and stops itself at MAX_DOLLARS.
//
// Needs, in the git-ignored .env.evals:
//   ANTHROPIC_API_KEY=...            (or sign in once with: ant auth login)
//   MCP_URL=https://learn-mcp-step-21-staging.ammar-stockroom2.workers.dev/mcp
//   MCP_TOKEN=...                    an access token for a TEST user of a TEST company. The MCP Inspector
//                                    shows one after you sign in (Authentication panel). It expires in about an hour.
// Run: npm run evals            (both parts)      npm run evals -- --choice-only
import { readFileSync, writeFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";

type Prompt = { id: number; prompt: string; expect: { tool: string; args?: Record<string, unknown>; widget?: string }; readOnly: boolean; lookups?: Record<string, string> };
type McpTool = { name: string; description?: string; inputSchema: Record<string, unknown>; annotations?: { readOnlyHint?: boolean } };

// Haiku 5.5: the low-cost model, enough to check tool choice (a run costs about $0.10).
const MODEL = "claude-haiku-5-5";
// Spending guard: Haiku 5.5 costs $0.10 per million input tokens and $0.50 per million output tokens
// (prompts of 100K tokens or fewer). The run stops if it would pass MAX_DOLLARS.
const MAX_DOLLARS = 0.3;
let spent = 0;
function track(usage: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }) {
  const input = usage.input_tokens + (usage.cache_creation_input_tokens ?? 0) * 1.25 + (usage.cache_read_input_tokens ?? 0) * 0.1;
  spent += (input * 0.1 + usage.output_tokens * 0.5) / 1_000_000;
  if (spent > MAX_DOLLARS) throw new Error(`Stopped: this run has spent about ${spent.toFixed(3)}, over the ${MAX_DOLLARS} limit.`);
}
// --file=evals/dashboard-prompts.json runs another prompt set; its results go next to it (dashboard-results.md).
const promptsFile = process.argv.find((arg) => arg.startsWith("--file="))?.split("=")[1] ?? "evals/prompts.json";
const resultsFile = promptsFile === "evals/prompts.json" ? "evals/automated-results.md" : promptsFile.replace("-prompts.json", "-results.md");
const { prompts } = JSON.parse(readFileSync(promptsFile, "utf8")) as { prompts: Prompt[] };
// What a lookup answers in part 1: the sample data, saved, so every run is the same. A prompt can have its own answer
// (for example "PO 5002 is waiting for approval"), because the order it names must be in the right state.
const lookups = JSON.parse(readFileSync("evals/lookups.json", "utf8")).answers as Record<string, string>;
const MAX_LOOKUPS = 3;
const url = process.env.MCP_URL;
const token = process.env.MCP_TOKEN;
if (!url || !token) throw new Error("Set MCP_URL and MCP_TOKEN in .env.evals (see the top of this file).");

const SYSTEM = "You are the stockroom assistant of a company that uses Stockroom Inventory. Today is " + new Date().toISOString().slice(0, 10) + ". Use the tools to answer.";

// The staging server's own tool definitions, so the eval tests exactly what Claude and ChatGPT see.
async function listTools(): Promise<McpTool[]> {
  const response = await fetch(url!, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "tools/list" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "evals", version: "1.0.0" }, "io.modelcontextprotocol/clientCapabilities": {} } },
    }),
  });
  const body = await response.text();
  const data = body.split("\n").find((line) => line.startsWith("data:"));
  const reply = JSON.parse(data ? data.slice(5) : body);
  if (!reply.result) throw new Error(`tools/list failed (${response.status}): ${body.slice(0, 200)}`);
  return reply.result.tools;
}

function argsMatch(expected: Record<string, unknown> | undefined, actual: Record<string, unknown>) {
  if (!expected) return true;
  return Object.entries(expected).every(([key, value]) =>
    typeof value === "string" ? String(actual[key] ?? "").toLowerCase().includes(value.toLowerCase()) : actual[key] === value,
  );
}

const client = new Anthropic();
const tools = await listTools();
const definitions = tools.map((tool) => ({ name: tool.name, description: tool.description ?? "", input_schema: tool.inputSchema as Anthropic.Tool.InputSchema }));

// Part 1: choice only.
const readOnlyTools = new Set(tools.filter((tool) => tool.annotations?.readOnlyHint).map((tool) => tool.name));
const rows: string[] = [];
let firstRight = 0;
let actionRight = 0;
for (const item of prompts) {
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: item.prompt }];
  const path: string[] = [];
  let actionOk = false;
  for (let turn = 0; turn <= MAX_LOOKUPS; turn++) {
    const message = await client.beta.messages.create({
      model: MODEL,
      // Only the tool choice matters here, so no thinking and a small output limit keep it cheap.
      max_tokens: 1024,
      thinking: { type: "disabled" },
      system: SYSTEM,
      tools: definitions,
      tool_choice: { type: "auto" },
      messages,
    });
    track(message.usage);
    // Haiku 5.5 has no server-side fallback model, so a refusal is just recorded as a miss.
    const calls = message.content.filter((block): block is Anthropic.Beta.BetaToolUseBlock => block.type === "tool_use");
    path.push(...(calls.length ? calls.map((call) => call.name) : [message.stop_reason === "refusal" ? "(refused)" : "(no tool)"]));
    if (!calls.length) break;
    // Any changing tool other than the expected one is a miss, even beside the right one.
    if (calls.some((call) => call.name !== item.expect.tool && !readOnlyTools.has(call.name))) break;
    const wanted = calls.find((call) => call.name === item.expect.tool);
    if (wanted) {
      actionOk = argsMatch(item.expect.args, wanted.input as Record<string, unknown>);
      break;
    }
    // Only lookups: answer them from the saved data and let the model go on. No saved answer: stop, a miss.
    const answers = calls.map((call) => item.lookups?.[call.name] ?? lookups[call.name]);
    if (answers.some((answer) => answer === undefined)) break;
    messages.push(
      { role: "assistant", content: message.content as Anthropic.Beta.BetaContentBlockParam[] },
      { role: "user", content: calls.map((call, i) => ({ type: "tool_result" as const, tool_use_id: call.id, content: answers[i] })) },
    );
  }
  const firstOk = path[0] === item.expect.tool;
  if (firstOk) firstRight++;
  if (actionOk) actionRight++;
  rows.push(`| ${item.id} | ${item.expect.tool} | ${path.join(" → ")} | ${firstOk ? "✓" : "✗"} | ${actionOk ? "✓" : "✗"} |`);
  console.log(`${firstOk ? "✓" : "✗"}${actionOk ? "✓" : "✗"} ${item.id} ${item.prompt.split("\n")[0]} → ${path.join(" → ")}`);
}

// Part 2: live, read-only, through the MCP connector (the tools really run on staging).
const liveRows: string[] = [];
if (!process.argv.includes("--choice-only")) {
  for (const item of prompts.filter((p) => p.readOnly).slice(0, 10)) {
    const message = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 4096,
      system: SYSTEM,
      betas: ["mcp-client-2025-11-20"],
      mcp_servers: [{ type: "url", url: url!, name: "stockroom", authorization_token: token! }],
      tools: [{ type: "mcp_toolset", mcp_server_name: "stockroom" }],
      messages: [{ role: "user", content: item.prompt }],
    });
    track(message.usage);
    const used = message.content.filter((block) => block.type === "mcp_tool_use").map((block) => (block as { name: string }).name);
    const ok = used[0] === item.expect.tool;
    liveRows.push(`| ${item.id} | ${item.expect.tool} | ${used.join(", ") || "(none)"} | ${ok ? "✓" : "✗"} |`);
    console.log(`${ok ? "✓" : "✗"} live ${item.id} → ${used.join(", ")}`);
  }
}

const date = new Date().toISOString().slice(0, 10);
// The manual pass lives in evals/results.md, so the automated run writes its own file.
writeFileSync(
  resultsFile,
  [
    `# Eval results (${date}, ${MODEL})`,
    "",
    `**Choice only:** right first tool (strict) ${firstRight}/${prompts.length}; right action with the right arguments, after read-only lookups at most, ${actionRight}/${prompts.length}.`,
    "Lookups were answered from `evals/lookups.json`; no tool ran on the server in this part.",
    "",
    "| # | Expected | Tools it called | First tool | Right action |",
    "| --- | --- | --- | --- | --- |",
    ...rows,
    "",
    liveRows.length ? "**Live, read-only, through the MCP connector:**\n\n| # | Expected first tool | Tools it ran | OK |\n| --- | --- | --- | --- |\n" + liveRows.join("\n") : "",
    "",
    "The manual pass in claude.ai and ChatGPT is in evals/results.md.",
  ].join("\n"),
);
console.log(`Spent about ${spent.toFixed(3)} on this run.`);
console.log(`\nFirst tool: ${firstRight}/${prompts.length}. Right action: ${actionRight}/${prompts.length}. Results in ${resultsFile}.`);

// In CI, block a release if either score drops: npm run evals -- --choice-only --min-action=0.9 --min-first=0.75
const minimum = (flag: string) => Number(process.argv.find((arg) => arg.startsWith(`--${flag}=`))?.split("=")[1] ?? 0);
for (const [name, right, least] of [["right action", actionRight, minimum("min-action")], ["first tool", firstRight, minimum("min-first")]] as const) {
  if (right / prompts.length >= least) continue;
  console.error(`FAILED: ${name} ${right}/${prompts.length} is below the minimum ${least * 100}%.`);
  process.exitCode = 1;
}
