// Billing can't be tricked: these must pass before step 20 is done.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { companyUsage, type CompanyUsage } from "../src/billing";
import { handleImportMessage } from "../src/imports";
import { asOwner } from "./database";
import { callTool, companyOf, connect, giveDemoSales, givePlan, open, readReply, userIdOf } from "./helpers";

const WEBHOOK_SECRET = "whsec_made_up_for_the_tests";
let adminA: string;
let orgA: string;
let orgB: string;
let adminB: string;

beforeAll(async () => {
  adminA = (await connect("billing-a@example.com")).token;
  orgA = await companyOf("billing-a@example.com");
  adminB = (await connect("billing-b@example.com")).token;
  orgB = await companyOf("billing-b@example.com");
  await asOwner((client) => client.query("UPDATE plans SET stripe_price_id = 'price_test_' || plan_id WHERE plan_id <> 'free'"));
});
afterEach(() => vi.restoreAllMocks());

// Stripe's API, faked: every Checkout session gets a new ID, and every subscription exists until it is canceled.
const canceledInStripe: string[] = [];
let portalForms: URLSearchParams[] = [];
function fakeStripe() {
  const realFetch = globalThis.fetch;
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    const subscription = url.match(/^https:\/\/api\.stripe\.com\/v1\/subscriptions\/(\w+)$/)?.[1];
    if (subscription) {
      if (init?.method === "DELETE") canceledInStripe.push(subscription);
      return Response.json({ id: subscription, status: canceledInStripe.includes(subscription) ? "canceled" : "active", customer: `cus_${subscription}`, items: { data: [{ id: `si_${subscription}`, price: { id: "price_test_pro" } }] } });
    }
    if (url === "https://api.stripe.com/v1/billing_portal/sessions") {
      portalForms.push(init!.body as URLSearchParams);
      return Response.json({ id: "bps_test", url: "https://billing.stripe.com/p/session/test" });
    }
    if (url.startsWith("https://api.stripe.com/")) {
      const id = `cs_test_${crypto.randomUUID().slice(0, 8)}`;
      return Response.json({ id, url: `https://checkout.stripe.com/c/pay/${id}` });
    }
    return realFetch(input, init);
  });
}

async function upgrade(token: string, plan = "pro") {
  fakeStripe();
  const reply = (await callTool(token, "upgrade_plan", { plan })).result;
  vi.restoreAllMocks();
  return reply;
}
const sessionIn = (text: string) => text.match(/cs_test_\w+/)![0];

