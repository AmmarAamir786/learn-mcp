// The intent-driven dashboard (step 19). The user asks in plain words; the model picks show_dashboard
// with an intent; the SERVER chooses which blocks (KPIs, charts, tables) answer that intent and fills
// them with live Neon data; the dashboard widget only draws them.
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import type { Client } from "./db";
import { z } from "zod";
import { forTenant } from "./db";
import { FIRST_ORDER, MONTHLY_TARGET, PERIOD_TOTALS, summarySql } from "./queries";
import { questionSql } from "./questions";
import type { TenantContext } from "./tenant";
import { widgetMeta } from "./widgets";

export const INTENTS = ["overview", "trend", "products", "customers", "month_review"] as const;
type Intent = (typeof INTENTS)[number];

type Column = { key: string; label: string; numeric?: boolean; money?: boolean };
type Block =
  | { type: "kpi"; label: string; value: number; money?: boolean; change?: number | null }
  | { type: "table"; title: string; columns: Column[]; rows: Record<string, string | number>[] }
  | { type: "chart"; title: string; groups: { label: string; value: number }[]; money?: boolean }
  | { type: "note"; text: string };

const TITLES: Record<Intent, string> = {
  overview: "Sales overview",
  trend: "Sales trend",
  products: "Products",
  customers: "Customers",
  month_review: "Monthly review",
};

// The period before [from, to], for the "change" on each KPI. Whole calendar months compare with the same
// number of calendar months before (November with all of October, not with the 30 days before it);
// any other period compares with the same number of days before.
function previousPeriod(from: string, to: string) {
  const start = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  const lastOfMonth = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 1, 0)).getUTCDate();
  if (start.getUTCDate() === 1 && end.getUTCDate() === lastOfMonth) {
    const months = (end.getUTCFullYear() - start.getUTCFullYear()) * 12 + end.getUTCMonth() - start.getUTCMonth() + 1;
    const prevStart = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() - months, 1));
    const prevEnd = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 0));
    return [prevStart.toISOString().slice(0, 10), prevEnd.toISOString().slice(0, 10)] as const;
  }
  const days = Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1;
  const prevEnd = new Date(start.getTime() - 86_400_000);
  const prevStart = new Date(prevEnd.getTime() - (days - 1) * 86_400_000);
  return [prevStart.toISOString().slice(0, 10), prevEnd.toISOString().slice(0, 10)] as const;
}

const percentChange = (now: number, before: number) => (before > 0 ? ((now - before) / before) * 100 : null);

// The last full calendar month before today, as [first day, last day].
function lastFullMonth(today = new Date()) {
  const first = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1));
  const last = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 0));
  return [first.toISOString().slice(0, 10), last.toISOString().slice(0, 10)] as const;
}

