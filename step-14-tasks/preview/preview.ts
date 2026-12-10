// A pretend host (like Claude or ChatGPT) for the widgets, using the standard AppBridge from ext-apps.
// It shows each built widget in an iframe, sends it a sample tool result, and answers the widget's
// own tool calls (Next page, regrouping, Create order) with sample data. Run: npm run preview:widgets
import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";

const orders = Array.from({ length: 23 }, (_, i) => ({
  order_id: 2023 - i, date: `2026-11-${String(28 - i).padStart(2, "0")}`, customer: ["Zain Store", "Lahore Mart", "Quetta Foods"][i % 3],
  city: ["Lahore", "Lahore", "Quetta"][i % 3], lines: 2, units: 10 + i, total: 5000 + i * 731,
}));
const page = (start: number) => ({ orders: orders.slice(start, start + 10), nextCursor: start + 10 < orders.length ? String(start + 10) : null });
const summary = (by: string) => ({
  by, totalRevenue: 3167700, groupCount: 4,
  groups: [{ label: by === "month" ? "2026-09" : "Basmati Rice 5kg", revenue: 912000, orders: 30, units: 400 }, { label: by === "month" ? "2026-10" : "Cooking Oil 1L", revenue: 701500, orders: 22, units: 900 }, { label: by === "month" ? "2026-11" : "Turmeric 200g", revenue: 232260, orders: 11, units: 202 }],
});
const form = { customers: ["Lahore Mart", "Zain Store"], products: [{ name: "Cooking Oil 1L", price: 640 }, { name: "Basmati Rice 5kg", price: 2150 }], customer: "Zain Store" };
const result = (data: object, text = "ok") => ({ content: [{ type: "text" as const, text }], structuredContent: data as Record<string, unknown> });

const WIDGETS: [string, object][] = [["orders-table", page(0)], ["sales-chart", summary("month")], ["order-form", form]];
const dark = document.getElementById("dark") as HTMLInputElement;
const bridges: AppBridge[] = [];

for (const [widget, data] of WIDGETS) {
  const iframe = document.createElement("iframe");
  iframe.src = `/widgets/${widget}.html`;
  document.getElementById("frames")!.append(widget, iframe);
  const bridge = new AppBridge(null, { name: "Preview host", version: "1.0.0" }, { serverTools: {}, updateModelContext: { text: {} } }, {
    hostContext: { theme: dark.checked ? "dark" : "light" },
  });
  bridge.oncalltool = async ({ name, arguments: args }) => {
    if (name === "list_orders") return result(page(Number(args?.cursor ?? 0)));
    if (name === "get_sales_summary") return result(summary(String(args?.by)));
    if (name === "create_order") return result({}, `Created order #2024 for ${args?.customer}.`);
    return { isError: true, content: [{ type: "text", text: `No such tool: ${name}` }] };
  };
  bridge.onupdatemodelcontext = async () => ({});
  bridge.onsizechange = ({ height }) => { if (height) iframe.style.height = `${height}px`; };
  bridge.oninitialized = () => {
    void bridge.sendToolInput({ arguments: {} });
    void bridge.sendToolResult(result(data));
  };
  iframe.onload = () => void bridge.connect(new PostMessageTransport(iframe.contentWindow!, iframe.contentWindow!));
  bridges.push(bridge);
}

dark.onchange = () => {
  document.body.classList.toggle("dark", dark.checked);
  for (const bridge of bridges) bridge.setHostContext({ theme: dark.checked ? "dark" : "light" });
};
