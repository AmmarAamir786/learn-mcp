import { env, exports } from "cloudflare:workers";
import { copyDemoData } from "../scripts/copy-demo-data";
import { asOwner } from "./database";

const CALLBACK = "https://app.example/callback";

// Opens a page or address on our server, the way a browser would.
export function open(path: string, init: RequestInit & { cookie?: string } = {}) {
  const { cookie, ...rest } = init;
  const headers = new Headers(rest.headers);
  headers.set("Host", "localhost");
  headers.set("Origin", "http://localhost");
  // A different address each time, so the limit on password guessing doesn't stop the tests.
  const random = () => Math.floor(Math.random() * 256);
  headers.set("CF-Connecting-IP", headers.get("X-Test-IP") ?? `10.${random()}.${random()}.${random()}`);
  if (cookie) headers.set("Cookie", cookie);
  return exports.default.fetch(new URL(path, "http://localhost"), { ...rest, headers, redirect: "manual" });
}

export function post(path: string, data: unknown, cookie?: string) {
  return open(path, { method: "POST", body: JSON.stringify(data), headers: { "Content-Type": "application/json" }, cookie });
}

function cookiesOf(response: Response) {
  return response.headers.getSetCookie().map((cookie) => cookie.split(";")[0]).join("; ");
}

async function sha256(text: string) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return btoa(String.fromCharCode(...new Uint8Array(hash))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// Goes through the whole sign-in, as Claude or ChatGPT and a person would, and returns the app's token.
// With "orgId", the person is in several companies and chooses that one.
export async function connect(email: string, orgId?: string | null) {
  // 1. The app introduces itself.
  const registered = await post("/api/auth/oauth2/register", {
    client_name: "Test app",
    redirect_uris: [CALLBACK],
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
  });
  const { client_id } = await registered.json<{ client_id: string }>();

  // 2. The app sends the person's browser to our server, which shows the sign-in page.
  const verifier = crypto.randomUUID() + crypto.randomUUID();
  const authorizeUrl = `/api/auth/oauth2/authorize?${new URLSearchParams({
    response_type: "code",
    client_id,
    redirect_uri: CALLBACK,
    scope: "openid profile email offline_access",
    state: "test",
    code_challenge: await sha256(verifier),
    code_challenge_method: "S256",
    resource: "http://localhost/mcp",
  })}`;
  const toSignIn = await open(authorizeUrl);
  const signInUrl = new URL(toSignIn.headers.get("Location") ?? "", "http://localhost");

  // 3. The person creates an account, or signs in if they have one.
  const account = { email, password: "a-test-password", oauth_query: signInUrl.search.slice(1) };
  let signedIn = await post("/api/auth/sign-up/email", { ...account, name: email.split("@")[0] });
  if (!signedIn.ok) signedIn = await post("/api/auth/sign-in/email", account);
  const cookie = cookiesOf(signedIn);
  let next = await signedIn.json<{ url: string }>();
  if (orgId) {
    const oauth_query = new URL(next.url, "http://localhost").search.slice(1);
    await post("/api/auth/organization/set-active", { organizationId: orgId }, cookie);
    next = await (await post("/api/auth/oauth2/continue", { postLogin: true, oauth_query }, cookie)).json();
  }

  // 4. The person allows the app.
  const consentUrl = new URL(next.url, "http://localhost");
  const consent = await open(consentUrl.href, { cookie });
  const allowed = await post("/api/auth/oauth2/consent", { accept: true, oauth_query: consentUrl.search.slice(1) }, cookie);
  const { url } = await allowed.json<{ url: string }>();

  // 5. The app swaps its one-time code for a token.
  const code = new URL(url).searchParams.get("code") ?? "";
  const tokens = await open("/api/auth/oauth2/token", {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      client_id,
      redirect_uri: CALLBACK,
      code_verifier: verifier,
      resource: "http://localhost/mcp",
    }),
  });
  const reply = await tokens.json<{ access_token: string; refresh_token: string }>();
  return { token: reply.access_token, refreshToken: reply.refresh_token, clientId: client_id, cookie, consentUrl, consentPage: await consent.text() };
}

const PROTOCOL_VERSION = "2026-07-28";

// Sends one request to our tools with a person's token, as Claude or ChatGPT would.
// "name" is the tool, prompt or resource address being used, if there is one.
export async function send(token: string, method: string, params: Record<string, unknown> = {}, name?: string) {
  const response = await open("/mcp", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": PROTOCOL_VERSION,
      "Mcp-Method": method,
      ...(name ? { "Mcp-Name": name } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  return response;
}

// Reads a whole reply: plain JSON, or an event stream whose "data:" line holds the JSON.
export async function readReply(response: Response) {
  const body = await response.text();
  const data = body.split("\n").find((line) => line.startsWith("data:"));
  return JSON.parse(data ? data.slice(5) : body);
}

export async function callTool(token: string, name: string, args: Record<string, unknown> = {}) {
  return readReply(await send(token, "tools/call", { name, arguments: args }, name));
}

export async function userIdOf(email: string) {
  return env.DB.prepare("SELECT id FROM user WHERE email = ?").bind(email).first<string>("id");
}

// The ID of the company a person got when they first signed in.
export async function companyOf(email: string) {
  const orgId = await env.DB.prepare("SELECT organizationId FROM member WHERE userId = ? ORDER BY createdAt LIMIT 1")
    .bind(await userIdOf(email))
    .first<string>("organizationId");
  if (!orgId) throw new Error(`${email} has no company.`);
  return orgId;
}

export async function giveDemoSales(orgId: string) {
  await asOwner((client) => copyDemoData(client, orgId));
  // From step 20, a company on the Free plan can't import or run reports, and has 300 calls a month.
  // Test companies with the demo sales get the Business plan, so the earlier steps' tests still apply.
  await givePlan(orgId, "business");
}

export async function givePlan(orgId: string, planId: "free" | "pro" | "business", status: "active" | "canceled" = "active") {
  await asOwner(async (client) => {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    await client.query(
      `INSERT INTO company_plans (org_id, plan_id, status) VALUES ($1, $2, $3)
       ON CONFLICT (org_id) DO UPDATE SET plan_id = $2, status = $3`,
      [orgId, planId, status],
    );
    await client.query("COMMIT");
  });
  await env.CACHE.delete(`org:${orgId}:plan`);
}
