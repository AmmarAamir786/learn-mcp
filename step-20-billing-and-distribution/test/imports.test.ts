import { env } from "cloudflare:workers";
import { beforeAll, expect, test, vi } from "vitest";
import { handleDeadImportMessage, handleImportMessage, IMPORT_LIMITS, type ImportMessage } from "../src/imports";
import { asOwner } from "./database";
import { callTool, companyOf, connect, giveDemoSales, userIdOf } from "./helpers";

let token: string;
let orgId: string;
let userId: string;

beforeAll(async () => {
  token = (await connect("imports@example.com")).token;
  orgId = await companyOf("imports@example.com");
  userId = (await userIdOf("imports@example.com"))!;
  await giveDemoSales(orgId);
});

const run = async (name: string, args: Record<string, unknown> = {}, as = token) => (await callTool(as, name, args)).result;

const CSV = [
  "order_date,customer,product,quantity",
  "2026-11-30,Zain Store,Cooking Oil 1L,5",
  '2026-11-30,"Zain Store",Basmati Rice 5kg,2',
  "2026-11-30,Nobody Traders,Cooking Oil 1L,1", // unknown customer
  "2026-11-30,Zain Store,Gold Bar,1", // unknown product
  "not-a-date,Zain Store,Cooking Oil 1L,1", // bad date
  "2026-11-30,Zain Store,Cooking Oil 1L,0", // bad quantity
].join("\n");

async function ordersCount() {
  const { rows } = await asOwner((client) => client.query("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [orgId]));
  return rows[0].n as number;
}

test("an import runs through the queue in the background, and reports failed rows with reasons", async () => {
  const before = await ordersCount();
  const started = await run("bulk_import_orders", { csv: CSV });
  expect(started.structuredContent).toMatchObject({ rows: 6, batches: 1 });
  const id = started.structuredContent.import_id;

  // The queue delivers the batch to this Worker's consumer a few seconds later.
  const status = await vi.waitFor(
    async () => {
      const result = (await run("get_import_status", { import_id: id })).structuredContent;
      if (result.status !== "finished") throw new Error("not finished yet");
      return result;
    },
    { timeout: 60_000, interval: 1000 },
  );
  expect(status).toMatchObject({ total: 6, done: 2, failed: 4, waiting: 0 });
  expect(status.failures.map((f: { row: number }) => f.row)).toEqual([3, 4, 5, 6]);
  expect(status.failures[0].reason).toContain("No customer");
  expect(await ordersCount()).toBe(before + 2);
  // With no import_id, the latest import.
  expect((await run("get_import_status")).structuredContent.import_id).toBe(id);
});

test("a message delivered twice never creates an order twice", async () => {
  const importId = crypto.randomUUID();
  await asOwner(async (client) => {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    await client.query("INSERT INTO imports (org_id, import_id, user_id, total_rows) VALUES ($1, $2, $3, 2)", [orgId, importId, userId]);
    await client.query("COMMIT");
  });
  const message: ImportMessage = {
    envelope: { orgId, userId, requestId: "test" },
    importId,
    rows: [
      { row: 1, cells: ["2026-11-29", "Zain Store", "Turmeric 200g", "3"] },
      { row: 2, cells: ["2026-11-29", "Zain Store", "Black Tea 500g", "1"] },
    ],
  };
  const before = await ordersCount();
  await handleImportMessage(message);
  await handleImportMessage(message); // the same message again, as at-least-once delivery allows
  expect(await ordersCount()).toBe(before + 2);
  expect((await run("get_import_status", { import_id: importId })).structuredContent).toMatchObject({ status: "finished", done: 2 });
});

test("an import stops, with a reason, when its starter is removed from the company mid-run", async () => {
  const leaver = (await connect("imports-leaver@example.com")).token;
  const leaverId = (await userIdOf("imports-leaver@example.com"))!;
  await env.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)")
    .bind(crypto.randomUUID(), orgId, leaverId, new Date().toISOString())
    .run();
  const tokenL = (await connect("imports-leaver@example.com", orgId)).token;
  expect(leaver).toBeTruthy();
  const importId = crypto.randomUUID();
  await asOwner(async (client) => {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    await client.query("INSERT INTO imports (org_id, import_id, user_id, total_rows) VALUES ($1, $2, $3, 1)", [orgId, importId, leaverId]);
    await client.query("COMMIT");
  });
  // Removed after starting, before the queue got to the batch.
  await env.DB.prepare("DELETE FROM member WHERE organizationId = ? AND userId = ?").bind(orgId, leaverId).run();
  const before = await ordersCount();
  await handleImportMessage({ envelope: { orgId, userId: leaverId, requestId: "t" }, importId, rows: [{ row: 1, cells: ["2026-11-29", "Zain Store", "Turmeric 200g", "3"] }] });
  expect(await ordersCount()).toBe(before);
  const { rows } = await asOwner((client) => client.query("SELECT status, refused_reason FROM imports WHERE import_id = $1", [importId]));
  expect(rows[0].status).toBe("refused");
  expect(rows[0].refused_reason).toContain("no longer a member");
  expect(tokenL).toBeTruthy();
});

test("a message from the dead-letter queue marks its rows failed, so the import still finishes", async () => {
  const importId = crypto.randomUUID();
  await asOwner(async (client) => {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    await client.query("INSERT INTO imports (org_id, import_id, user_id, total_rows) VALUES ($1, $2, $3, 2)", [orgId, importId, userId]);
    await client.query("COMMIT");
  });
  await handleDeadImportMessage({ envelope: { orgId, userId, requestId: "t" }, importId, rows: [{ row: 1, cells: [] }, { row: 2, cells: [] }] });
  const status = (await run("get_import_status", { import_id: importId })).structuredContent;
  expect(status).toMatchObject({ status: "finished", failed: 2, done: 0 });
  expect(status.failures[0].reason).toContain("after several tries");
});

test("a bad header, an empty CSV and too many rows are refused before anything is queued", async () => {
  expect((await run("bulk_import_orders", { csv: "date,who,what,how many\n1,2,3,4" })).content[0].text).toContain("first line must be");
  expect((await run("bulk_import_orders", { csv: "order_date,customer,product,quantity\n" })).content[0].text).toContain("no rows");
  const big = ["order_date,customer,product,quantity", ...Array(IMPORT_LIMITS.rows + 1).fill("2026-11-30,Zain Store,Cooking Oil 1L,1")].join("\n");
  expect((await run("bulk_import_orders", { csv: big })).content[0].text).toContain("the most is");
});

test("another company's import can't be seen, even with its ID", async () => {
  const other = (await connect("imports-other@example.com")).token;
  const mine = (await run("get_import_status")).structuredContent.import_id;
  const reply = (await run("get_import_status", { import_id: mine }, other)).content[0].text;
  expect(reply).toBe(`Import ${mine} was not found.`);
});
