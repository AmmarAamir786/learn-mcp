import { builtinModules } from "node:module";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { TEST_DATABASE_URL } from "./test/postgres.ts";

// Run the tests inside Cloudflare's Workers runtime, as in production.
export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          BETTER_AUTH_URL: "http://localhost",
          DATABASE_URL: TEST_DATABASE_URL,
          BETTER_AUTH_SECRET: "a-made-up-value-that-only-the-tests-use",
          MIGRATIONS: await readD1Migrations("./migrations"),
        },
      },
    })),
  ],
  test: {
    globalSetup: ["./test/postgres.ts"],
    setupFiles: ["./test/setup.ts"],
    // Packs pg into one file first, because the test runtime can't load its many small files.
    deps: { optimizer: { ssr: { enabled: true, include: ["pg"], rolldownOptions: { external: [...builtinModules, /^(node|cloudflare):/] } } } },
  },
});
