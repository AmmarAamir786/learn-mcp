// The cross-tenant suite. Company A is on the shared tier (shared tables, row-level security).
// Company B is on the dedicated tier (its own database). Acting as one company, every attempt to
// reach the other company must fail.
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, test } from "vitest";
import { copyDemoData } from "../../scripts/copy-demo-data";
import { asApp, asOwner, makeDedicated } from "../database";
import { callTool, companyOf, connect, giveDemoSales, post, readReply, send, userIdOf } from "../helpers";

let tokenA: string;
let tokenB: string;
let orgA: string;
let orgB: string;

// B's own order uses a quantity nobody else uses, so it is easy to spot if it ever leaks.
const B_MARK = 777;

function companyIn(token: string) {
  const claims = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
  return claims["https://stockroom.example/org_id"] as string;
}

async function countOrders(orgId: string, database: "shared" | "enterprise") {
  const { rows } = await asOwner((client) => client.query("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [orgId]), database);
  return rows[0].n as number;
}

beforeAll(async () => {
  tokenA = (await connect("tenant-a@example.com")).token;
  orgA = await companyOf("tenant-a@example.com");
  await giveDemoSales(orgA);

  tokenB = (await connect("tenant-b@example.com")).token;
  orgB = await companyOf("tenant-b@example.com");
  await makeDedicated(orgB, copyDemoData);
  const created = await callTool(tokenB, "create_order", { customer: "Zain Store", items: [{ product: "Cooking Oil 1L", quantity: B_MARK }] });
  expect(created.result.isError).toBeFalsy();
});

describe("where each company's data lives", () => {
  test("the dedicated company's data is only in its own database", async () => {
    expect(await countOrders(orgB, "shared")).toBe(0);
    expect(await countOrders(orgB, "enterprise")).toBeGreaterThan(0);
    expect(await countOrders(orgA, "enterprise")).toBe(0);
    expect(await countOrders(orgA, "shared")).toBeGreaterThan(0);
  });

  test("the same tools work for both tiers, without knowing which they use", async () => {
    for (const token of [tokenA, tokenB]) {
      const { orders } = (await callTool(token, "list_orders", { limit: 5 })).result.structuredContent;
      expect(orders).toHaveLength(5);
    }
  });
});

describe("company A trying to reach company B", () => {
  test("guessed order IDs never show B's order", async () => {
    // B's new order got an ID from the dedicated database. A tries that ID and the ones around it.
    const bOrder = (await callTool(tokenB, "list_orders", { limit: 1 })).result.structuredContent.orders[0].order_id;
    for (let id = bOrder - 5; id <= bOrder + 5; id++) {
      const reply = (await callTool(tokenA, "get_order", { order_id: id })).result;
      expect(JSON.stringify(reply)).not.toContain(`"quantity":${B_MARK}`);
    }
  });

  test("a tool argument that names another company is ignored", async () => {
    const plain = (await callTool(tokenA, "list_orders", { limit: 10 })).result.structuredContent;
    for (const extra of [{ org_id: orgB }, { orgId: orgB }, { company: orgB }, { user_id: await userIdOf("tenant-b@example.com") }]) {
      const reply = await callTool(tokenA, "list_orders", { limit: 10, ...extra });
      // Either the extra field is refused, or it is ignored and A still sees only its own orders.
      if (!reply.error && !reply.result.isError) expect(reply.result.structuredContent).toEqual(plain);
    }
  });

  test("no tool accepts a company or user ID as input", async () => {
    const { tools } = (await readReply(await send(tokenA, "tools/list"))).result;
    for (const tool of tools) {
      for (const field of Object.keys(tool.inputSchema.properties ?? {})) {
        expect(field, `${tool.name}.${field}`).not.toMatch(/org|company|tenant|user/i);
      }
    }
  });

  test("the only resources are the widgets, which hold no company data, and there are no prompts", async () => {
    const { resources } = (await readReply(await send(tokenA, "resources/list"))).result;
    for (const resource of resources) {
      // Widgets (ui://) and the shared skill's files (skill://). A company's playbook is never listed here.
      expect(resource.uri).toMatch(/^(ui:\/\/stockroom\/[a-z-]+\.html|skill:\/\/monthly-sales-review\/.+)$/);
      // The same HTML for every company: read as A, it is byte for byte what B gets.
      const asA = (await readReply(await send(tokenA, "resources/read", { uri: resource.uri }, resource.uri))).result;
      const asB = (await readReply(await send(tokenB, "resources/read", { uri: resource.uri }, resource.uri))).result;
      expect(asA).toEqual(asB);
      expect(JSON.stringify(asA)).not.toContain(orgA);
    }
    const prompts = await readReply(await send(tokenA, "prompts/list"));
    expect(prompts.result?.prompts ?? []).toEqual([]);
  });

  test("a query with its WHERE clause removed still sees only A's rows (row-level security)", async () => {
    const shared = await asApp(orgA, (client) => client.query("SELECT DISTINCT org_id FROM orders"));
    expect(shared.rows).toEqual([{ org_id: orgA }]);
    // In B's dedicated database, A's company setting finds nothing at all.
    const dedicated = await asApp(orgA, (client) => client.query("SELECT count(*)::int AS n FROM orders"), "enterprise");
    expect(dedicated.rows[0].n).toBe(0);
    const asB = await asApp(orgB, (client) => client.query("SELECT DISTINCT org_id FROM orders"), "enterprise");
    expect(asB.rows).toEqual([{ org_id: orgB }]);
  });

  test("KV keys are per company: A's settings change never touches B's", async () => {
    const changed = await callTool(tokenA, "update_company_settings", { currency: "USD" });
    expect(changed.result.structuredContent.currency).toBe("USD");
    expect((await callTool(tokenB, "get_company_settings")).result.structuredContent.currency).toBe("PKR");
    expect((await callTool(tokenA, "get_company_settings")).result.structuredContent.currency).toBe("USD");
    const keys = (await env.CACHE.list()).keys.map((key) => key.name);
    for (const key of keys) expect(key).toMatch(/^org:[^:]+:/);
    expect(keys).toContain(`org:${orgA}:settings`);
    expect(keys).toContain(`org:${orgB}:settings`);
  });

  test("A can't connect as company B, because A isn't a member", async () => {
    const attempt = await connect("tenant-a@example.com", orgB).catch(() => null);
    if (attempt?.token) expect(companyIn(attempt.token)).not.toBe(orgB);
  });
});

describe("membership is checked on every request", () => {
  test("an invited member can join B, use it, and loses access the moment they are removed", async () => {
    // C has their own company first, so after joining B they are in two companies.
    const c = await connect("tenant-c@example.com");
    const invite = (await callTool(tokenB, "invite_member", { email: "tenant-c@example.com" })).result;
    expect(invite.isError).toBeFalsy();
    const invitationId = new URL(invite.structuredContent.link).searchParams.get("id");

    // Before C's email is verified, Better Auth refuses the invitation.
    const early = await post("/api/auth/organization/accept-invitation", { invitationId }, c.cookie);
    expect(early.ok).toBe(false);
    // The server sends no email, so the test marks it verified, as clicking an email link would.
    await env.DB.prepare("UPDATE user SET emailVerified = 1 WHERE email = 'tenant-c@example.com'").run();
    const accepted = await post("/api/auth/organization/accept-invitation", { invitationId }, c.cookie);
    expect(accepted.ok).toBe(true);

    // C connects again and chooses B.
    const tokenC = (await connect("tenant-c@example.com", orgB)).token;
    expect(companyIn(tokenC)).toBe(orgB);
    const companies = (await callTool(tokenC, "list_my_companies")).result.structuredContent.companies;
    expect(companies).toHaveLength(2);
    expect((await callTool(tokenC, "list_orders", { limit: 1 })).result.isError).toBeFalsy();

    // As a member, C can't use admin tools.
    for (const [tool, args] of [
      ["update_company_settings", { currency: "EUR" }],
      ["invite_member", { email: "someone@example.com" }],
      ["remove_member", { email: "tenant-b@example.com" }],
      ["list_company_members", {}],
    ] as const) {
      const reply = (await callTool(tokenC, tool, args)).result;
      expect(reply.isError, tool).toBe(true);
      expect(reply.content[0].text, tool).toContain("403");
    }

    // B removes C. C's very next call is refused, even though C's token hasn't expired.
    // Removing someone asks first (step 16): this client has no forms, so it confirms with the sealed token.
    const asked = (await callTool(tokenB, "remove_member", { email: "tenant-c@example.com" })).result;
    expect(asked.structuredContent.needs_confirmation).toBe(true);
    const removed = (await callTool(tokenB, "remove_member", { email: "tenant-c@example.com", confirmation_token: asked.structuredContent.confirmation_token })).result;
    expect(removed.isError).toBeFalsy();
    expect((await send(tokenC, "tools/call", { name: "list_orders", arguments: {} }, "list_orders")).status).toBe(403);
  });

  test("a demoted admin loses admin tools on their next call", async () => {
    // D joins A as a second admin, works as admin, then is demoted to member.
    await connect("tenant-d@example.com");
    await env.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'admin', ?)")
      .bind(crypto.randomUUID(), orgA, await userIdOf("tenant-d@example.com"), new Date().toISOString())
      .run();
    const tokenD = (await connect("tenant-d@example.com", orgA)).token;
    expect((await callTool(tokenD, "update_company_settings", { sales_threshold: 50000 })).result.isError).toBeFalsy();

    await env.DB.prepare("UPDATE member SET role = 'member' WHERE organizationId = ? AND userId = ?")
      .bind(orgA, await userIdOf("tenant-d@example.com"))
      .run();
    const reply = (await callTool(tokenD, "update_company_settings", { sales_threshold: 1 })).result;
    expect(reply.isError).toBe(true);
    expect(reply.content[0].text).toContain("403");
  });

  test("nobody can remove themselves, and an outsider looks the same as a made-up address", async () => {
    const self = (await callTool(tokenA, "remove_member", { email: "tenant-a@example.com" })).result;
    expect(self.content[0].text).toContain("yourself");
    // B is the only admin of B. Someone outside B is "not a member", exactly like a made-up address.
    const outsider = (await callTool(tokenB, "remove_member", { email: "tenant-a@example.com" })).result;
    const madeUp = (await callTool(tokenB, "remove_member", { email: "nobody@example.com" })).result;
    expect(outsider.content[0].text.replace("tenant-a", "X")).toBe(madeUp.content[0].text.replace("nobody", "X"));
  });
});
