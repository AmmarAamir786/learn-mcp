// Inventory dashboard: the server sends KPI, chart and table blocks; the library draws them.
import "./widget.css";
import { type Block, Blocks } from "./lib/components";
import { mount, Shell, useToolResult } from "./shared";

function Dashboard() {
  const { data, error } = useToolResult<{ title: string; blocks: Block[] }>("InventoryDashboard");
  if (!data) return <Shell title="Inventory" error={error}><p className="muted">Loading…</p></Shell>;
  return <Shell title={data.title} error={error}><Blocks blocks={data.blocks} /></Shell>;
}

mount(<Dashboard />);
