// Company tools: who is in the company, the company's settings, and inviting or removing people.
// Every tool takes the tenant context from the verified token. None accepts a company or user ID as input.
import { env } from "cloudflare:workers";
import type { CallToolResult, McpServer, ServerContext } from "@modelcontextprotocol/server";
import { confirmationTokenField, requireConfirmation } from "./confirm";
import { z } from "zod";
import { createAuth } from "./auth";
import { forTenant } from "./db";
import { type TenantContext, tenantKey } from "./tenant";

const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

function problem(text: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text }] };
}

// The same words for every admin-only tool, so members know what to do.
const ADMINS_ONLY = "403 Forbidden: only company admins can do this. Ask an admin of your company.";

// Runs a tool's work, and turns an unexpected failure into a short, safe message.
// The log keeps only the tool's name, the error code and the request ID: never names, emails or rows.
function safely<Args>(ctx: TenantContext, tool: string, work: (args: Args, request: ServerContext) => Promise<CallToolResult>) {
  return async (args: Args, request: ServerContext): Promise<CallToolResult> => {
    try {
      return await work(args, request);
    } catch (error) {
      const code = (error as { code?: string }).code ?? "unknown";
      console.error(JSON.stringify({ tool, error: "tool_failed", code, org: ctx.orgId, requestId: ctx.requestId }));
      return problem("Something went wrong on the server, so nothing was changed. Please try again in a moment.");
    }
  };
}

const CURRENCIES = ["PKR", "USD", "AED", "GBP", "EUR"] as const;
const settingsSchema = z.object({
  currency: z.enum(CURRENCIES),
  fiscal_year_start_month: z.number().int().min(1).max(12),
  sales_threshold: z.number().min(0),
});
type Settings = z.infer<typeof settingsSchema>;
const DEFAULT_SETTINGS: Settings = { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 0 };

// Settings change rarely and are read often, so they are cached in KV for a while.
const SETTINGS_CACHE_SECONDS = 300;

async function readSettings(ctx: TenantContext) {
  const key = tenantKey(ctx, "settings");
  const cached = await env.CACHE.get<Settings>(key, "json");
  if (cached) return { settings: cached, from: "cache" as const };
  const { rows } = await forTenant(ctx, (client) =>
    client.query<Settings>(
      "SELECT currency, fiscal_year_start_month, sales_threshold::float8 AS sales_threshold FROM company_settings WHERE org_id = $1",
      [ctx.orgId],
    ),
  );
  const settings = rows[0] ?? DEFAULT_SETTINGS;
  await env.CACHE.put(key, JSON.stringify(settings), { expirationTtl: SETTINGS_CACHE_SECONDS });
  return { settings, from: "database" as const };
}

function settingsText(settings: Settings) {
  const month = new Date(2000, settings.fiscal_year_start_month - 1, 1).toLocaleString("en", { month: "long" });
  return `Currency: ${settings.currency}\nFinancial year starts: ${month}\nMonthly sales threshold: ${settings.sales_threshold || "not set"}`;
}

