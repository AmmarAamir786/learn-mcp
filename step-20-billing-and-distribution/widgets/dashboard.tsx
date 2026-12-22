// The dashboard: the server chooses and fills the blocks for the user's intent (show_dashboard);
// this widget only draws them with the library. The intent tabs ask the server for another view.
import "./widget.css";
import { useState } from "react";
import { type Block, Blocks } from "./lib/components";
import { callTool, mount, Shell, textOf, useToolResult } from "./shared";

type Dashboard = { intent: string; title: string; period: string; blocks: Block[] };
const INTENTS: [string, string][] = [
  ["overview", "Overview"],
  ["trend", "Trend"],
  ["products", "Products"],
  ["customers", "Customers"],
];

function DashboardWidget() {
  const { app, data, setData, error, setError } = useToolResult<Dashboard>("Dashboard");
  const [loading, setLoading] = useState(false);

  async function show(intent: string) {
    if (!app) return;
    setLoading(true);
    const result = await callTool(app, "show_dashboard", { intent });
    setLoading(false);
    if (result.isError) setError(textOf(result));
    else setData(result.structuredContent as Dashboard);
  }

  if (!data) return <Shell title="Sales dashboard" error={error}><p className="muted">Loading…</p></Shell>;
  return (
    <Shell title={`${data.title} · ${data.period}`} error={error}>
      <div className="row tabs" style={{ marginBottom: 8 }}>
        {INTENTS.map(([intent, label]) => (
          <button key={intent} type="button" aria-pressed={data.intent === intent} disabled={loading} onClick={() => show(intent)}>{label}</button>
        ))}
      </div>
      <Blocks blocks={data.blocks} />
    </Shell>
  );
}

mount(<DashboardWidget />);