// A Stripe event, signed exactly as Stripe signs it.
async function deliver(event: object) {
  const body = JSON.stringify(event);
  const t = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(WEBHOOK_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${body}`)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const response = await open("/stripe/webhook", { method: "POST", body, headers: { "Content-Type": "application/json", "stripe-signature": `t=${t},v1=${mac}` } });
  return { status: response.status, text: await response.text() };
}
const completed = (session: string, created: number, extra: object = {}) => ({
  id: `evt_${crypto.randomUUID().slice(0, 8)}`,
  type: "checkout.session.completed",
  created,
  data: { object: { id: session, subscription: `sub_${session}`, payment_status: "paid", ...extra } },
});
const plan = async (token: string) => (await callTool(token, "get_my_plan")).result.structuredContent.plan;

test("a member who isn't an owner or admin can't upgrade", async () => {
  await connect("billing-member@example.com");
  await env.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)")
    .bind(crypto.randomUUID(), orgA, await userIdOf("billing-member@example.com"), new Date().toISOString())
    .run();
  const member = (await connect("billing-member@example.com", orgA)).token;
  expect((await upgrade(member)).content[0].text).toContain("403");
});

test("a webhook for company A's checkout can't change company B's plan, even when its metadata names B", async () => {
  const session = sessionIn((await upgrade(adminA)).content[0].text);
  const event = completed(session, 1000, { metadata: { org_id: orgB }, client_reference_id: orgB });
  expect((await deliver(event)).text).toBe("applied");
  expect(await plan(adminA)).toBe("Pro");
  expect(await plan(adminB)).toBe("Free");
  // A session the server never created changes nothing.
  expect((await deliver(completed("cs_test_madeup", 1001, { client_reference_id: orgB }))).text).toBe("Unknown session");
  expect(await plan(adminB)).toBe("Free");
});

test("the same event twice changes the plan once, and an older event can't undo a newer one", async () => {
  const session = sessionIn((await upgrade(adminB, "business")).content[0].text);
  const event = completed(session, 2000);
  expect((await deliver(event)).text).toBe("applied");
  expect((await deliver(event)).text).toBe("duplicate");
  expect(await plan(adminB)).toBe("Business");
  // Newer: the subscription is canceled (created 3000).
  const canceled = { id: "evt_cancel_b", type: "customer.subscription.deleted", created: 3000, data: { object: { id: `sub_${session}` } } };
  expect((await deliver(canceled)).text).toBe("applied");
  expect(await plan(adminB)).toBe("Free");
  // Older (created 2500), arriving late: ignored.
  expect((await deliver(completed(session, 2500))).text).toBe("older");
  expect(await plan(adminB)).toBe("Free");
});

// Found in my own review: this used to start a second subscription, and the first one ending dropped the company to Free.
test("Pro to Business changes the same subscription, and never starts a second one", async () => {
  const token = (await connect("billing-change@example.com")).token;
  const session = sessionIn((await upgrade(token)).content[0].text);
  const subscription = `sub_${session}`;
  expect((await deliver(completed(session, 4000))).text).toBe("applied");
  expect(await plan(token)).toBe("Pro");
  expect((await upgrade(token, "pro")).content[0].text).toContain("already on the Pro plan");

  // Stripe's confirm page for the subscription they already have, not a new Checkout.
  portalForms = [];
  const text = (await upgrade(token, "business")).content[0].text;
  expect(text).toContain("https://billing.stripe.com/");
  expect(text).not.toContain("cs_test_");
  expect(portalForms[0].get("flow_data[subscription_update_confirm][subscription]")).toBe(subscription);
  expect(portalForms[0].get("flow_data[subscription_update_confirm][items][0][price]")).toBe("price_test_business");
  expect(await plan(token)).toBe("Pro"); // nothing changes until Stripe says so

  const event = (type: string, created: number, object: object) => ({ id: `evt_${crypto.randomUUID().slice(0, 8)}`, type, created, data: { object: { id: subscription, ...object } } });
  const at = (price: string) => ({ status: "active", items: { data: [{ price: { id: price } }] } });
  expect((await deliver(event("customer.subscription.updated", 4100, at("price_test_business")))).text).toBe("applied");
  expect(await plan(token)).toBe("Business");
  // Late and older, or a price that isn't one of our plans: nothing changes.
  expect((await deliver(event("customer.subscription.updated", 4050, at("price_test_pro")))).text).toBe("older");
  expect((await deliver(event("customer.subscription.updated", 4200, at("price_made_up")))).text).toBe("unknown price");
  expect(await plan(token)).toBe("Business");
  // The one subscription ends: now they are on Free.
  expect((await deliver(event("customer.subscription.deleted", 4300, {}))).text).toBe("applied");
  expect(await plan(token)).toBe("Free");
});

test("two checkouts paid at once: the extra subscription is canceled, and its end doesn't drop the plan", async () => {
  const token = (await connect("billing-double@example.com")).token;
  // Both pages were opened while the company was still on Free.
  const pro = sessionIn((await upgrade(token, "pro")).content[0].text);
  const business = sessionIn((await upgrade(token, "business")).content[0].text);
  fakeStripe();
  await deliver(completed(pro, 5000));
  await deliver(completed(business, 5001));
  vi.restoreAllMocks();
  expect(await plan(token)).toBe("Business");
  expect(canceledInStripe).toContain(`sub_${pro}`);
  expect(canceledInStripe).not.toContain(`sub_${business}`);
  const ended = { id: "evt_old_ended", type: "customer.subscription.deleted", created: 5002, data: { object: { id: `sub_${pro}` } } };
  expect((await deliver(ended)).text).toBe("not current");
  expect(await plan(token)).toBe("Business");
});

test("a webhook with a bad or missing signature is refused", async () => {
  const response = await open("/stripe/webhook", { method: "POST", body: JSON.stringify(completed("cs_x", 1)), headers: { "stripe-signature": "t=1,v1=deadbeef" } });
  expect(response.status).toBe(400);
  expect((await open("/stripe/webhook", { method: "POST", body: "{}" })).status).toBe(400);
});

test("twenty calls at once can't go past the monthly limit", async () => {
  const token = (await connect("billing-limit@example.com")).token;
  const orgId = await companyOf("billing-limit@example.com");
  await givePlan(orgId, "free"); // 300 calls a month
  const month = new Date().toISOString().slice(0, 7);
  await runInDurableObject(companyUsage(orgId), (_instance: CompanyUsage, state) => state.storage.kv.put(`calls:${month}`, 295));
  const replies = await Promise.all(Array.from({ length: 20 }, () => callTool(token, "get_company_settings")));
  const refused = replies.filter((reply) => reply.result.isError);
  expect(replies.length - refused.length).toBe(5);
  expect(refused[0].result.content[0].text).toContain("300 tool calls this month");
  // get_my_plan still works at the limit, so the company can see why.
  expect((await callTool(token, "get_my_plan")).result.structuredContent.used).toBe(300);
});

test("a plan canceled while an import is queued stops the import at its next run-time check", async () => {
  const token = (await connect("billing-import@example.com")).token;
  const orgId = await companyOf("billing-import@example.com");
  const userId = (await userIdOf("billing-import@example.com"))!;
  await giveDemoSales(orgId); // Business plan
  const importId = crypto.randomUUID();
  await asOwner(async (client) => {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    await client.query("INSERT INTO imports (org_id, import_id, user_id, total_rows) VALUES ($1, $2, $3, 1)", [orgId, importId, userId]);
    await client.query("COMMIT");
  });
  await givePlan(orgId, "business", "canceled"); // canceled while the batch waited in the queue
  await handleImportMessage({ envelope: { orgId, userId, requestId: "t" }, importId, rows: [{ row: 1, cells: ["2026-11-29", "Zain Store", "Turmeric 200g", "3"] }] });
  const status = (await callTool(token, "get_import_status", { import_id: importId })).result.structuredContent;
  expect(status.status).toBe("refused");
  expect(status.refused_reason).toContain("plan no longer includes");
  expect(status.done).toBe(0);
});

test("a client with URL elicitation is sent to Stripe's page, never asked for card details", async () => {
  fakeStripe();
  const response = await open("/mcp", {
    method: "POST",
    headers: { Authorization: `Bearer ${adminA}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "tools/call", "Mcp-Name": "upgrade_plan" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "upgrade_plan",
        arguments: { plan: "business" },
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": { elicitation: { url: {} } },
        },
      },
    }),
  });
  const { result } = await readReply(response);
  expect(result.resultType).toBe("input_required");
  const request = result.inputRequests.checkout;
  expect(request.params.mode).toBe("url");
  // Company A already pays for Pro (from the test above), so this is Stripe's change-plan page. A new customer gets checkout.stripe.com.
  expect(request.params.url).toMatch(/^https:\/\/(billing|checkout)\.stripe\.com\//);
  expect(JSON.stringify(result)).not.toMatch(/card number|cvc|password/i);
});
