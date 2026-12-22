// OrdersTable: shows list_orders' result as a table, with a button for the next page.
import "./widget.css";
import { useState } from "react";
import { callTool, mount, rupees, Shell, textOf, useToolResult } from "./shared";

type Order = { order_id: number; date: string; customer: string; city: string; lines: number; units: number; total: number };
type Page = { orders: Order[]; nextCursor: string | null };

function OrdersTable() {
  const { app, data, setData, error, setError } = useToolResult<Page>("OrdersTable");
  const [loading, setLoading] = useState(false);

  // Fetches the next page through the host, with the same tool the model used.
  async function nextPage() {
    if (!app || !data?.nextCursor) return;
    setLoading(true);
    const result = await callTool(app, "list_orders", { cursor: data.nextCursor, limit: data.orders.length || 10 });
    setLoading(false);
    if (result.isError) setError(textOf(result));
    else setData(result.structuredContent as Page);
  }

  if (!data) return <Shell title="Orders" error={error}><p className="muted">Loading orders…</p></Shell>;
  return (
    <Shell title="Orders" error={error}>
      {data.orders.length === 0 ? (
        <p className="muted">No orders match.</p>
      ) : (
        <table>
          <thead>
            <tr><th>#</th><th>Date</th><th>Customer</th><th>City</th><th className="num">Units</th><th className="num">Total</th></tr>
          </thead>
          <tbody>
            {data.orders.map((order) => (
              <tr key={order.order_id}>
                <td>{order.order_id}</td>
                <td>{order.date}</td>
                <td>{order.customer}</td>
                <td className="muted">{order.city}</td>
                <td className="num">{order.units}</td>
                <td className="num">{rupees(order.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="row">
        {data.nextCursor ? (
          <button type="button" onClick={nextPage} disabled={loading}>{loading ? "Loading…" : "Next page"}</button>
        ) : (
          <span className="muted">That is the last page.</span>
        )}
      </div>
    </Shell>
  );
}

mount(<OrdersTable />);
