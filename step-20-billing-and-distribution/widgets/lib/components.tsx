// The widget library (step 19): small building blocks with consistent props and the host's theme.
// Every widget is made of these, and the dashboard widget composes them from the server's "blocks".
import { rupees } from "../shared";

export type Column = { key: string; label: string; numeric?: boolean; money?: boolean };
export type Group = { label: string; value: number };

// The dashboard's blocks. The server sends these; the widget only draws them (and escapes all text: React does).
export type Block =
  | { type: "kpi"; label: string; value: number; money?: boolean; change?: number | null }
  | { type: "table"; title: string; columns: Column[]; rows: Record<string, string | number>[] }
  | { type: "chart"; title: string; groups: Group[]; money?: boolean }
  | { type: "note"; text: string };

export function KpiCard({ label, value, money, change }: { label: string; value: number; money?: boolean; change?: number | null }) {
  return (
    <div className="kpi">
      <div className="muted">{label}</div>
      <div className="kpi-value">{money ? rupees(value) : value.toLocaleString("en-PK")}</div>
      {change != null && <div className={change >= 0 ? "ok" : "error"}>{`${change >= 0 ? "▲" : "▼"} ${Math.abs(change).toFixed(1)}%`}</div>}
    </div>
  );
}

export function DataTable({ columns, rows }: { columns: Column[]; rows: Record<string, string | number>[] }) {
  if (!rows.length) return <p className="muted">Nothing to show.</p>;
  return (
    <table>
      <thead>
        <tr>{columns.map((c) => <th key={c.key} className={c.numeric || c.money ? "num" : undefined}>{c.label}</th>)}</tr>
      </thead>
      <tbody>
        {rows.map((row, i) => (
          <tr key={i}>
            {columns.map((c) => {
              const value = row[c.key];
              const shown = c.money && typeof value === "number" ? rupees(value) : String(value ?? "");
              return <td key={c.key} className={c.numeric || c.money ? "num" : undefined}>{shown}</td>;
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// A horizontal bar chart in plain SVG (no chart library, so the bundle stays small).
export function BarChart({ groups, money = true }: { groups: Group[]; money?: boolean }) {
  const max = Math.max(...groups.map((g) => g.value), 1);
  const rowHeight = 24;
  return (
    <svg width="100%" height={groups.length * rowHeight} role="img" aria-label="Chart">
      {groups.map((group, i) => {
        // The longest bar takes 45% of the width, leaving room for its amount after it.
        const width = (group.value / max) * 45;
        const amount = money ? rupees(group.value) : group.value.toLocaleString("en-PK");
        return (
          <g key={group.label} transform={`translate(0, ${i * rowHeight})`}>
            <text x="0" y="16" fill="var(--text)" fontSize="12">{group.label.length > 22 ? `${group.label.slice(0, 21)}…` : group.label}</text>
            <rect x="34%" y="4" width={`${width}%`} height="16" rx="3" fill="var(--accent)">
              <title>{`${group.label}: ${amount}`}</title>
            </rect>
            <text x={`${35 + width}%`} y="16" fill="var(--muted)" fontSize="11">{amount}</text>
          </g>
        );
      })}
    </svg>
  );
}

export function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="section">
      <h2>{title}</h2>
      {children}
    </section>
  );
}

// Draws any list of blocks: KPIs in a row, then charts, tables and notes in order.
export function Blocks({ blocks }: { blocks: Block[] }) {
  const kpis = blocks.filter((b): b is Extract<Block, { type: "kpi" }> => b.type === "kpi");
  return (
    <>
      {kpis.length > 0 && <div className="kpi-row">{kpis.map((k) => <KpiCard key={k.label} {...k} />)}</div>}
      {blocks.map((block, i) => {
        if (block.type === "chart") return <Section key={i} title={block.title}><BarChart groups={block.groups} money={block.money ?? true} /></Section>;
        if (block.type === "table") return <Section key={i} title={block.title}><DataTable columns={block.columns} rows={block.rows} /></Section>;
        if (block.type === "note") return <p key={i} className="muted">{block.text}</p>;
        return null;
      })}
    </>
  );
}
