// Shared by every widget: connecting to the host, following its theme, and small helpers.
// Only the standard MCP Apps API (@modelcontextprotocol/ext-apps) is used, so the same widget
// works in Claude and in ChatGPT. Nothing here is specific to one host.
import { type App, useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import { type ReactNode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

export type ToolResult = { isError?: boolean; content?: { type: string; text?: string }[]; structuredContent?: unknown };

export function textOf(result: ToolResult) {
  return result.content?.find((block) => block.type === "text")?.text ?? "Something went wrong.";
}

// Connects to the host and receives the result of the tool this widget belongs to.
export function useToolResult<Data>(name: string) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { app, error: connectError } = useApp({
    appInfo: { name, version: "1.0.0" },
    capabilities: {},
    // The widget's height follows its content, so the host never shows a scroll bar inside it.
    autoResize: true,
    // Handlers are set before connecting, so the first result is never missed.
    onAppCreated: (created) => {
      created.ontoolresult = (result: ToolResult) => {
        if (result.isError) setError(textOf(result));
        else setData(result.structuredContent as Data);
      };
      created.ontoolcancelled = () => setError("The request was cancelled.");
    },
  });
  // Uses the host's colours, fonts and corner radius (its CSS variables), so the widget looks native.
  useHostStyles(app, app?.getHostContext());
  useThemeClass(app);
  return { app, data, setData, error: error ?? connectError?.message ?? null, setError };
}

// Puts "dark" on <html> when the host is in dark mode, and follows it when it changes.
function useThemeClass(app: App | null) {
  useEffect(() => {
    if (!app) return;
    const apply = (theme?: string) => document.documentElement.classList.toggle("dark", theme === "dark");
    apply(app.getHostContext()?.theme);
    const previous = app.onhostcontextchanged;
    app.onhostcontextchanged = (context) => {
      previous?.(context);
      if (context.theme) apply(context.theme);
    };
  }, [app]);
}

// Calls one of our server's tools from inside the widget. The host sends it with the user's own
// connection, so the server checks the token and the company again, exactly as for the model's calls.
export async function callTool(app: App, name: string, args: Record<string, unknown>) {
  return (await app.callServerTool({ name, arguments: args })) as ToolResult;
}

export const rupees = (n: number) => `Rs ${n.toLocaleString("en-PK", { maximumFractionDigits: 0 })}`;

export function Shell({ title, children, error }: { title: string; children: ReactNode; error?: string | null }) {
  return (
    <main className="widget">
      <h1>{title}</h1>
      {error ? <p className="error" role="alert">{error}</p> : children}
    </main>
  );
}

export function mount(element: ReactNode) {
  createRoot(document.getElementById("root")!).render(element);
}
