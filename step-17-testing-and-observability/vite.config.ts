// Builds ONE widget (named by the WIDGET environment variable) into ONE self-contained HTML file:
// the React code, the ext-apps library and the CSS are all inlined, because the host's iframe
// may not load scripts from anywhere else. scripts/build-widgets.ts runs this once per widget.
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const widget = process.env.WIDGET;
if (!widget) throw new Error("Set WIDGET, or run npm run build:widgets.");

export default defineConfig({
  root: "widgets",
  plugins: [react(), viteSingleFile()],
  build: {
    outDir: "../dist/widgets",
    emptyOutDir: false,
    rollupOptions: { input: `widgets/${widget}.html` },
  },
});
