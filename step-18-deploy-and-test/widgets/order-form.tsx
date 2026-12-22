// OrderForm: a form for a new order. open_order_form sends the company's customers and products;
// "Create order" calls create_order through the host. The server checks the token, the company
// and every value again, so the form can't create anything the model couldn't.
import "./widget.css";
import { useState } from "react";
import { callTool, mount, rupees, Shell, textOf, useToolResult } from "./shared";

type Options = { customers: string[]; products: { name: string; price: number }[]; customer?: string | null };
type Line = { product: string; quantity: number };

function OrderForm() {
  const { app, data, error } = useToolResult<Options>("OrderForm");
  const [customer, setCustomer] = useState("");
  const [lines, setLines] = useState<Line[]>([{ product: "", quantity: 1 }]);
  const [status, setStatus] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  if (!data) return <Shell title="New order" error={error}><p className="muted">Loading the form…</p></Shell>;
  const chosenCustomer = customer || data.customer || "";
  const price = (name: string) => data.products.find((p) => p.name === name)?.price ?? 0;
  const total = lines.reduce((sum, line) => sum + price(line.product) * line.quantity, 0);
  const update = (i: number, change: Partial<Line>) => setLines(lines.map((line, j) => (j === i ? { ...line, ...change } : line)));

  async function submit() {
    if (!app) return;
    setSaving(true);
    setStatus(null);
    const items = lines.filter((line) => line.product);
    const result = await callTool(app, "create_order", { customer: chosenCustomer, items });
    setSaving(false);
    setStatus({ kind: result.isError ? "error" : "ok", text: textOf(result) });
    // Tell the model what happened, so the conversation knows about the new order.
    if (!result.isError) await app.updateModelContext({ content: [{ type: "text", text: `The user created an order in the order form:\n${textOf(result)}` }] });
  }

  const ready = chosenCustomer && lines.some((line) => line.product) && lines.every((line) => line.quantity >= 1);
  return (
    <Shell title="New order" error={error}>
      <label>
        Customer{" "}
        <select value={chosenCustomer} onChange={(event) => setCustomer(event.target.value)}>
          <option value="">Choose…</option>
          {data.customers.map((name) => <option key={name}>{name}</option>)}
        </select>
      </label>
      {lines.map((line, i) => (
        <div className="row" key={i}>
          <select value={line.product} aria-label="Product" onChange={(event) => update(i, { product: event.target.value })}>
            <option value="">Product…</option>
            {data.products.map((p) => <option key={p.name} value={p.name}>{`${p.name} (${rupees(p.price)})`}</option>)}
          </select>
          <input type="number" min={1} max={10000} value={line.quantity} aria-label="Quantity" onChange={(event) => update(i, { quantity: Number(event.target.value) })} style={{ width: 80 }} />
          {lines.length > 1 && <button type="button" onClick={() => setLines(lines.filter((_, j) => j !== i))}>Remove</button>}
        </div>
      ))}
      <div className="row">
        {lines.length < 20 && <button type="button" onClick={() => setLines([...lines, { product: "", quantity: 1 }])}>Add product</button>}
        <span className="muted">Total at today's prices: {rupees(total)}</span>
      </div>
      <div className="row">
        <button type="button" className="primary" disabled={!ready || saving} onClick={submit}>{saving ? "Creating…" : "Create order"}</button>
      </div>
      {status && <p className={status.kind} role="status" style={{ whiteSpace: "pre-line" }}>{status.text}</p>}
    </Shell>
  );
}

mount(<OrderForm />);
