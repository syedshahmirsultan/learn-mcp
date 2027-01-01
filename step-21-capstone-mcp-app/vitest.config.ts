import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { resolve } from "node:path";
import { existsSync, readdirSync, readFileSync } from "node:fs";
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

// The Worker's HYPERDRIVE binding points at the run's own database, as the
// connector role stockroom_app, exactly the rights production has. Set here
// so it wins over the dev branch's string in your .env file.
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = testDb.appUrl;
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE_1 = testDb.enterpriseAppUrl;

// The server's source files, for the static part of test/query-check.test.ts:
// the Workers runtime the tests run in can't read the project's files.
const sources = Object.fromEntries(
  readdirSync("src", { recursive: true })
    .map((f) => String(f).replace(/\\/g, "/"))
    .filter((f) => f.endsWith(".ts"))
    .map((f) => [`src/${f}`, readFileSync(`src/${f}`, "utf8")]),
);

// The sample sales policies (policies/<company>/<document>.md), for the
// tests that load them with the test embedder, read here for the same reason.
const policies = Object.fromEntries(
  readdirSync("policies").map((company) => [
    company,
    readdirSync(`policies/${company}`)
      .filter((f) => f.endsWith(".md"))
      .sort()
      .map((f) => ({ documentId: f.slice(0, -3), text: readFileSync(`policies/${company}/${f}`, "utf8") })),
  ]),
);

// Runs the tests inside the real Workers runtime (workerd), using the same
// cloudflare.config.ts as `npm run dev` and `npm run deploy`.
export default defineConfig({
  plugins: [
    cloudflareTest({
      // Read the Worker, its bindings and compatibility date from cloudflare.config.ts.
      config: true,
      // No remote bindings: the AI binding is never connected to Cloudflare in
      // tests, so they need no network to Cloudflare and no cf login
      // (CI has neither). Embeddings come from the test embedder instead.
      remoteBindings: false,
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: migrations,
          // Fixed test values, so tests never need your .dev.vars and never
          // see your real secret.
          BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-0123",
          CONFIRMATION_SECRET: "test-confirmation-key-test-confirmation-key",
          // Made up. The tests answer for Stripe themselves (test/stripe.ts).
          STRIPE_SECRET_KEY: "rk_test_madeup",
          STRIPE_WEBHOOK_SECRET: "whsec_madeup-for-tests",
          BETTER_AUTH_URL: "http://localhost:8787",
          // Test-only: the OWNER role on the run's own database, for tests
          // that seed data or inspect the schema (test/owner-db.ts). The
          // Worker's own code never reads it.
          TEST_OWNER_DATABASE_URL: testDb.url,
          // The same, for the dedicated (enterprise) database.
          TEST_ENTERPRISE_OWNER_DATABASE_URL: testDb.enterpriseUrl,
          TEST_SOURCES: sources,
          TEST_POLICIES: policies,
          // The retrieval question set and its CI baseline (test/retrieval-eval.test.ts).
          TEST_EVALS: {
            questions: JSON.parse(readFileSync("evals/retrieval.json", "utf8")),
            baseline: JSON.parse(readFileSync("evals/retrieval-baseline.json", "utf8")),
          },
          // The offline, deterministic test embedder (src/embeddings/test-embedder.ts)
          // instead of bge-m3 on Workers AI.
          EMBEDDINGS: "test",
        },
        // The Worker under test talks to the run's own database, never to
        // your dev or step-21 branch.
        hyperdrives: { HYPERDRIVE: testDb.appUrl, HYPERDRIVE_ENTERPRISE_1: testDb.enterpriseAppUrl },
      },
    }),
  ],
  test: {
    // The widget tests (.tsx) need a browser, not this runtime: vitest.widgets.config.ts runs them.
    include: ["test/**/*.test.ts"],
    setupFiles: ["./test/apply-migrations.ts"],
    // Deletes the test database after the last test file.
    globalSetup: ["./test/db/global-setup.ts"],
    // The first request in each file cold-starts workerd, which can pass 5s on
    // Windows. Tests also open real connections to Neon with no Hyperdrive
    // pool in between, and from step 7 every request reads the tenants table
    // too, so a test making several tool calls needs more than 20s. In step 16
    // each call that changes data also saves two audit rows, and most ask for a
    // confirmation first, so a test with a dozen of them can pass 60s.
    testTimeout: 180_000,
  },
});