export function registerCompanyTools(server: McpServer, ctx: TenantContext) {
  server.registerTool(
    "list_my_companies",
    {
      title: "List my companies",
      description:
        "List every company the user belongs to, their role in each, and which one this connection is working in. A connection always works in one company. To work in another, the user must disconnect and connect this app again, and choose that company when asked.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        companies: z.array(z.object({ name: z.string(), role: z.string(), current: z.boolean() })),
      }),
      annotations: readOnly,
    },
    safely(ctx, "list_my_companies", async () => {
      const { results } = await env.DB.prepare(
        "SELECT organization.id, organization.name, member.role FROM member JOIN organization ON organization.id = member.organizationId WHERE member.userId = ? ORDER BY organization.name",
      )
        .bind(ctx.userId)
        .all<{ id: string; name: string; role: string }>();
      const companies = results.map((row) => ({ name: row.name, role: row.role, current: row.id === ctx.orgId }));
      const lines = companies.map((c) => `- ${c.name} (${c.role})${c.current ? " ← this connection" : ""}`);
      const hint = companies.length > 1 ? "\nTo work in another company, disconnect and connect again, then choose it." : "";
      return { content: [{ type: "text", text: `${lines.join("\n")}${hint}` }], structuredContent: { companies } };
    }),
  );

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
      annotations: readOnly,
    },
    safely(ctx, "list_company_members", async () => {
      if (ctx.role !== "admin") return problem(ADMINS_ONLY);
      const { results: members } = await env.DB.prepare(
        "SELECT user.name, user.email, member.role FROM member JOIN user ON user.id = member.userId WHERE member.organizationId = ? ORDER BY user.name LIMIT 100",
      )
        .bind(ctx.orgId)
        .all<{ name: string; email: string; role: string }>();
      return {
        content: [{ type: "text", text: members.map((member) => `- ${member.name} (${member.email}): ${member.role}`).join("\n") }],
        structuredContent: { members },
      };
    }),
  );

  server.registerTool(
    "get_company_settings",
    {
      title: "Get company settings",
      description:
        "Show the user's company settings: its currency, the month its financial year starts, and the order total above which an order counts as large. Any member can read them.",
      inputSchema: z.object({}),
      outputSchema: settingsSchema,
      annotations: readOnly,
    },
    safely(ctx, "get_company_settings", async () => {
      const { settings } = await readSettings(ctx);
      return { content: [{ type: "text", text: settingsText(settings) }], structuredContent: settings };
    }),
  );

  server.registerTool(
    "update_company_settings",
    {
      title: "Update company settings",
      description:
        "Change one or more of the user's company settings. Only company admins can. Give only the settings to change. Only call it when the user asked for the change.",
      inputSchema: z.object({
        currency: z.enum(CURRENCIES).optional().describe("The company's currency."),
        fiscal_year_start_month: z.number().int().min(1).max(12).optional().describe("The month the financial year starts, 1 to 12 (7 = July)."),
        sales_threshold: z.number().min(0).max(1_000_000_000).optional().describe("The monthly sales total that, once this month's sales cross it, sends one sales.threshold_reached event. 0 means not set."),
      }),
      outputSchema: settingsSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    safely(ctx, "update_company_settings", async (changes) => {
      if (ctx.role !== "admin") return problem(ADMINS_ONLY);
      if (Object.values(changes).every((value) => value === undefined)) return problem("Say which setting to change: currency, fiscal_year_start_month or sales_threshold.");
      const { settings: current } = await readSettings(ctx);
      const settings = { ...current, ...Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== undefined)) } as Settings;
      await forTenant(ctx, (client) =>
        client.query(
          `INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (org_id) DO UPDATE SET currency = $2, fiscal_year_start_month = $3, sales_threshold = $4, updated_by = $5, updated_at = now()`,
          [ctx.orgId, settings.currency, settings.fiscal_year_start_month, settings.sales_threshold, ctx.userId],
        ),
      );
      // Clear the cached copy, so the next read gets the new settings from the database.
      await env.CACHE.delete(tenantKey(ctx, "settings"));
      return { content: [{ type: "text", text: `Saved.\n${settingsText(settings)}` }], structuredContent: settings };
    }),
  );

  server.registerTool(
    "invite_member",
    {
      title: "Invite a member",
      description:
        "Invite someone to the user's company by email, as a member or an admin. Only company admins can. It returns a link for the invited person to open and accept while signed in with that email. The server sends no email, so give the user the link to pass on.",
      inputSchema: z.object({
        email: z.email().max(254).describe("The invited person's email address."),
        role: z.enum(["member", "admin"]).default("member").describe("Their role in the company. Default member."),
      }),
      outputSchema: z.object({ email: z.string(), role: z.string(), link: z.string(), expires: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    safely(ctx, "invite_member", async ({ email, role }) => {
      if (ctx.role !== "admin") return problem(ADMINS_ONLY);
      const address = email.toLowerCase();
      const member = await env.DB.prepare(
        "SELECT 1 FROM member JOIN user ON user.id = member.userId WHERE member.organizationId = ? AND lower(user.email) = ?",
      )
        .bind(ctx.orgId, address)
        .first();
      if (member) return problem(`${address} is already in this company.`);

      // Written through Better Auth's own database adapter, inside this company only.
      const { adapter } = await createAuth(env).$context;
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
      const pending = await adapter.findOne<{ id: string }>({
        model: "invitation",
        where: [
          { field: "organizationId", value: ctx.orgId },
          { field: "email", value: address },
          { field: "status", value: "pending" },
        ],
      });
      const invitation =
        pending ??
        (await adapter.create<Record<string, unknown>, { id: string }>({
          model: "invitation",
          data: { organizationId: ctx.orgId, email: address, role, status: "pending", expiresAt, createdAt: new Date(), inviterId: ctx.userId },
        }));
      if (pending) await adapter.update({ model: "invitation", where: [{ field: "id", value: pending.id }], update: { role, expiresAt } });

      const link = `${env.BETTER_AUTH_URL}/accept-invitation?id=${encodeURIComponent(invitation.id)}`;
      const expires = expiresAt.toISOString().slice(0, 10);
      const text = `Invited ${address} as ${role}. Send them this link. They open it, sign in with that email, and accept:\n${link}\nThe link works until ${expires}.`;
      return { content: [{ type: "text", text }], structuredContent: { email: address, role, link, expires } };
    }),
  );

  server.registerTool(
    "remove_member",
    {
      title: "Remove a member",
      description:
        "Remove someone from the user's company by email. Only company admins can. They lose access on their very next request. An admin can't remove themselves, and the last admin can't be removed. Only call it when the user clearly asked.",
      inputSchema: z.object({ email: z.email().max(254).describe("The email address of the person to remove."), confirmation_token: confirmationTokenField }),
      outputSchema: z.object({ removed: z.string().optional(), needs_confirmation: z.boolean().optional(), confirmation_token: z.string().optional() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    safely(ctx, "remove_member", async ({ email, confirmation_token }, request) => {
      if (ctx.role !== "admin") return problem(ADMINS_ONLY);
      const address = email.toLowerCase();
      const target = await env.DB.prepare(
        "SELECT member.id, member.userId, member.role FROM member JOIN user ON user.id = member.userId WHERE member.organizationId = ? AND lower(user.email) = ?",
      )
        .bind(ctx.orgId, address)
        .first<{ id: string; userId: string; role: string }>();
      // The same words whether the person doesn't exist or is in another company.
      if (!target) return problem(`${address} is not a member of this company.`);
      if (target.userId === ctx.userId) return problem("You can't remove yourself. Ask another admin to do it.");
      if (target.role === "admin") {
        const admins = await env.DB.prepare("SELECT count(*) AS n FROM member WHERE organizationId = ? AND role = 'admin'").bind(ctx.orgId).first<number>("n");
        if ((admins ?? 0) <= 1) return problem("This is the company's last admin, so they can't be removed.");
      }
      // Removing someone can't be undone from here, so the user confirms by typing the email address.
      const asked = await requireConfirmation(ctx, request, "remove_member", { email: address, confirmation_token }, {
        summary: `This removes ${address} from the company. They lose access immediately, and only an admin's new invitation can bring them back.`,
        word: address,
      });
      if (asked) return asked;
      const { adapter } = await createAuth(env).$context;
      await adapter.delete({ model: "member", where: [{ field: "id", value: target.id }] });
      return { content: [{ type: "text", text: `Removed ${address}. They lose access on their next request.` }], structuredContent: { removed: address } };
    }),
  );
}
