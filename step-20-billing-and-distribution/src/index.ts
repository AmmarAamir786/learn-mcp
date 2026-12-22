import { env } from "cloudflare:workers";
import { requireMcpAuth } from "@better-auth/mcp";
import { type McpRequestContext, McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { COMPANY_CLAIM, createAuth } from "./auth";
import { handleStripeWebhook, meterUsage, registerBillingTools } from "./billing";
import { registerCompanyTools } from "./company";
import { registerDashboard } from "./dashboard";
import { confirmationCodec } from "./confirm";
import { limitWrites, registerDraftTools } from "./draft";
import { announceAllCompanies, type EventsMessage, giveUpOnCompanyEvents, publishCompanyEvents, registerEvents } from "./events";
import { checkClaims, guardTools, registerAuditTool } from "./guard";
import { consumeImports, type ImportMessage, registerImportTools } from "./imports";
import { acceptInvitationPage, billingPage, chooseCompanyPage, consentPage, signInPage } from "./pages";
import { registerReportTools } from "./reports";
import { registerSalesTools } from "./sales";
import { registerSearchTools } from "./search";
import { registerSkills } from "./skills";
import { resolveTenant, type TenantContext } from "./tenant";
import { registerWidgets } from "./widgets";

// The Durable Object class must be exported from the Worker's main module.
export { UserState } from "./user-state";
// So is the Workflow class.
export { GenerateSalesReport } from "./report-workflow";
// And the per-company Durable Object that holds webhook subscriptions.
export { CompanyEvents } from "./events";
// And the per-company usage counter (step 20).
export { CompanyUsage } from "./billing";

// Builds a new MCP server. The handler below calls this for every request,
// so one person's request can never mix with another's.
function createServer({ authInfo }: McpRequestContext) {
  // handleMcp (below) works out the tenant context once and passes it in. Without one, nothing works.
  const ctx = authInfo?.extra?.tenant as TenantContext | undefined;
  if (!ctx) throw new Error("Nobody is signed in.");

  // requestState.verify: the SDK checks every echoed requestState (a confirmation's second round) with
  // our HMAC codec BEFORE the tool runs, and refuses a missing, changed, expired or other user's state.
  const server = new McpServer({ name: "learn-mcp-step-20", version: "1.0.0" }, { requestState: { verify: confirmationCodec(ctx).verify } });
  // First, so every tool registered after them is audited, and every write tool checks the rate limit.
  guardTools(server, ctx);
  limitWrites(server, ctx);
  // And every tool's call counts against the company's monthly plan limit (step 20).
  meterUsage(server, ctx);
  registerSalesTools(server, ctx);
  registerCompanyTools(server, ctx);
  registerSearchTools(server, ctx);
  registerWidgets(server);
  registerSkills(server, ctx);
  registerDraftTools(server, ctx);
  registerImportTools(server, ctx);
  registerReportTools(server, ctx);
  registerEvents(server, ctx);
  registerAuditTool(server, ctx);
  registerDashboard(server, ctx);
  registerBillingTools(server, ctx);
  return server;
}

// Created once, when the Worker starts. It holds no request data.
const handler = createMcpHandler(createServer);

// Checks the token, works out the tenant context, then lets the request through to the tools.
function handleMcp(request: Request) {
  // Browsers send this question before the real request. It carries no token and no data.
  if (request.method === "OPTIONS") return handler.fetch(request);

  const resource = `${env.BETTER_AUTH_URL}/mcp`;
  // Without a valid token, requireMcpAuth replies 401 and says where to sign in.
  const protectedHandler = requireMcpAuth(
    createAuth(env),
    async (checkedRequest, token) => {
      // Issuer, audience (this server only) and expiry. A token for another service is refused.
      const refused = checkClaims(token, env.BETTER_AUTH_URL);
      if (refused) {
        return Response.json({ error: "invalid_token", error_description: refused }, { status: 401, headers: { "WWW-Authenticate": `Bearer error="invalid_token", resource_metadata="${env.BETTER_AUTH_URL}/.well-known/oauth-protected-resource/mcp"` } });
      }
      // The company comes only from the verified token, chosen when the person connected.
      // Membership and role are checked against the database now, on every request.
      const tenant = await resolveTenant(token.sub, token[COMPANY_CLAIM]);
      if (!tenant) {
        return Response.json({ error: "You are no longer in this company. Connect again to choose another." }, { status: 403 });
      }
      return handler.fetch(checkedRequest, {
        authInfo: { token: "checked", clientId: String(token.azp), scopes: [], extra: { tenant } },
      });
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
    // Stripe calls this after a payment or a cancellation. It trusts only Stripe's signature.
    if (pathname === "/stripe/webhook" && request.method === "POST") return handleStripeWebhook(request);
    if (pathname === "/billing" || pathname === "/billing/done") return billingPage(new URL(request.url));
    if (pathname === "/choose-company") return chooseCompanyPage(request, createAuth(env));
    if (pathname === "/consent") return consentPage(request, createAuth(env));
    if (pathname === "/accept-invitation") return acceptInvitationPage(request, createAuth(env));
    // Better Auth answers these: sign-in, tokens, and the documents that tell apps where to sign in.
    if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/")) {
      return createAuth(env).handler(request);
    }
    return new Response("Not found", { status: 404 });
  },
  // Cloudflare calls this with batches of messages from the order-imports queue and its dead-letter queue.
  async queue(batch) {
    if (batch.queue.includes("-events")) return consumeEvents(batch as MessageBatch<EventsMessage>);
    await consumeImports(batch as MessageBatch<ImportMessage>);
  },
  // Every 6 hours: re-announce every company, so no event waits for ever if its queue message was lost.
  async scheduled(_controller, _env, ctx) {
    ctx.waitUntil(announceAllCompanies());
  },
} satisfies ExportedHandler<Env, ImportMessage | EventsMessage>;

// The events queue: publish each company's new events. Failures retry; after 3 tries the dead-letter
// queue's consumer marks them published so newer events aren't held up (they stay readable by poll).
async function consumeEvents(batch: MessageBatch<EventsMessage>) {
  for (const message of batch.messages) {
    try {
      if (batch.queue.endsWith("-dlq")) await giveUpOnCompanyEvents(message.body.orgId);
      else await publishCompanyEvents(message.body.orgId);
      message.ack();
    } catch (error) {
      console.error(JSON.stringify({ queue: batch.queue, error: "events_retry", attempt: message.attempts, message: (error as Error).message }));
      message.retry({ delaySeconds: Math.min(300, 30 * message.attempts) });
    }
  }
}
