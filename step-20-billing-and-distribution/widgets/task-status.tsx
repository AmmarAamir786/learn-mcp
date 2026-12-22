// TaskStatus: shows a sales report task's progress, then the finished report.
// It gets the report's ID from generate_sales_report's result (a task handle, or the fallback result)
// and polls get_report_status through the host every few seconds until the report is done.
import "./widget.css";
import { useEffect, useState } from "react";
import { callTool, mount, rupees, Shell, textOf, useToolResult } from "./shared";

type Status = {
  report_id: string;
  year: number;
  to_year: number;
  status: string;
  error: string | null;
  question: string | null;
  summary: { revenue: number; orders: number; topProducts: [string, number][]; topCustomers: [string, number][] } | null;
};
type Started = { taskId?: string; report_id?: string };

const STEPS = ["queued", "reading", "input_required", "waiting_approval", "published"];
const DONE = ["waiting_approval", "published", "refused", "cancelled", "failed"];
const LABELS: Record<string, string> = {
  queued: "Starting",
  reading: "Reading orders",
  input_required: "Waiting for your answer in the chat",
  waiting_approval: "Ready: waiting for an admin to approve",
  published: "Published",
  refused: "Refused",
  cancelled: "Cancelled",
  failed: "Failed",
};

function TaskStatus() {
  const { app, data, error, setError } = useToolResult<Started>("TaskStatus");
  const [status, setStatus] = useState<Status | null>(null);
  const reportId = data?.taskId ?? data?.report_id;

  useEffect(() => {
    if (!app || !reportId) return;
    let stopped = false;
    async function poll() {
      const result = await callTool(app!, "get_report_status", { report_id: reportId });
      if (stopped) return;
      if (result.isError) return setError(textOf(result));
      const next = result.structuredContent as Status;
      setStatus(next);
      if (!DONE.includes(next.status)) setTimeout(poll, 3000);
    }
    void poll();
    return () => {
      stopped = true;
    };
  }, [app, reportId, setError]);

  if (!status) return <Shell title="Sales report" error={error}><p className="muted">Starting the report…</p></Shell>;
  const years = status.to_year > status.year ? `${status.year}–${status.to_year}` : `${status.year}`;
  const step = Math.max(0, STEPS.indexOf(status.status));
  return (
    <Shell title={`Sales report ${years}`} error={error}>
      <p>
        <strong>{LABELS[status.status] ?? status.status}</strong>
        {status.error ? <span className="error"> — {status.error}</span> : null}
      </p>
      {!DONE.includes(status.status) && <progress max={STEPS.length - 1} value={step} style={{ width: "100%" }} />}
      {status.question && <p className="muted">{status.question}</p>}
      {status.summary && (
        <>
          <p>
            Revenue <strong>{rupees(status.summary.revenue)}</strong> from {status.summary.orders} orders.
          </p>
          <table>
            <thead><tr><th>Top products</th><th className="num">Revenue</th></tr></thead>
            <tbody>{status.summary.topProducts.map(([name, value]) => <tr key={name}><td>{name}</td><td className="num">{rupees(value)}</td></tr>)}</tbody>
          </table>
          <table style={{ marginTop: 8 }}>
            <thead><tr><th>Top customers</th><th className="num">Revenue</th></tr></thead>
            <tbody>{status.summary.topCustomers.map(([name, value]) => <tr key={name}><td>{name}</td><td className="num">{rupees(value)}</td></tr>)}</tbody>
          </table>
        </>
      )}
    </Shell>
  );
}

mount(<TaskStatus />);
