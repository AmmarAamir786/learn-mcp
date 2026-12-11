// Events: the outbox, events/poll, webhooks (checked, verified, signed, never duplicated), and isolation.
import { beforeAll, expect, test as plainTest, vi } from "vitest";
import { checkWebhookUrl, sign } from "../src/events";
import { asOwner } from "./database";
import { callTool, companyOf, connect, giveDemoSales, open, readReply } from "./helpers";

// Some tests wait for the events queue, so each gets up to 2 minutes.
const test = (name: string, fn: () => Promise<void>) => plainTest(name, fn, 120_000);

let tokenA: string;
let tokenB: string;
let orgA: string;

beforeAll(async () => {
  tokenA = (await connect("events-a@example.com")).token;
  orgA = await companyOf("events-a@example.com");
  await giveDemoSales(orgA);
  tokenB = (await connect("events-b@example.com")).token;
  await giveDemoSales(await companyOf("events-b@example.com"));
});

async function rpc(token: string, method: string, params: Record<string, unknown>) {
  const response = await open("/mcp", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": method,
      ...(typeof params.name === "string" ? { "Mcp-Name": params.name } : {}),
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
          "io.modelcontextprotocol/clientCapabilities": { extensions: { "io.modelcontextprotocol/events": {} } },
        },
      },
    }),
  });
  return readReply(response);
}

const order = (token: string, quantity = 1) => callTool(token, "create_order", { customer: "Zain Store", items: [{ product: "Cooking Oil 1L", quantity }] });
const outbox = async (orgId: string) =>
  (await asOwner((client) => client.query("SELECT name, data FROM event_outbox WHERE org_id = $1 ORDER BY seq", [orgId]))).rows;

test("events/list describes both event types and their delivery modes", async () => {
  const { result } = await rpc(tokenA, "events/list", {});
  expect(result.events.map((e: { name: string }) => e.name)).toEqual(["order.created", "sales.threshold_reached"]);
  expect(result.events[0].delivery).toEqual(["poll", "webhook"]);
});

test("a new order writes order.created in the same transaction; a refused one writes nothing", async () => {
  const before = (await outbox(orgA)).length;
  const created = (await order(tokenA)).result.structuredContent;
  const after = await outbox(orgA);
  expect(after).toHaveLength(before + 1);
  expect(after.at(-1)).toEqual({ name: "order.created", data: { order_id: created.order_id, customer: "Zain Store", total: 640 } });
  // No email or other personal data in the payload.
  expect(JSON.stringify(after.at(-1))).not.toContain("@");
  await callTool(tokenA, "create_order", { customer: "Nobody Traders", items: [{ product: "Cooking Oil 1L", quantity: 1 }] });
  expect(await outbox(orgA)).toHaveLength(before + 1);
});

test("crossing the monthly threshold sends sales.threshold_reached once", async () => {
  const month = new Date().toISOString().slice(0, 7);
  const { rows } = await asOwner((client) =>
    client.query(
      `SELECT coalesce(sum(i.quantity * i.unit_price), 0)::float8 AS total FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
       WHERE o.org_id = $1 AND to_char(o.order_date, 'YYYY-MM') = $2`,
      [orgA, month],
    ),
  );
  await callTool(tokenA, "update_company_settings", { sales_threshold: rows[0].total + 1000 });
  await order(tokenA, 1); // +640: still under
  await order(tokenA, 1); // +640: crosses it
  await order(tokenA, 1); // already crossed: no second event
  const thresholds = (await outbox(orgA)).filter((e) => e.name === "sales.threshold_reached");
  expect(thresholds).toHaveLength(1);
  expect(thresholds[0].data).toMatchObject({ month, threshold: rows[0].total + 1000 });
});

