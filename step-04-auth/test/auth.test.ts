import { env } from "cloudflare:workers";
import { afterEach, expect, test, vi } from "vitest";
import { fetchClientMetadata, isTrustedApp } from "../src/client-metadata";
import { callTool, connect, open, post, readReply, send } from "./helpers";

afterEach(() => vi.restoreAllMocks());

async function userIdOf(email: string) {
  return env.DB.prepare("SELECT id FROM user WHERE email = ?").bind(email).first<string>("id");
}

// Puts one person into another person's company with the given role.
async function joinCompany(email: string, ownerEmail: string, role: string) {
  const orgId = await env.DB.prepare("SELECT organizationId FROM member WHERE userId = ? AND role = 'admin'")
    .bind(await userIdOf(ownerEmail))
    .first<string>("organizationId");
  await env.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)")
    .bind(crypto.randomUUID(), orgId, await userIdOf(email), role, new Date().toISOString())
    .run();
  return orgId;
}

test("without a valid token, the server says where to sign in", async () => {
  for (const token of ["", "made-up"]) {
    const reply = await send(token, "tools/list");
    expect(reply.status).toBe(401);
    expect(reply.headers.get("WWW-Authenticate")).toContain("/.well-known/oauth-protected-resource/mcp");
  }
  const document = await (await open("/.well-known/oauth-protected-resource/mcp")).json();
  expect(document).toMatchObject({ resource: "http://localhost/mcp", authorization_servers: ["http://localhost/api/auth"] });
});

test("a token that was changed is refused", async () => {
  const { token } = await connect("changed@example.com");
  const [head, body, signature] = token.split(".");
  const claims = JSON.parse(atob(body.replace(/-/g, "+").replace(/_/g, "/")));
  const forged = btoa(JSON.stringify({ ...claims, sub: "someone-else" })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  expect((await send(`${head}.${forged}.${signature}`, "tools/list")).status).toBe(401);
});

test("one person can't see, read or delete another person's note", async () => {
  const ana = await connect("ana@example.com");
  const ben = await connect("ben@example.com");
  const note = (await callTool(ana.token, "create_note", { customer: "Ana's shop", text: "Private" })).result.structuredContent;

  expect((await callTool(ben.token, "list_notes")).result.structuredContent.notes).toEqual([]);
  for (const tool of ["get_note", "delete_note"]) {
    expect((await callTool(ben.token, tool, { id: note.id })).result.isError).toBe(true);
  }
  expect((await readReply(await send(ben.token, "resources/list"))).result.resources).toEqual([]);
  const uri = `note://${note.id}`;
  expect((await readReply(await send(ben.token, "resources/read", { uri }, uri))).error).toBeTruthy();
  // It is still there for Ana.
  expect((await callTool(ana.token, "get_note", { id: note.id })).result.structuredContent).toEqual(note);
});

test("only an admin can list members, and a role change works at once", async () => {
  await connect("boss@example.com");
  const staff = await connect("staff@example.com");
  expect((await callTool(staff.token, "list_company_members")).result.structuredContent.members).toEqual([
    { name: "staff", email: "staff@example.com", role: "admin" },
  ]);

  await env.DB.prepare("UPDATE member SET role = 'member' WHERE userId = ?").bind(await userIdOf("staff@example.com")).run();
  const refused = await callTool(staff.token, "list_company_members");
  expect(refused.result.isError).toBe(true);
  expect(refused.result.content[0].text).toContain("403");
});

test("someone removed from a company loses access at once, and can't renew their token", async () => {
  const gone = await connect("gone@example.com");
  const renew = (refresh_token: string) =>
    open("/api/auth/oauth2/token", {
      method: "POST",
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token, client_id: gone.clientId }),
    });
  // Before: the token can be renewed.
  const renewed = await renew(gone.refreshToken);
  expect(renewed.status).toBe(200);
  const { refresh_token } = await renewed.json<{ refresh_token: string }>();

  await env.DB.prepare("DELETE FROM member WHERE userId = ?").bind(await userIdOf("gone@example.com")).run();
  expect((await send(gone.token, "tools/list")).status).toBe(403);
  expect((await renew(refresh_token)).status).toBe(400);
});

test("someone in two companies chooses one, and the notes stay apart", async () => {
  await connect("owner@example.com");
  const first = await connect("both@example.com");
  await callTool(first.token, "create_note", { customer: "Personal", text: "From my own company" });
  const orgId = await joinCompany("both@example.com", "owner@example.com", "member");

  // Choose the other company on the same browser session, then connect again from there.
  const second = await connect("both@example.com", orgId);
  expect((await callTool(second.token, "list_notes")).result.structuredContent.notes).toEqual([]);
  expect((await callTool(second.token, "list_company_members")).result.isError).toBe(true);
  expect((await callTool(first.token, "list_notes")).result.structuredContent.notes).toHaveLength(1);
});

test("nobody can choose a company they are not in", async () => {
  await connect("rival@example.com");
  const outsider = await connect("outsider@example.com");
  const rivalOrg = await env.DB.prepare("SELECT organizationId FROM member WHERE userId = ?")
    .bind(await userIdOf("rival@example.com"))
    .first<string>("organizationId");
  expect((await post("/api/auth/organization/set-active", { organizationId: rivalOrg }, outsider.cookie)).status).toBe(403);
});

test("the Allow page names the app, and refuses a link that was changed", async () => {
  const { consentPage, consentUrl, cookie } = await connect("page@example.com");
  expect(consentPage).toContain("Test app");
  expect(consentPage).toContain("app.example");
  consentUrl.searchParams.set("redirect_uri", "https://evil.example/");
  expect((await open(consentUrl.href, { cookie })).status).toBe(400);
});

test("an expired sign-in page is refused in a way the page can explain", async () => {
  const account = { name: "Late", email: "late@example.com", password: "a-test-password", oauth_query: "client_id=a&exp=1&sig=old" };
  const reply = await post("/api/auth/sign-up/email", account);
  expect(await reply.json()).toMatchObject({ error: "invalid_signature" });
  expect(await userIdOf("late@example.com")).toBeNull();
});

test("guessing passwords is slowed down", async () => {
  const guess = () =>
    open("/api/auth/sign-in/email", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Test-IP": "203.0.113.9" },
      body: JSON.stringify({ email: "ana@example.com", password: "wrong-password" }),
    });
  const statuses = [];
  for (let i = 0; i < 5; i++) statuses.push((await guess()).status);
  expect(statuses).toContain(429);
});

test("only trusted apps can introduce themselves by web address", () => {
  expect(isTrustedApp("https://claude.ai/oauth/mcp-oauth-client-metadata")).toBe(true);
  expect(isTrustedApp("https://chatgpt.com/oauth/client.json")).toBe(true);
  expect(isTrustedApp("https://claude.ai.evil.example/client.json")).toBe(false);
});

test.each([301, 302, 303, 307, 308])("an app's description that redirects (%i) is refused", async (status) => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status }));
  await expect(fetchClientMetadata("https://claude.ai/app.json")).rejects.toThrow("redirect");
});

test.each([200, 304])("an app's description with status %i is accepted", async (status) => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status }));
  expect((await fetchClientMetadata("https://claude.ai/app.json")).status).toBe(status);
});
