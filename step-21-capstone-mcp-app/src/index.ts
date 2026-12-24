// Stockroom Inventory: an AI-native inventory and purchasing app for small distributors and retailers.
// Staff run the stockroom by asking Claude or ChatGPT; the right screen appears in the chat.
import { env } from "cloudflare:workers";
import { requireMcpAuth } from "@better-auth/mcp";
import { type McpRequestContext, McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { COMPANY_CLAIM, createAuth } from "./auth";
import { registerCompanyTools } from "./company";
import { confirmationCodec } from "./confirm";
import { limitWrites, registerDraftTools } from "./draft";
import { checkClaims, guardTools, registerAuditTool } from "./guard";
import { registerInventoryTools } from "./inventory";
import { acceptInvitationPage, chooseCompanyPage, consentPage, signInPage } from "./pages";
import { resolveTenant, type TenantContext } from "./tenant";
import { registerWidgets } from "./widgets";

// The Durable Object and Workflow classes must be exported from the Worker's main module.
export { UserState } from "./user-state";
export { PurchaseOrderApproval } from "./po-workflow";

// Builds a new MCP server for every request, so one person's request never mixes with another's.
function createServer({ authInfo }: McpRequestContext) {
  const ctx = authInfo?.extra?.tenant as TenantContext | undefined;
  if (!ctx) throw new Error("Nobody is signed in.");
  // requestState.verify: confirmations' second rounds are checked with our HMAC codec before the tool runs.
  const server = new McpServer({ name: "stockroom-inventory", version: "1.0.0" }, { requestState: { verify: confirmationCodec(ctx).verify } });
  // First, so every tool after them is audited and logged, and every write tool checks the rate limit.
  guardTools(server, ctx);
  limitWrites(server, ctx);
  registerInventoryTools(server, ctx);
  registerDraftTools(server, ctx);
  registerCompanyTools(server, ctx);
  registerAuditTool(server, ctx);
  registerWidgets(server);
  return server;
}

const handler = createMcpHandler(createServer);

// Checks the token, works out the tenant context, then lets the request through to the tools.
function handleMcp(request: Request) {
  if (request.method === "OPTIONS") return handler.fetch(request);
  const resource = `${env.BETTER_AUTH_URL}/mcp`;
  const protectedHandler = requireMcpAuth(
    createAuth(env),
    async (checkedRequest, token) => {
      // Issuer, audience (this server only) and expiry. A token for another service is refused.
      const refused = checkClaims(token, env.BETTER_AUTH_URL);
      if (refused) {
        return Response.json({ error: "invalid_token", error_description: refused }, { status: 401, headers: { "WWW-Authenticate": `Bearer error="invalid_token", resource_metadata="${env.BETTER_AUTH_URL}/.well-known/oauth-protected-resource/mcp"` } });
      }
      // The company comes only from the verified token; membership and role are checked now, every request.
      const tenant = await resolveTenant(token.sub, token[COMPANY_CLAIM]);
      if (!tenant) return Response.json({ error: "You are no longer in this company. Connect again to choose another." }, { status: 403 });
      return handler.fetch(checkedRequest, { authInfo: { token: "checked", clientId: String(token.azp), scopes: [], extra: { tenant } } });
    },
    { resource },
  );
  return protectedHandler(request);
}

export default {
  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === "/mcp") return handleMcp(request);
    if (pathname === "/sign-in") return signInPage();
    if (pathname === "/choose-company") return chooseCompanyPage(request, createAuth(env));
    if (pathname === "/consent") return consentPage(request, createAuth(env));
    if (pathname === "/accept-invitation") return acceptInvitationPage(request, createAuth(env));
    if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/")) return createAuth(env).handler(request);
    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
