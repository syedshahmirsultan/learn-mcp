import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { resolve } from "node:path";
import { existsSync } from "node:fs";
import { CLEANUP_ENV, createTestDatabase } from "./test/db/test-database.ts";

// The Better Auth migrations in ./migrations, read here in Node and applied
// to each test run's fresh local D1 database by test/apply-migrations.ts.
const migrations = await readD1Migrations("./migrations");

// The test run's own Postgres database (see test/db/test-database.ts): a new
// Neon branch, or a fresh database on TEST_DATABASE_URL, migrated from 0001.
// .env.test (git-ignored) holds NEON_API_KEY and NEON_PROJECT_ID.
if (existsSync(".env.test")) process.loadEnvFile(".env.test");
const testDb = await createTestDatabase(resolve("db/migrations"));
process.env[CLEANUP_ENV] = JSON.stringify(testDb.cleanup);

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
          // The Worker under test talks to the run's own database, never to
          // your dev or step-05 branch.
          DATABASE_URL: testDb.url,
        },
      },
    }),
  ],
  test: {
    setupFiles: ["./test/apply-migrations.ts"],
    // Deletes the test database after the last test file.
    globalSetup: ["./test/db/global-setup.ts"],
    // The first request in each file cold-starts workerd, which can pass 5s on Windows.
    testTimeout: 20_000,
  },
});