async function buildBlocks(client: Client, orgId: string, intent: Intent, from: string, to: string): Promise<Block[]> {
  const groups = async (by: "month" | "product" | "customer", a = from, b = to) =>
    (await client.query<{ label: string; revenue: number; orders: number; units: number }>(summarySql(by), [orgId, a, b])).rows;
  const totals = async (a: string, b: string) => (await client.query<{ revenue: number; orders: number; units: number }>(PERIOD_TOTALS, [orgId, a, b])).rows[0];
  const [prevFrom, prevTo] = previousPeriod(from, to);
  const now = await totals(from, to);
  const before = await totals(prevFrom, prevTo);
  // A previous period that starts before the company's first order would give a meaningless jump
  // (for example +1,400% against a year with one month of data), so no change is shown then.
  const first = (await client.query<{ first: string | null }>(FIRST_ORDER, [orgId])).rows[0]?.first;
  const fullHistory = first != null && first <= prevFrom;
  const change = (nowValue: number, beforeValue: number) => (fullHistory ? percentChange(nowValue, beforeValue) : null);
  const average = now.orders ? now.revenue / now.orders : 0;
  const kpis: Block[] = [
    { type: "kpi", label: "Revenue", value: now.revenue, money: true, change: change(now.revenue, before.revenue) },
    { type: "kpi", label: "Orders", value: now.orders, change: change(now.orders, before.orders) },
    { type: "kpi", label: "Average order", value: Math.round(average), money: true, change: change(average, before.orders ? before.revenue / before.orders : 0) },
  ];
  const chart = (title: string, rows: { label: string; revenue: number }[]): Block => ({ type: "chart", title, groups: rows.map((r) => ({ label: r.label, value: r.revenue })) });

  if (intent === "overview") {
    const products = await groups("product");
    return [...kpis, chart("Revenue by month", await groups("month")), {
      type: "table",
      title: "Top products",
      columns: [{ key: "label", label: "Product" }, { key: "units", label: "Units", numeric: true }, { key: "revenue", label: "Revenue", money: true }],
      rows: products.slice(0, 5),
    }];
  }
  if (intent === "trend") {
    const months = await groups("month");
    const best = [...months].sort((a, b) => b.revenue - a.revenue)[0];
    return [...kpis, chart("Revenue by month", months), ...(best ? [{ type: "note" as const, text: `Best month: ${best.label}.` }] : [])];
  }
  if (intent === "products") {
    const products = await groups("product");
    return [chart("Revenue by product", products.slice(0, 10)), {
      type: "table",
      title: "All products",
      columns: [{ key: "label", label: "Product" }, { key: "orders", label: "Orders", numeric: true }, { key: "units", label: "Units", numeric: true }, { key: "revenue", label: "Revenue", money: true }],
      rows: products,
    }];
  }
  if (intent === "customers") {
    const customers = await groups("customer");
    const quiet = (await client.query(questionSql("quiet_customers"), [orgId, null, null])).rows;
    return [chart("Revenue by customer", customers.slice(0, 10)), {
      type: "table",
      title: "Longest without an order",
      columns: [{ key: "customer", label: "Customer" }, { key: "last_order", label: "Last order" }],
      rows: quiet.slice(0, 5),
    }];
  }
  // month_review: the month's KPIs against the playbook's target, with what drove it.
  const target = (await client.query<{ target: number }>(MONTHLY_TARGET, [orgId])).rows[0]?.target ?? 0;
  const blocks: Block[] = [...kpis];
  if (target > 0) blocks.push({ type: "kpi", label: "% of monthly target", value: Math.round((now.revenue / target) * 100) });
  blocks.push(chart("Top products this month", (await groups("product")).slice(0, 5)));
  blocks.push(chart("Top customers this month", (await groups("customer")).slice(0, 5)));
  if (!target) blocks.push({ type: "note", text: "No monthly target is set. An admin can set one with update_company_playbook." });
  return blocks;
}

export function registerDashboard(server: McpServer, ctx: TenantContext) {
  server.registerTool(
    "show_dashboard",
    {
      title: "Show the sales dashboard",
      description:
        "Show an interactive sales dashboard of KPI cards (with change against the previous period), charts and tables, built for the user's intent. Use it whenever the user wants to SEE how sales are doing rather than one number: 'how are we doing?' → overview; 'show the trend' → trend; 'which products sell?' → products; 'who are our customers / who went quiet?' → customers; a monthly review → month_review (compares with the company's target). For one specific list of orders use list_orders; for a single fact use answer_business_question.",
      inputSchema: z.object({
        intent: z.enum(INTENTS).describe("What the user wants to see."),
        from: z.iso.date().optional().describe("First day. Leave out: this year (last full month for month_review)."),
        to: z.iso.date().optional().describe("Last day. Leave out: today (end of last full month for month_review)."),
      }),
      outputSchema: z.object({ intent: z.string(), title: z.string(), period: z.string(), blocks: z.array(z.record(z.string(), z.unknown())) }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
      _meta: widgetMeta("dashboard"),
    },
    async ({ intent, from, to }): Promise<CallToolResult> => {
      const today = new Date().toISOString().slice(0, 10);
      const [defaultFrom, defaultTo] = intent === "month_review" ? lastFullMonth() : [`${today.slice(0, 4)}-01-01`, today];
      const start = from ?? defaultFrom;
      const end = to ?? defaultTo;
      if (start > end) return { isError: true, content: [{ type: "text", text: "The first day must be before the last day." }] };
      const blocks = await forTenant(ctx, (client) => buildBlocks(client, ctx.orgId, intent, start, end));
      const period = `${start} to ${end}`;
      // The text version, for clients that don't show widgets and for the model's own summary.
      const lines = blocks.map((b) =>
        b.type === "kpi" ? `${b.label}: ${b.value}${b.change != null ? ` (${b.change >= 0 ? "+" : ""}${b.change.toFixed(1)}%)` : ""}`
        : b.type === "chart" ? `${b.title}: ${b.groups.map((g) => `${g.label} ${Math.round(g.value)}`).join(", ")}`
        : b.type === "table" ? `${b.title}: ${b.rows.length} rows`
        : b.text,
      );
      return {
        content: [{ type: "text", text: `${TITLES[intent]}, ${period}\n${lines.join("\n")}` }],
        structuredContent: { intent, title: TITLES[intent], period, blocks },
      };
    },
  );
}
