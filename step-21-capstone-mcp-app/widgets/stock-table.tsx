// Stock table: list_stock's products, with low items marked, and a filter for low stock only.
import "./widget.css";
import { useState } from "react";
import { DataTable } from "./lib/components";
import { callTool, mount, Shell, textOf, useToolResult } from "./shared";

type Row = { sku: string; name: string; unit: string; on_hand: number; on_order: number; reorder_level: number; supplier: string | null };
type Stock = { products: Row[]; low: number };

function StockTable() {
  const { app, data, setData, error, setError } = useToolResult<Stock>("StockTable");
  const [lowOnly, setLowOnly] = useState(false);

  async function toggle() {
    if (!app) return;
    const next = !lowOnly;
    setLowOnly(next);
    const result = await callTool(app, "list_stock", { low_only: next });
    if (result.isError) setError(textOf(result));
    else setData(result.structuredContent as Stock);
  }

  if (!data) return <Shell title="Stock" error={error}><p className="muted">Loading stock…</p></Shell>;
  const rows = data.products.map((p) => ({ ...p, status: p.on_hand <= p.reorder_level ? "LOW" : "", supplier: p.supplier ?? "-" }));
  return (
    <Shell title={`Stock (${data.low} running low)`} error={error}>
      <div className="row" style={{ marginBottom: 8 }}>
        <button type="button" aria-pressed={lowOnly} onClick={toggle}>{lowOnly ? "Show all products" : "Show only low stock"}</button>
      </div>
      <DataTable
        columns={[
          { key: "sku", label: "SKU" },
          { key: "name", label: "Product" },
          { key: "on_hand", label: "On hand", numeric: true },
          { key: "on_order", label: "On order", numeric: true },
          { key: "reorder_level", label: "Reorder at", numeric: true },
          { key: "status", label: "" },
        ]}
        rows={rows}
      />
    </Shell>
  );
}

mount(<StockTable />);
