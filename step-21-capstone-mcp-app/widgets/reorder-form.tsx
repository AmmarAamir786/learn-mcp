// Reorder form: products at or below their reorder level, grouped by supplier, with suggested quantities.
// "Create purchase order" calls create_purchase_order through the host for one supplier at a time;
// the server checks the company, the products and the quantities again.
import "./widget.css";
import { useState } from "react";
import { callTool, mount, Shell, textOf, useToolResult } from "./shared";

type Item = { sku: string; name: string; supplier: string | null; on_hand: number; on_order: number; suggested: number };

function ReorderForm() {
  const { app, data, error } = useToolResult<{ items: Item[] }>("ReorderForm");
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [status, setStatus] = useState<Record<string, string>>({});
  const [duplicates, setDuplicates] = useState<Record<string, string>>({});

  if (!data) return <Shell title="Reorder" error={error}><p className="muted">Loading…</p></Shell>;
  if (!data.items.length) return <Shell title="Reorder"><p className="muted">Nothing is below its reorder level.</p></Shell>;
  const bySupplier = new Map<string, Item[]>();
  for (const item of data.items) bySupplier.set(item.supplier ?? "No supplier", [...(bySupplier.get(item.supplier ?? "No supplier") ?? []), item]);
  const qty = (item: Item) => quantities[item.sku] ?? item.suggested;

  async function order(supplier: string, items: Item[], evenIfAlreadyOrdered = false) {
    if (!app) return;
    const lines = items.filter((i) => qty(i) > 0).map((i) => ({ product: i.sku, quantity: qty(i) }));
    if (!lines.length) return;
    setStatus({ ...status, [supplier]: "Creating…" });
    const result = await callTool(app, "create_purchase_order", { supplier, lines, ...(evenIfAlreadyOrdered ? { even_if_already_ordered: true } : {}) });
    // Already on an open order: show which orders, and let the user decide (the "Order anyway" button).
    const already = (result.structuredContent as { already_ordered?: { po_id: number; product: string }[] } | undefined)?.already_ordered;
    if (already?.length) {
      setDuplicates({ ...duplicates, [supplier]: already.map((o) => `${o.product} is already on PO #${o.po_id}`).join("; ") });
      setStatus({ ...status, [supplier]: "" });
      return;
    }
    setDuplicates({ ...duplicates, [supplier]: "" });
    setStatus({ ...status, [supplier]: textOf(result).split("\n")[0] });
    if (!result.isError) await app.updateModelContext({ content: [{ type: "text", text: `The user created a purchase order from the reorder form: ${textOf(result).split("\n")[0]}` }] });
  }

  return (
    <Shell title="Reorder" error={error}>
      {[...bySupplier.entries()].map(([supplier, items]) => (
        <section className="section" key={supplier}>
          <h2>{supplier}</h2>
          <table>
            <thead><tr><th>Product</th><th className="num">On hand</th><th className="num">On order</th><th className="num">Order</th></tr></thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.sku}>
                  <td>{item.name}</td>
                  <td className="num">{item.on_hand}</td>
                  <td className="num">{item.on_order}</td>
                  <td className="num">
                    <input type="number" min={0} max={100000} value={qty(item)} aria-label={`Quantity of ${item.name}`} style={{ width: 80 }}
                      onChange={(event) => setQuantities({ ...quantities, [item.sku]: Number(event.target.value) })} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {supplier !== "No supplier" && (
            <div className="row">
              <button type="button" className="primary" disabled={status[supplier] === "Creating…"} onClick={() => order(supplier, items)}>Create purchase order</button>
              {status[supplier] && <span className="muted">{status[supplier]}</span>}
            </div>
          )}
          {duplicates[supplier] && (
            <div className="row">
              <span className="muted" role="status">Nothing created: {duplicates[supplier]}.</span>
              <button type="button" onClick={() => order(supplier, items, true)}>Order anyway</button>
            </div>
          )}
        </section>
      ))}
    </Shell>
  );
}

mount(<ReorderForm />);
