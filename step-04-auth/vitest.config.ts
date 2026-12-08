import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// The Better Auth migrations in ./migrations, read here in Node and applied
// to each test run's fresh local D1 database by test/apply-migrations.ts.
const migrations = await readD1Migrations("./migrations");

// Runs the tests inside the real Workers runtime (workerd), using the same
// wrangler.jsonc as `npm run dev` and `npm test`.
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: migrations,
          // Fixed test values, so tests never need your .dev.vars and never
          // see your real secret.
          BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-0123",
          BETTER_AUTH_URL: "http://localhost:8787",
        },
      },
    }),
  ],
  test: {
    setupFiles: ["./test/apply-migrations.ts"],
    // The first request in each file cold-starts workerd, which can pass 5s on Windows.
    testTimeout: 20_000,
  },
});
