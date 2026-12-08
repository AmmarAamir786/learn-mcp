import { env } from "cloudflare:workers";
import { requireMcpAuth } from "@better-auth/mcp";
import { type McpRequestContext, McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { COMPANY_CLAIM, createAuth, getRole, type Role } from "./auth";
import { chooseCompanyPage, consentPage, signInPage } from "./pages";
import { registerSalesTools } from "./sales";

// Who is calling. It comes from the checked token and the database, never from what the model sends.
type Caller = { userId: string; orgId: string; role: Role };

// Builds a new MCP server. The handler below calls this for every request,
// so one person's request can never mix with another's.
function createServer({ authInfo }: McpRequestContext) {
  // The code at the bottom of this file sets the caller. Without one, nothing works.
  const caller = authInfo?.extra?.caller as Caller | undefined;
  if (!caller) throw new Error("Nobody is signed in.");

  const server = new McpServer({ name: "learn-mcp-step-06", version: "1.0.0" });

  registerSalesTools(server, { orgId: caller.orgId });

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the people in the user's company with their email and role. Only company admins can use it. Use it when the user asks who is in their company or who the admins are.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        members: z.array(z.object({ name: z.string(), email: z.string(), role: z.string() })),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async () => {
      if (caller.role !== "admin") {
        return {
          isError: true,
          content: [{ type: "text", text: "403 Forbidden: only company admins can list members. Ask an admin of your company." }],
        };
      }
      const { results: members } = await env.DB.prepare(
        "SELECT user.name, user.email, member.role FROM member JOIN user ON user.id = member.userId WHERE member.organizationId = ? ORDER BY user.name LIMIT 100",
      )
        .bind(caller.orgId)
        .all<{ name: string; email: string; role: string }>();
      return {
        content: [{ type: "text", text: members.map((member) => `- ${member.name} (${member.email}): ${member.role}`).join("\n") }],
        structuredContent: { members },
      };
    },
  );

  return server;
}

// Created once, when the Worker starts. It holds no request data.
const handler = createMcpHandler(createServer);

// Checks the token, finds out who is calling, then lets the request through to the tools.
function handleMcp(request: Request) {
  // Browsers send this question before the real request. It carries no token and no data.
  if (request.method === "OPTIONS") return handler.fetch(request);

  const resource = `${env.BETTER_AUTH_URL}/mcp`;
  // Without a valid token, requireMcpAuth replies 401 and says where to sign in.
  const protectedHandler = requireMcpAuth(
    createAuth(env),
    async (checkedRequest, token) => {
      const userId = token.sub;
      const orgId = token[COMPANY_CLAIM];
      // The role is looked up every time, so removing someone works on their very next request.
      const role = userId && typeof orgId === "string" ? await getRole(env.DB, userId, orgId) : null;
      if (!userId || typeof orgId !== "string" || !role) {
        return Response.json({ error: "You are no longer in this company. Connect again to choose another." }, { status: 403 });
      }
      const caller: Caller = { userId, orgId, role };
      return handler.fetch(checkedRequest, {
        authInfo: { token: "checked", clientId: String(token.azp), scopes: [], extra: { caller } },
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
    if (pathname === "/choose-company") return chooseCompanyPage(request, createAuth(env));
    if (pathname === "/consent") return consentPage(request, createAuth(env));
    // Better Auth answers these: sign-in, tokens, and the documents that tell apps where to sign in.
    if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/")) {
      return createAuth(env).handler(request);
    }
    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
