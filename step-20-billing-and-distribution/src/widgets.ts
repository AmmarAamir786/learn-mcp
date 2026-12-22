// The MCP Apps widgets: each one is a self-contained HTML page served as a ui:// resource.
// A tool names its widget in _meta.ui.resourceUri. When the model calls the tool, the host (Claude or
// ChatGPT) reads that resource, shows it in a sandboxed iframe, and passes the tool's result to it.
// The HTML is the same for every company: it holds no data. The data arrives only through tool results,
// and every tool checks the caller's company first.
import { RESOURCE_MIME_TYPE, RESOURCE_URI_META_KEY, registerAppResource } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { WIDGET_HTML } from "./widgets.generated";

type Widget = keyof typeof WIDGET_HTML;

const TITLES: Record<Widget, string> = {
  "orders-table": "Orders table",
  "sales-chart": "Sales chart",
  "order-form": "Order form",
  "task-status": "Report progress",
  dashboard: "Sales dashboard",
  plan: "Plan and usage",
};

export const widgetUri = (widget: Widget) => `ui://stockroom/${widget}.html`;

// The _meta a tool needs to show a widget. The second key is the older name some hosts still read.
export function widgetMeta(widget: Widget) {
  return { ui: { resourceUri: widgetUri(widget) }, [RESOURCE_URI_META_KEY]: widgetUri(widget) };
}

export function registerWidgets(server: McpServer) {
  for (const widget of Object.keys(WIDGET_HTML) as Widget[]) {
    registerAppResource(server, TITLES[widget], widgetUri(widget), { description: `The ${TITLES[widget].toLowerCase()} widget.` }, async () => ({
      contents: [{ uri: widgetUri(widget), mimeType: RESOURCE_MIME_TYPE, text: WIDGET_HTML[widget] }],
    }));
  }
}
