import type { D1Migration } from "cloudflare:test";

// Bindings that only exist in tests (set in vitest.config.ts).
declare global {
  namespace Cloudflare {
    interface Env {
      TEST_MIGRATIONS: D1Migration[];
      /** The dedicated database's binding: in tests only, not in step 21's cloudflare.config.ts. */
      HYPERDRIVE_ENTERPRISE_1: Hyperdrive;
      /** The owner role on the test run's database (test/owner-db.ts). */
      TEST_OWNER_DATABASE_URL: string;
      /** The owner role on the test run's dedicated (enterprise) database. */
      TEST_ENTERPRISE_OWNER_DATABASE_URL: string;
      /** Every .ts file under src/, as { "src/tools/x.ts": text }, for test/query-check.test.ts. */
      TEST_SOURCES: Record<string, string>;
    }
  }
}
export {};
