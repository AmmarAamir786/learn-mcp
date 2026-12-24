// Purchase-order card: supplier, status, lines and total. A manager can approve it from the card;
// the server checks the role again (staff get a clear 403).
import "./widget.css";
import { useState } from "react";
import { DataTable, KpiCard } from "./lib/components";
import { callTool, mount, Shell, textOf, useToolResult } from "./shared";

type Po = {
  po_id: number; status: string; supplier: string; supplier_email: string | null; created: string; expected?: string | null; note: string;
  reminders: number; cancelled_reason: string | null; total: number;
  lines: { sku: string; product: string; quantity: number; unit_cost: number; line_total: number }[];
};
const LABELS: Record<string, string> = { pending_approval: "Waiting for approval", approved: "Approved", sent: "Sent to supplier", received: "Received", cancelled: "Cancelled" };

function PoCard() {
  const { app, data, setData, error, setError } = useToolResult<Po>("PoCard");
  const [message, setMessage] = useState<string | null>(null);

  async function approve() {
    if (!app || !data) return;
    const result = await callTool(app, "approve_purchase_order", { po_id: data.po_id });
    setMessage(textOf(result));
    if (result.isError) return;
    const fresh = await callTool(app, "get_purchase_order", { po_id: data.po_id });
    if (fresh.isError) setError(textOf(fresh));
    else setData(fresh.structuredContent as Po);
  }

  if (!data) return <Shell title="Purchase order" error={error}><p className="muted">Loading…</p></Shell>;
  return (
    <Shell title={`PO #${data.po_id} · ${data.supplier}`} error={error}>
      <div className="kpi-row">
        <KpiCard label={LABELS[data.status] ?? data.status} value={data.lines.length} />
        <KpiCard label="Total" value={Math.round(data.total)} money />
      </div>
      <DataTable
        columns={[{ key: "product", label: "Product" }, { key: "quantity", label: "Qty", numeric: true }, { key: "unit_cost", label: "Unit cost", money: true }, { key: "line_total", label: "Total", money: true }]}
        rows={data.lines}
      />
      <p className="muted">Created {data.created}{data.expected ? ` · expected ${data.expected}` : ""}{data.supplier_email ? ` · supplier: ${data.supplier_email}` : ""}{data.reminders ? ` · ${data.reminders} reminder(s)` : ""}{data.cancelled_reason ? ` · ${data.cancelled_reason}` : ""}</p>
      {data.note && <p className="muted">Note: {data.note}</p>}
      {data.status === "pending_approval" && (
        <div className="row"><button type="button" className="primary" onClick={approve}>Approve (managers)</button></div>
      )}
      {message && <p className="muted" role="status">{message}</p>}
    </Shell>
  );
}

mount(<PoCard />);
