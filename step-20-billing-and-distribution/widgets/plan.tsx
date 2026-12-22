// Plan: the company's plan and this month's usage. No checkout inside the widget: the upgrade link
// opens Stripe's page outside the chat (app.openLink), and only when the server offers one.
import "./widget.css";
import { KpiCard } from "./lib/components";
import { mount, rupees, Shell, useToolResult } from "./shared";

type PlanData = { plan: string; used: number; limit: number; resets: string; plans: { plan_id: string; name: string; monthly_tool_calls: number; price_pkr: number }[]; upgradeUrl: string | null };

function PlanWidget() {
  const { app, data, error } = useToolResult<PlanData>("Plan");
  if (!data) return <Shell title="Your plan" error={error}><p className="muted">Loading…</p></Shell>;
  const share = Math.min(100, Math.round((data.used / data.limit) * 100));
  return (
    <Shell title={`Your plan: ${data.plan}`} error={error}>
      <div className="kpi-row">
        <KpiCard label="Tool calls used" value={data.used} />
        <KpiCard label="Monthly limit" value={data.limit} />
      </div>
      <progress max={100} value={share} style={{ width: "100%" }} aria-label="Share of the monthly limit used" />
      <p className="muted">{share}% used. Resets on {data.resets}.</p>
      {data.plans.length > 0 && (
        <table>
          <thead><tr><th>Plan</th><th className="num">Tool calls a month</th><th className="num">Price a month</th></tr></thead>
          <tbody>
            {data.plans.map((p) => (
              <tr key={p.plan_id}><td>{p.name}</td><td className="num">{p.monthly_tool_calls.toLocaleString("en-PK")}</td><td className="num">{p.price_pkr ? rupees(p.price_pkr) : "Free"}</td></tr>
            ))}
          </tbody>
        </table>
      )}
      {data.upgradeUrl && app && (
        <div className="row">
          <button type="button" onClick={() => app.openLink({ url: data.upgradeUrl! })}>See plans (opens outside the chat)</button>
        </div>
      )}
    </Shell>
  );
}

mount(<PlanWidget />);
