// Serves the preview host and the BUILT widgets (dist/widgets) side by side. Run: npm run preview:widgets
import { defineConfig } from "vite";

export default defineConfig({ root: "preview", publicDir: "../dist", server: { port: 5174 } });
