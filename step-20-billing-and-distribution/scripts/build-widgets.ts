// Builds every widget, then writes src/widgets.generated.ts, which holds each widget's HTML as a string.
// The server imports that file and serves each string as a ui:// resource.
// Use it with: npm run build:widgets (npm test, npm run dev and npm run deploy run it first).
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";

export const WIDGETS = ["orders-table", "sales-chart", "order-form", "task-status", "dashboard", "plan"];

rmSync("dist/widgets", { recursive: true, force: true });
const html: Record<string, string> = {};
for (const widget of WIDGETS) {
  execFileSync("npx", ["vite", "build", "--logLevel", "warn"], { stdio: "inherit", env: { ...process.env, WIDGET: widget }, shell: process.platform === "win32" });
  html[widget] = readFileSync(`dist/widgets/${widget}.html`, "utf8");
  console.log(`${widget}: ${(html[widget].length / 1024).toFixed(0)} KB`);
}
writeFileSync(
  "src/widgets.generated.ts",
  `// Made by scripts/build-widgets.ts. Don't edit: change widgets/ and run npm run build:widgets.\nexport const WIDGET_HTML = ${JSON.stringify(html)} as const;\n`,
);
