// SalesChart: shows get_sales_summary's result as a bar chart (plain SVG, no chart library,
// so the bundle stays small). Tabs switch between month, product and customer.
import "./widget.css";
import { useState } from "react";
import { callTool, mount, rupees, Shell, textOf, useToolResult } from "./shared";

type Group = { label: string; revenue: number; orders: number; units: number };
type Summary = { by: "month" | "product" | "customer"; groups: Group[]; totalRevenue: number; groupCount: number };

function Bars({ groups }: { groups: Group[] }) {
  const max = Math.max(...groups.map((g) => g.revenue), 1);
  const rowHeight = 24;
  return (
    <svg width="100%" height={groups.length * rowHeight} role="img" aria-label="Revenue by group">
      {groups.map((group, i) => {
        // The longest bar takes 45% of the width, leaving room for its amount after it.
        const width = (group.revenue / max) * 45;
        return (
          <g key={group.label} transform={`translate(0, ${i * rowHeight})`}>
            <text x="0" y="16" fill="var(--text)" fontSize="12">{group.label.length > 22 ? `${group.label.slice(0, 21)}…` : group.label}</text>
            <rect x="34%" y="4" width={`${width}%`} height="16" rx="3" fill="var(--accent)">
              <title>{`${group.label}: ${rupees(group.revenue)}, ${group.orders} orders`}</title>
            </rect>
            <text x={`${35 + width}%`} y="16" fill="var(--muted)" fontSize="11">{rupees(group.revenue)}</text>
          </g>
        );
      })}
    </svg>
  );
}

function SalesChart() {
  const { app, data, setData, error, setError } = useToolResult<Summary>("SalesChart");
  const [loading, setLoading] = useState(false);

  async function regroup(by: Summary["by"]) {
    if (!app) return;
    setLoading(true);
    const result = await callTool(app, "get_sales_summary", { by });
    setLoading(false);
    if (result.isError) setError(textOf(result));
    else setData(result.structuredContent as Summary);
  }

  if (!data) return <Shell title="Sales" error={error}><p className="muted">Loading sales…</p></Shell>;
  return (
    <Shell title={`Sales by ${data.by}`} error={error}>
      <div className="row tabs">
        {(["month", "product", "customer"] as const).map((by) => (
          <button key={by} type="button" aria-pressed={data.by === by} disabled={loading} onClick={() => regroup(by)}>{by}</button>
        ))}
      </div>
      {data.groups.length ? <Bars groups={data.groups} /> : <p className="muted">No sales in that period.</p>}
      <p className="muted">
        Total {rupees(data.totalRevenue)}{data.groupCount > data.groups.length ? `, top ${data.groups.length} of ${data.groupCount} shown` : ""}
      </p>
    </Shell>
  );
}

mount(<SalesChart />);
