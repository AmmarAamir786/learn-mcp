// The Tasks extension: generate_sales_report as a task, tasks/get, tasks/update, tasks/cancel.
import { env } from "cloudflare:workers";
import { beforeAll, expect, test as plainTest, vi } from "vitest";

// These tests wait for Workflow runs, so each gets up to 3 minutes.
const test = (name: string, fn: () => Promise<void>) => plainTest(name, fn, 180_000);
import { callTool, companyOf, connect, giveDemoSales, open, readReply, userIdOf } from "./helpers";

let starter: string;
let colleague: string;
let outsider: string;

beforeAll(async () => {
  starter = (await connect("tasks@example.com")).token;
  const orgId = await companyOf("tasks@example.com");
  await giveDemoSales(orgId);
  await connect("tasks-colleague@example.com");
  await env.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)")
    .bind(crypto.randomUUID(), orgId, await userIdOf("tasks-colleague@example.com"), new Date().toISOString())
    .run();
  colleague = (await connect("tasks-colleague@example.com", orgId)).token;
  outsider = (await connect("tasks-outsider@example.com")).token;
});

// A JSON-RPC request from a client that declares the Tasks extension in this request's _meta.
async function rpc(token: string, method: string, params: Record<string, unknown>, name: string) {
  const response = await open("/mcp", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": method,
      "Mcp-Name": name,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": { extensions: { "io.modelcontextprotocol/tasks": {} } },
        },
      },
    }),
  });
  return readReply(response);
}

const startTask = async (args: Record<string, unknown>, token = starter) =>
  (await rpc(token, "tools/call", { name: "generate_sales_report", arguments: args }, "generate_sales_report")).result;
const getTask = async (taskId: string, token = starter) => rpc(token, "tasks/get", { taskId }, taskId);

function taskBecomes(taskId: string, wanted: string) {
  return vi.waitFor(
    async () => {
      const { result } = await getTask(taskId);
      if (result?.status !== wanted) throw new Error(`still ${result?.status}`);
      return result;
    },
    { timeout: 90_000, interval: 1000 },
  );
}

test("a client with Tasks support gets a task at once, then the report as the task's result", async () => {
  const task = await startTask({ year: 2026 });
  expect(task).toMatchObject({ resultType: "task", status: "working", pollIntervalMs: 3000 });
  expect(task.taskId).toMatch(/^[0-9a-f-]{36}$/);
  const done = await taskBecomes(task.taskId, "completed");
  expect(done.result.structuredContent.year).toBe(2026);
  expect(done.result.content[0].text).toContain("Sales report 2026");
});

test("a client without Tasks support gets the step 13 fallback", async () => {
  const reply = (await callTool(starter, "generate_sales_report", { year: 2026 })).result;
  expect(reply.resultType).not.toBe("task");
  expect(reply.content[0].text).toContain("get_report_status");
});

test("a task ID from another company is refused like an unknown one", async () => {
  const task = await startTask({ year: 2026 });
  const theirs = await getTask(task.taskId, outsider);
  const unknown = await getTask(crypto.randomUUID(), outsider);
  expect(theirs.error.code).toBe(-32602);
  expect(unknown.error.code).toBe(-32602);
  expect((await rpc(outsider, "tasks/cancel", { taskId: task.taskId }, task.taskId)).error.code).toBe(-32602);
});

test("a report over more than a year asks first; only the starter can answer, and yes builds it", async () => {
  const task = await startTask({ year: 2025, to_year: 2026 });
  const asking = await taskBecomes(task.taskId, "input_required");
  const [key, request] = Object.entries(asking.inputRequests)[0] as [string, { method: string; params: { message: string } }];
  expect(request.method).toBe("elicitation/create");
  expect(request.params.message).toContain("2 years");

  // A colleague in the same company can see the task, but can't answer for the starter.
  const wrongPerson = await rpc(colleague, "tasks/update", { taskId: task.taskId, inputResponses: { [key]: { action: "accept", content: { confirm: true } } } }, task.taskId);
  expect(wrongPerson.error.code).toBe(-32602);

  const ack = await rpc(starter, "tasks/update", { taskId: task.taskId, inputResponses: { [key]: { action: "accept", content: { confirm: true } } } }, task.taskId);
  expect(ack.result.resultType).toBe("complete");
  const done = await taskBecomes(task.taskId, "completed");
  expect(done.result.structuredContent).toMatchObject({ year: 2025, toYear: 2026 });
});

test("saying no cancels the task with a clear reason", async () => {
  const task = await startTask({ year: 2025, to_year: 2026 });
  const asking = await taskBecomes(task.taskId, "input_required");
  const key = Object.keys(asking.inputRequests)[0];
  await rpc(starter, "tasks/update", { taskId: task.taskId, inputResponses: { [key]: { action: "decline" } } }, task.taskId);
  const cancelled = await taskBecomes(task.taskId, "cancelled");
  expect(cancelled.statusMessage).toContain("chose not to");
});

// Found testing in Claude: the client showed the size question but couldn't send tasks/update,
// so confirm_sales_report lets the model pass on the user's answer.
test("confirm_sales_report answers the size question: only the starter, only while it is open", async () => {
  const yes = await startTask({ year: 2025, to_year: 2026 });
  await taskBecomes(yes.taskId, "input_required");
  const status = (await callTool(starter, "get_report_status", { report_id: yes.taskId })).result;
  expect(status.content[0].text).toContain("confirm_sales_report");
  expect((await callTool(colleague, "confirm_sales_report", { report_id: yes.taskId, build: true })).result.content[0].text).toContain("Only the person who started");
  expect((await callTool(outsider, "confirm_sales_report", { report_id: yes.taskId, build: true })).result.content[0].text).toContain("was not found");
  expect((await callTool(starter, "confirm_sales_report", { report_id: yes.taskId, build: true })).result.structuredContent).toEqual({ report_id: yes.taskId, build: true });
  await taskBecomes(yes.taskId, "completed");
  expect((await callTool(starter, "confirm_sales_report", { report_id: yes.taskId, build: true })).result.content[0].text).toContain("no open question");

  const no = await startTask({ year: 2025, to_year: 2026 });
  await taskBecomes(no.taskId, "input_required");
  await callTool(starter, "confirm_sales_report", { report_id: no.taskId, build: false });
  await taskBecomes(no.taskId, "cancelled");
});

test("cancelling a task terminates its Workflow run", async () => {
  const task = await startTask({ year: 2025, to_year: 2026 });
  await taskBecomes(task.taskId, "input_required");
  expect((await rpc(starter, "tasks/cancel", { taskId: task.taskId }, task.taskId)).result.resultType).toBe("complete");
  const cancelled = await taskBecomes(task.taskId, "cancelled");
  expect(cancelled.statusMessage).toContain("Cancelled by the user");
  const run = await (await env.SALES_REPORT.get(task.taskId)).status();
  expect(run.status).toBe("terminated");
});
