import { builtinModules } from "node:module";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { TEST_APP_URL, TEST_ENTERPRISE_APP_URL, TEST_ENTERPRISE_OWNER_URL, TEST_OWNER_URL } from "./test/postgres.ts";

// In the tests, the Hyperdrive binding points straight at the test Postgres, signed in as stockroom_app.
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = TEST_APP_URL;
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE = TEST_ENTERPRISE_APP_URL;

// Run the tests inside Cloudflare's Workers runtime, as in production.
export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: "./wrangler.jsonc" },
      // Tests never reach Cloudflare's network or need a login.
      remoteBindings: false,
      miniflare: {
        // The wrangler config uses today's date, as each step should. The installed test runtime
        // only knows dates up to 2026-12-06, so the tests use that. (wrangler dev falls back on its own.)
        compatibilityDate: "2026-12-06",
        hyperdrives: { HYPERDRIVE: TEST_APP_URL, HYPERDRIVE_ENTERPRISE: TEST_ENTERPRISE_APP_URL },
        bindings: {
          BETTER_AUTH_URL: "http://localhost",
          BETTER_AUTH_SECRET: "a-made-up-value-that-only-the-tests-use",
          // Only the tests get these: they act as the owner and as the server's role directly.
          TEST_OWNER_URL,
          TEST_APP_URL,
          TEST_ENTERPRISE_OWNER_URL,
          TEST_ENTERPRISE_APP_URL,
          MIGRATIONS: await readD1Migrations("./migrations"),
        },
      },
    })),
  ],
  test: {
    globalSetup: ["./test/postgres.ts"],
    setupFiles: ["./test/setup.ts"],
    // The test files share one database, so run them one after another.
    fileParallelism: false,
    // Give the test Postgres time to shut down, so it doesn't keep its port after the run.
    teardownTimeout: 30_000,
    // Packs pg into one file first, because the test runtime can't load its many small files.
    deps: { optimizer: { ssr: { enabled: true, include: ["pg"], rolldownOptions: { external: [...builtinModules, /^(node|cloudflare):/] } } } },
  },
});
