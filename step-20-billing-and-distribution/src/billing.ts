// Billing (step 20): plans, monthly usage limits, Stripe Checkout (test mode) and the Stripe webhook.
//
// Where each check lives:
//   * WHO HAS PAID: only Stripe's verified webhook changes a company's plan (company_plans in Neon).
//     Nothing a client sends, and nothing in Stripe metadata, can name the company: the webhook finds it
//     from the Checkout session the server created and recorded for that company.
//   * HOW MUCH THEY USED: one CompanyUsage Durable Object per company (org:<orgId>:usage) counts the
//     month's tool calls, one at a time, so twenty calls at once can't slip past the limit.
//   * EVERY CALL: meterUsage() wraps every tool and checks the plan and the count before it runs.
//   * PAYMENT happens on Stripe's own page, outside the chat. No form ever asks for card details.
import { DurableObject, env } from "cloudflare:workers";
import { type CallToolResult, inputRequired, type McpServer, type ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { companyForStripe, forTenant } from "./db";
import { logEvent } from "./observe";
import { type TenantContext, tenantKey } from "./tenant";
import { widgetMeta } from "./widgets";

export type PlanId = "free" | "pro" | "business";
export type Plan = { plan_id: PlanId; name: string; monthly_tool_calls: number; bulk_work: boolean; price_pkr: number; stripe_price_id: string | null; status: "active" | "canceled" };

const SHARED = "HYPERDRIVE" as const;
const month = (date = new Date()) => date.toISOString().slice(0, 7);

// ---- The company's plan ----

// The company's plan, from the shared database (no row, or a canceled plan: Free). Cached in KV for a minute.
export async function planOf(orgId: string): Promise<Plan> {
  const key = tenantKey({ orgId }, "plan");
  const cached = await env.CACHE.get<Plan>(key, "json");
  if (cached) return cached;
  const plan = await forTenant({ orgId, database: SHARED }, async (client) => {
    const { rows } = await client.query<Plan>(
      `SELECT p.plan_id, p.name, p.monthly_tool_calls, p.bulk_work, p.price_pkr, p.stripe_price_id, cp.status
       FROM company_plans AS cp JOIN plans AS p ON p.plan_id = cp.plan_id WHERE cp.org_id = $1`,
      [orgId],
    );
    if (rows[0]?.status === "active") return rows[0];
    const free = await client.query<Plan>("SELECT plan_id, name, monthly_tool_calls, bulk_work, price_pkr, stripe_price_id, 'active' AS status FROM plans WHERE plan_id = 'free'");
    return free.rows[0];
  });
  await env.CACHE.put(key, JSON.stringify(plan), { expirationTtl: 60 });
  return plan;
}

// Authority at run time for paid features: background work calls this right before each batch or step.
export async function planAllowsBulkWork(orgId: string) {
  await env.CACHE.delete(tenantKey({ orgId }, "plan")); // read the database, not a cached copy
  return (await planOf(orgId)).bulk_work;
}

// ---- Usage: one Durable Object per company ----

export class CompanyUsage extends DurableObject<Env> {
  // Counts one call against this month's limit, if there is room. One request at a time, so it's exact.
  hit(limit: number, cost = 1, now = new Date()): { allowed: boolean; used: number } {
    const key = `calls:${month(now)}`;
    const used = (this.ctx.storage.kv.get<number>(key) as number | undefined) ?? 0;
    if (used + cost > limit) return { allowed: false, used };
    this.ctx.storage.kv.put(key, used + cost);
    return { allowed: true, used: used + cost };
  }
  // Gives back a reserved count: for a call that was refused or only asked a question.
  refund(cost: number, now = new Date()) {
    const key = `calls:${month(now)}`;
    const used = (this.ctx.storage.kv.get<number>(key) as number | undefined) ?? 0;
    this.ctx.storage.kv.put(key, Math.max(0, used - cost));
  }
  used(now = new Date()) {
    return ((this.ctx.storage.kv.get<number>(`calls:${month(now)}`) as number | undefined) ?? 0);
  }
}

export function companyUsage(orgId: string) {
  return env.COMPANY_USAGE.getByName(tenantKey({ orgId }, "usage"));
}

// Tools that never count: so a company at its limit can still see its plan and upgrade.
const FREE_TOOLS = new Set(["get_my_plan", "upgrade_plan"]);
// Heavy tools count as more than one call.
export const TOOL_COST: Record<string, number> = { start_sales_report: 100, bulk_import_orders: 10 };
// A report costs 100 calls per year it covers (it reads every order of every year).
export const REPORT_COST_PER_YEAR = 100;

const showUpgrades = () => (env.SHOW_UPGRADES as string) !== "false";

function limitReached(plan: Plan, used: number): CallToolResult {
  const upgrade = showUpgrades() ? " An owner or admin can upgrade with upgrade_plan, or at " + `${env.BETTER_AUTH_URL}/billing` + "." : "";
  return {
    isError: true,
    content: [{ type: "text", text: `Your company has used ${used} of its ${plan.monthly_tool_calls} tool calls this month on the ${plan.name} plan, so this call was not run. The limit resets on the 1st.${upgrade}` }],
  };
}

// Wraps every tool registered after it: check the plan's monthly limit before the tool runs.
export function meterUsage(server: McpServer, ctx: TenantContext) {
  // "any" on purpose: registerTool has many typed overloads, and this wrapper passes every one through unchanged.
  const register = server.registerTool.bind(server) as (name: string, config: any, callback: any) => any;
  server.registerTool = ((name: string, config: any, callback: (...args: any[]) => any) => {
    if (FREE_TOOLS.has(name)) return register(name, config, callback);
    return register(name, config, async (...args: unknown[]) => {
      const plan = await planOf(ctx.orgId);
      const input = (args[0] ?? {}) as { year?: number; to_year?: number };
      const cost = name === "generate_sales_report" ? REPORT_COST_PER_YEAR * ((input.to_year ?? input.year ?? 0) - (input.year ?? input.to_year ?? 0) + 1) : (TOOL_COST[name] ?? 1);
      const verdict = await companyUsage(ctx.orgId).hit(plan.monthly_tool_calls, cost);
      if (!verdict.allowed) return limitReached(plan, verdict.used);
      // The count is reserved BEFORE the tool runs, so calls arriving together can't pass the limit.
      // A call that only asked a question, or was refused, gets its count back.
      let result: CallToolResult & { resultType?: string };
      try {
        result = await callback(...args);
      } catch (error) {
        await companyUsage(ctx.orgId).refund(cost);
        throw error;
      }
      if (result.isError || result.resultType === "input_required") await companyUsage(ctx.orgId).refund(cost);
      return result;
    });
  }) as typeof server.registerTool;
}

// ---- Stripe ----

type StripeSubscription = { status: string; customer: string; items: { data: { id: string; price: { id: string } }[] } };
type StripeReply = { id?: string; url?: string; error?: { message?: string } };

async function stripe<Reply = StripeReply>(path: string, form?: Record<string, string>, method: "GET" | "POST" | "DELETE" = form ? "POST" : "GET") {
  const response = await fetch(`https://api.stripe.com/v1/${path}`, {
    method,
    headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: form && new URLSearchParams(form),
  });
  const body = (await response.json()) as Reply & StripeReply;
  if (!response.ok) throw Object.assign(new Error(`Stripe refused the request: ${body.error?.message ?? response.status}`), { code: "stripe" });
  return body;
}

// Where the user pays for a plan: always a page on Stripe's own site.
//   * No subscription yet: a Checkout page, which starts one.
//   * Already paying: Stripe's confirm page for changing THAT subscription (for example Pro to Business). Stripe shows
//     the price difference there. A second Checkout would start a second subscription, and the company would pay twice.
// Returns null when the company is already on this plan.
async function paymentPage(ctx: TenantContext, planId: PlanId): Promise<string | null> {
  const { price, current } = await forTenant({ orgId: ctx.orgId, database: SHARED }, async (client) => ({
    price: (await client.query<{ stripe_price_id: string | null }>("SELECT stripe_price_id FROM plans WHERE plan_id = $1", [planId])).rows[0]?.stripe_price_id,
    current: (await client.query<{ plan_id: string; stripe_subscription_id: string | null }>("SELECT plan_id, stripe_subscription_id FROM company_plans WHERE org_id = $1 AND status = 'active'", [ctx.orgId])).rows[0],
  }));
  if (!price) throw Object.assign(new Error("This plan has no Stripe price yet. Run scripts/stripe-setup.ts."), { code: "no_price" });
  if (current?.plan_id === planId) return null;
  if (current?.stripe_subscription_id) return changePage(current.stripe_subscription_id, price);
  return createCheckout(ctx, planId, price);
}

// Stripe's page to confirm moving one existing subscription to another price.
async function changePage(subscriptionId: string, price: string) {
  const subscription = await stripe<StripeSubscription>(`subscriptions/${subscriptionId}`);
  const done = `${env.BETTER_AUTH_URL}/billing/done`;
  const session = await stripe("billing_portal/sessions", {
    customer: subscription.customer,
    // Allows only a change between our plans (scripts/stripe-portal.ts).
    configuration: env.STRIPE_PORTAL_CONFIG,
    return_url: `${done}?canceled=1`,
    "flow_data[type]": "subscription_update_confirm",
    "flow_data[subscription_update_confirm][subscription]": subscriptionId,
    "flow_data[subscription_update_confirm][items][0][id]": subscription.items.data[0].id,
    "flow_data[subscription_update_confirm][items][0][price]": price,
    "flow_data[subscription_update_confirm][items][0][quantity]": "1",
    "flow_data[after_completion][type]": "redirect",
    "flow_data[after_completion][redirect][return_url]": done,
  });
  return session.url!;
}

// Creates a Checkout session for the signed-in company and records it against that company.
async function createCheckout(ctx: TenantContext, planId: PlanId, price: string) {
  const session = await stripe("checkout/sessions", {
    mode: "subscription",
    "line_items[0][price]": price,
    "line_items[0][quantity]": "1",
    success_url: `${env.BETTER_AUTH_URL}/billing/done`,
    cancel_url: `${env.BETTER_AUTH_URL}/billing/done?canceled=1`,
    // Shown in Stripe's dashboard only. The webhook NEVER trusts it: it uses the recorded session below.
    client_reference_id: ctx.orgId,
  });
  await forTenant({ orgId: ctx.orgId, database: SHARED }, (client) =>
    client.query("INSERT INTO checkout_sessions (session_id, org_id, plan_id, created_by) VALUES ($1, $2, $3, $4)", [session.id, ctx.orgId, planId, ctx.userId]),
  );
  return session.url!;
}

// Stripe's webhook signature: header "t=<time>,v1=<hex HMAC-SHA256 of '<time>.<raw body>'>".
export async function verifyStripeSignature(rawBody: string, header: string | null, secret: string, toleranceSeconds = 300, now = Date.now() / 1000) {
  if (!header) return false;
  const parts = Object.fromEntries(header.split(",").map((part) => part.split("=") as [string, string]));
  const signatures = header.split(",").filter((part) => part.startsWith("v1=")).map((part) => part.slice(3));
  const timestamp = Number(parts.t);
  if (!timestamp || Math.abs(now - timestamp) > toleranceSeconds) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${rawBody}`)));
  const expected = [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
  // Constant-time comparison.
  return signatures.some((signature) => signature.length === expected.length && [...signature].reduce((diff, c, i) => diff | (c.charCodeAt(0) ^ expected.charCodeAt(i)), 0) === 0);
}

// Two Checkout pages opened before either was paid can still start two subscriptions. After a checkout, cancel every
// subscription this company started except its current one. If Stripe can't be reached this throws, Stripe sends the
// event again, and the cleanup runs again.
async function cancelOtherSubscriptions(orgId: string) {
  const { rows } = await forTenant({ orgId, database: SHARED }, (client) =>
    client.query<{ subscription_id: string }>(
      `SELECT s.subscription_id FROM checkout_sessions AS s JOIN company_plans AS p ON p.org_id = s.org_id
       WHERE s.org_id = $1 AND p.status = 'active' AND p.stripe_subscription_id IS NOT NULL AND s.subscription_id <> p.stripe_subscription_id`,
      [orgId],
    ),
  );
  for (const { subscription_id } of rows) {
    if ((await stripe<StripeSubscription>(`subscriptions/${subscription_id}`)).status === "canceled") continue;
    await stripe(`subscriptions/${subscription_id}`, undefined, "DELETE");
    // Logged, because the company paid for it: someone should check whether to refund it in Stripe.
    logEvent("stripe_extra_subscription_canceled", { org: orgId, subscription: subscription_id });
  }
}

type StripeEvent = {
  id: string;
  type: string;
  created: number;
  data: { object: { id: string; subscription?: string | null; payment_status?: string; status?: string; items?: { data: { price: { id: string } }[] } } };
};

// POST /stripe/webhook. Arrives with no signed-in user, so it trusts only Stripe's signature.
export async function handleStripeWebhook(request: Request): Promise<Response> {
  const raw = await request.text();
  if (!(await verifyStripeSignature(raw, request.headers.get("stripe-signature"), env.STRIPE_WEBHOOK_SECRET))) {
    return new Response("Bad signature", { status: 400 });
  }
  const event = JSON.parse(raw) as StripeEvent;
  const object = event.data.object;

  // Find the company only from what the server recorded: the session it created, or the subscription
  // that session started. Metadata and client_reference_id are never used.
  let found: { orgId: string; planId: string } | null = null;
  // price: the plan is the one with this Stripe price (looked up below).
  let newPlan: { planId?: string; price?: string; status: "active" | "canceled"; subscription: string | null } | null = null;
  if (event.type === "checkout.session.completed" && object.payment_status !== "unpaid") {
    found = await companyForStripe("session", object.id);
    if (found) newPlan = { planId: found.planId, status: "active", subscription: object.subscription ?? null };
  } else if (event.type === "customer.subscription.updated" && object.status === "active") {
    // Confirmed on Stripe's change page: the same subscription, now at another plan's price.
    found = await companyForStripe("subscription", object.id);
    if (found) newPlan = { price: object.items?.data[0]?.price.id, status: "active", subscription: object.id };
  } else if (event.type === "customer.subscription.deleted") {
    found = await companyForStripe("subscription", object.id);
    if (found) newPlan = { planId: "free", status: "canceled", subscription: object.id };
  } else {
    return new Response("Ignored", { status: 200 });
  }
  if (!found || !newPlan) return new Response("Unknown session", { status: 200 }); // not ours: acknowledge, change nothing

  const applied = await forTenant({ orgId: found.orgId, database: SHARED }, async (client) => {
    // Each event once.
    const first = await client.query("INSERT INTO stripe_events (event_id, org_id, type) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [event.id, found.orgId, event.type]);
    if (!first.rowCount) return "duplicate";
    if (event.type === "checkout.session.completed" && newPlan.subscription) {
      await client.query("UPDATE checkout_sessions SET subscription_id = $2 WHERE session_id = $1 AND org_id = $3", [object.id, newPlan.subscription, found.orgId]);
    }
    if (event.type !== "checkout.session.completed") {
      // Only the company's CURRENT subscription can change its plan. When a replaced one ends, nothing happens.
      const { rows } = await client.query<{ stripe_subscription_id: string | null }>("SELECT stripe_subscription_id FROM company_plans WHERE org_id = $1 FOR UPDATE", [found.orgId]);
      if (rows[0]?.stripe_subscription_id !== object.id) return "not current";
    }
    const planId = newPlan.planId ?? (await client.query<{ plan_id: string }>("SELECT plan_id FROM plans WHERE stripe_price_id = $1", [newPlan.price ?? ""])).rows[0]?.plan_id;
    if (!planId) return "unknown price";
    // Never let an older event undo a newer one.
    const changed = await client.query(
      `INSERT INTO company_plans (org_id, plan_id, status, stripe_subscription_id, last_event_created) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (org_id) DO UPDATE SET plan_id = $2, status = $3, stripe_subscription_id = coalesce($4, company_plans.stripe_subscription_id),
         last_event_created = $5, updated_at = now()
       WHERE company_plans.last_event_created <= $5`,
      [found.orgId, planId, newPlan.status, newPlan.subscription, event.created],
    );
    return changed.rowCount ? "applied" : "older";
  });
  await env.CACHE.delete(tenantKey({ orgId: found.orgId }, "plan"));
  logEvent("stripe_event", { type: event.type, org: found.orgId, outcome: applied });
  if (event.type === "checkout.session.completed") await cancelOtherSubscriptions(found.orgId);
  return new Response(applied, { status: 200 });
}

// ---- Tools ----

export function registerBillingTools(server: McpServer, ctx: TenantContext) {
  server.registerTool(
    "get_my_plan",
    {
      title: "My plan and usage",
      description: "Show the user's company plan, this month's tool-call usage against its limit, and the other plans. It never charges anything. Use it when the user asks about their plan, limits or usage.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        plan: z.string(),
        used: z.number(),
        limit: z.number(),
        resets: z.string(),
        plans: z.array(z.object({ plan_id: z.string(), name: z.string(), monthly_tool_calls: z.number(), price_pkr: z.number() })),
        upgradeUrl: z.string().nullable(),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
      _meta: widgetMeta("plan"),
    },
    async (): Promise<CallToolResult> => {
      const plan = await planOf(ctx.orgId);
      const used = await companyUsage(ctx.orgId).used();
      const { rows: plans } = await forTenant({ orgId: ctx.orgId, database: SHARED }, (client) =>
        client.query<{ plan_id: string; name: string; monthly_tool_calls: number; price_pkr: number }>("SELECT plan_id, name, monthly_tool_calls, price_pkr FROM plans ORDER BY price_pkr"),
      );
      const now = new Date();
      const resets = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
      // A listed ChatGPT app may not promote upgrades: with SHOW_UPGRADES=false there's no link and no price list.
      const upgradeUrl = showUpgrades() ? `${env.BETTER_AUTH_URL}/billing` : null;
      const text = `Plan: ${plan.name}. Used ${used} of ${plan.monthly_tool_calls} tool calls this month (resets ${resets}).`;
      return { content: [{ type: "text", text }], structuredContent: { plan: plan.name, used, limit: plan.monthly_tool_calls, resets, plans: showUpgrades() ? plans : [], upgradeUrl } };
    },
  );

  if (!showUpgrades()) return;

  server.registerTool(
    "upgrade_plan",
    {
      title: "Upgrade the plan",
      description: "Start upgrading the user's company to the Pro or Business plan. Only the company's owner or an admin can. If the company already pays for a plan, this changes that same subscription. Payment happens on Stripe's own page, which opens outside the chat; never ask the user for card details. The plan changes only after Stripe confirms the payment.",
      inputSchema: z.object({ plan: z.enum(["pro", "business"]).describe("The plan to move to.") }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ plan }, request: ServerContext): Promise<CallToolResult> => {
      if (ctx.role !== "admin") return { isError: true, content: [{ type: "text", text: "403 Forbidden: only the company's owner or an admin can change its plan." }] };
      // The client came back after opening the checkout page: don't start a second checkout.
      if (request.mcpReq.inputResponses?.checkout) {
        return { content: [{ type: "text", text: "Thanks. As soon as Stripe confirms the payment, the new plan applies. Check with get_my_plan." }] };
      }
      const url = await paymentPage(ctx, plan);
      if (!url) return { content: [{ type: "text", text: `Your company is already on the ${plan === "pro" ? "Pro" : "Business"} plan, so there is nothing to pay.` }] };
      const envelope = request.mcpReq.envelope as Record<string, { elicitation?: { url?: unknown } } | undefined> | undefined;
      const message = `Open Stripe's page to review and pay for the ${plan === "pro" ? "Pro" : "Business"} plan (test mode). Your plan changes as soon as Stripe confirms the payment.`;
      if (envelope?.["io.modelcontextprotocol/clientCapabilities"]?.elicitation?.url) {
        // URL-mode elicitation: the client opens Stripe's page in the browser, outside the chat.
        return inputRequired({ inputRequests: { checkout: inputRequired.elicitUrl({ url, message }) } }) as unknown as CallToolResult;
      }
      // Fallback for clients without URL elicitation: the plain link.
      return { content: [{ type: "text", text: `${message}\n${url}` }] };
    },
  );
}