test("events/poll starts from now, then returns new events after the cursor", async () => {
  const first = (await rpc(tokenA, "events/poll", { name: "order.created", cursor: null })).result;
  expect(first.events).toEqual([]);
  const created = (await order(tokenA)).result.structuredContent;
  const next = (await rpc(tokenA, "events/poll", { name: "order.created", cursor: first.cursor })).result;
  expect(next.events).toHaveLength(1);
  expect(next.events[0].data.order_id).toBe(created.order_id);
  // Company B, polling from the start, never sees A's events.
  const asB = (await rpc(tokenB, "events/poll", { name: "order.created", cursor: "0" })).result;
  expect(asB.events.map((e: { data: { order_id: number } }) => e.data.order_id)).not.toContain(created.order_id);
  const recentB = (await callTool(tokenB, "list_recent_events")).result.structuredContent.events;
  expect(JSON.stringify(recentB)).not.toContain(`"order_id":${created.order_id}`);
});

test("webhook URLs must be https and public, and the secret must be well formed", async () => {
  expect(checkWebhookUrl("http://hooks.example/x")).toContain("https");
  for (const url of ["https://localhost/x", "https://10.0.0.5/x", "https://[::1]/x", "https://169.254.169.254/latest", "https://intranet/x", "https://db.internal/x"]) {
    expect(checkWebhookUrl(url), url).not.toBeNull();
  }
  expect(checkWebhookUrl("https://hooks.example.com/stockroom")).toBeNull();
  const reply = await rpc(tokenA, "events/subscribe", { name: "order.created", delivery: { mode: "webhook", url: "https://hooks.example.com/a", secret: "not-a-secret" } });
  expect(reply.error.code).toBe(-32602);
});

test("webhooks: verified, signed, sent only to the right company, and never twice", async () => {
  const secret = `whsec_${btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))}`;
  const deliveries: { url: string; headers: Headers; body: string }[] = [];
  const realFetch = globalThis.fetch;
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith("https://cloudflare-dns.com/")) return Response.json({ Answer: [{ type: 1, data: "93.184.215.14" }] });
    if (url.startsWith("https://hooks.example.com/")) {
      const body = String(init?.body ?? "");
      const parsed = JSON.parse(body);
      if (parsed.type === "verification") return new Response(JSON.stringify({ challenge: parsed.challenge }));
      deliveries.push({ url, headers: new Headers(init?.headers), body });
      return new Response(null, { status: 204 });
    }
    return realFetch(input, init);
  });
  try {
    const subA = await rpc(tokenA, "events/subscribe", { name: "order.created", delivery: { mode: "webhook", url: "https://hooks.example.com/a", secret } });
    expect(subA.result.id).toMatch(/^sub_/);
    const subB = await rpc(tokenB, "events/subscribe", { name: "order.created", delivery: { mode: "webhook", url: "https://hooks.example.com/b", secret } });
    expect(subB.result.id).not.toBe(subA.result.id);

    const created = (await order(tokenA)).result.structuredContent;
    // The events queue publishes it in the background.
    const delivery = await vi.waitFor(
      () => {
        const found = deliveries.find((d) => JSON.parse(d.body).data.order_id === created.order_id);
        if (!found) throw new Error("not delivered yet");
        return found;
      },
      { timeout: 60_000, interval: 500 },
    );
    expect(delivery.url).toBe("https://hooks.example.com/a");
    expect(delivery.headers.get("X-MCP-Subscription-Id")).toBe(subA.result.id);
    // The signature checks out with the subscriber's secret.
    const expected = await sign(secret, delivery.headers.get("webhook-id")!, Number(delivery.headers.get("webhook-timestamp")), delivery.body);
    expect(delivery.headers.get("webhook-signature")).toBe(expected);

    // Re-announcing (as the cron does, or a redelivered queue message) never sends it again.
    await callTool(tokenA, "list_recent_events");
    const { announce } = await import("../src/events");
    await announce(orgA);
    await new Promise((resolve) => setTimeout(resolve, 5000));
    expect(deliveries.filter((d) => JSON.parse(d.body).data.order_id === created.order_id)).toHaveLength(1);
    // Company B's endpoint never got A's event.
    expect(deliveries.some((d) => d.url.endsWith("/b") && JSON.parse(d.body).data.order_id === created.order_id)).toBe(false);
  } finally {
    spy.mockRestore();
  }
});
