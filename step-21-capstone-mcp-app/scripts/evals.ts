// The eval run (step 17). Two parts:
//   1. Choice only: send each of the 30 prompts to Claude with this server's real tool definitions
//      (read from the staging server's tools/list) and check which tool, and which key arguments, it
//      chooses. Nothing runs.
//   2. Live, read-only: send the read-only prompts with the staging server attached through the Claude
//      API's MCP connector, so the tools really run (widgets don't show there; check them by hand).
// It writes evals/results.md. It costs a little per run (about 50 short requests to Claude Opus 5.5).
//
// Needs, in the git-ignored .env.evals:
//   ANTHROPIC_API_KEY=...            (or sign in once with: ant auth login)
//   MCP_URL=https://learn-mcp-step-21.ammar-stockroom.workers.dev/mcp
//   MCP_TOKEN=...                    an access token for a TEST user of a TEST company. The MCP Inspector
//                                    shows one after you sign in (Authentication panel). It expires in about an hour.
// Run: npm run evals            (both parts)      npm run evals -- --choice-only
import { readFileSync, writeFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";

type Prompt = { id: number; prompt: string; expect: { tool: string; args?: Record<string, unknown>; widget?: string }; readOnly: boolean };
type McpTool = { name: string; description?: string; inputSchema: Record<string, unknown> };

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
const url = process.env.MCP_URL;
const token = process.env.MCP_TOKEN;
if (!url || !token) throw new Error("Set MCP_URL and MCP_TOKEN in .env.evals (see the top of this file).");

const SYSTEM = "You are a sales assistant for a company that uses Stockroom. Today is " + new Date().toISOString().slice(0, 10) + ". Use the tools to answer.";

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
const rows: string[] = [];
let toolRight = 0;
let argsRight = 0;
for (const item of prompts) {
  // Haiku 5.5 has no server-side fallback model, so a refusal is just recorded below.
  const message = await client.beta.messages.create({
    model: MODEL,
    // Only the tool choice matters here, so no thinking and a small output limit keep it cheap.
    max_tokens: 1024,
    thinking: { type: "disabled" },
    system: SYSTEM,
    tools: definitions,
    tool_choice: { type: "auto" },
    messages: [{ role: "user", content: item.prompt }],
  });
  track(message.usage);
  if (message.stop_reason === "refusal") {
    rows.push(`| ${item.id} | ${item.expect.tool} | (refused) | ✗ | ✗ |`);
    continue;
  }
  const call = message.content.find((block): block is Anthropic.Beta.BetaToolUseBlock => block.type === "tool_use");
  const chosen = call?.name ?? "(no tool)";
  const toolOk = chosen === item.expect.tool;
  const argsOk = toolOk && argsMatch(item.expect.args, (call?.input ?? {}) as Record<string, unknown>);
  if (toolOk) toolRight++;
  if (argsOk) argsRight++;
  rows.push(`| ${item.id} | ${item.expect.tool} | ${chosen} | ${toolOk ? "✓" : "✗"} | ${argsOk ? "✓" : "✗"} |`);
  console.log(`${toolOk ? "✓" : "✗"} ${item.id} ${item.prompt.split("\n")[0]} → ${chosen}`);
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
    `**Choice only:** right tool ${toolRight}/${prompts.length}, right tool and key arguments ${argsRight}/${prompts.length}.`,
    "",
    "| # | Expected | Chosen | Tool | Args |",
    "| --- | --- | --- | --- | --- |",
    ...rows,
    "",
    liveRows.length ? "**Live, read-only, through the MCP connector:**\n\n| # | Expected first tool | Tools it ran | OK |\n| --- | --- | --- | --- |\n" + liveRows.join("\n") : "",
    "",
    "The manual pass in claude.ai and ChatGPT is in evals/results.md.",
  ].join("\n"),
);
console.log(`Spent about ${spent.toFixed(3)} on this run.`);
console.log(`\nRight tool: ${toolRight}/${prompts.length}. Results in ${resultsFile}.`);

// In CI, block a release if the pass rate drops: npm run evals -- --choice-only --min-pass=0.9
const minimum = Number(process.argv.find((arg) => arg.startsWith("--min-pass="))?.split("=")[1] ?? 0);
if (toolRight / prompts.length < minimum) {
  console.error(`FAILED: right tool ${toolRight}/${prompts.length} is below the minimum ${minimum * 100}%.`);
  process.exit(1);
}
