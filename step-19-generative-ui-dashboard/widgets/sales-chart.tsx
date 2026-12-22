// SalesChart: shows get_sales_summary's result as a bar chart (plain SVG, no chart library,
// so the bundle stays small). Tabs switch between month, product and customer.
import "./widget.css";
import { useState } from "react";
import { BarChart } from "./lib/components";
import { callTool, mount, rupees, Shell, textOf, useToolResult } from "./shared";

type Group = { label: string; revenue: number; orders: number; units: number };
type Summary = { by: "month" | "product" | "customer"; groups: Group[]; totalRevenue: number; groupCount: number };

// The bars come from the widget library, shared with the dashboard.
function Bars({ groups }: { groups: Group[] }) {
  return <BarChart groups={groups.map((g) => ({ label: g.label, value: g.revenue }))} />;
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
