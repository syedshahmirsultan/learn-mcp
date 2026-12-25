import { env } from "cloudflare:workers";
import { Client } from "pg";

/**
 * Test-only: runs `fn` as the OWNER role (neondb_owner) on the test run's
 * database, for setup and inspection the connector role is not allowed to
 * do: seeding companies with copy_demo_sales, reading schema_migrations,
 * inserting customers to test constraints.
 *
 * The Worker's own code always goes through src/db/client.ts (the
 * HYPERDRIVE binding, as stockroom_app). Tests that check what the server
 * can do must use that, not this.
 */
export async function withOwnerDb<T>(fn: (db: Client) => Promise<T>, database: "shared" | "enterprise" = "shared"): Promise<T> {
  const client = new Client({
    connectionString: database === "shared" ? env.TEST_OWNER_DATABASE_URL : env.TEST_ENTERPRISE_OWNER_DATABASE_URL,
  });
  client.on("error", () => {});
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => {});
  }
}
