import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { withDb } from "../src/db/client";
import { forTenant } from "../src/db/tenant";
import { withOwnerDb } from "./owner-db";

// These run inside workerd against the test run's own Postgres database
// (vitest.config.ts made it and ran every migration on it), so they exercise
// the real pg driver over the Workers socket API, exactly like production.
describe("Postgres connection (src/db/client.ts)", () => {
  it("connects from the Worker and runs a query", async () => {
    const { rows } = await withDb(env.HYPERDRIVE.connectionString, (db) => db.query<{ answer: number }>("SELECT 1 + 1 AS answer"));
    expect(rows[0].answer).toBe(2);
  });

  it("the migration runner created schema_migrations", async () => {
    const { rows } = await withOwnerDb((db) =>
      db.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'schema_migrations'
         ORDER BY ordinal_position`,
      ),
    );
    expect(rows.map((r) => r.column_name)).toEqual(["version", "name", "checksum", "applied_at"]);
  });

  it("a read-only transaction refuses writes", async () => {
    await expect(
      forTenant({ orgId: "demo", placement: { tier: "shared" } }, (db) =>
        // company_settings is a table the connector MAY insert into, so the refusal
        // comes from the read-only transaction, not from a missing grant.
        db.query("INSERT INTO company_settings (org_id, currency, time_zone, updated_by) VALUES ('demo', 'PKR', 'UTC', 'x')"),
        { readOnly: true },
      ),
    ).rejects.toThrow(/read-only transaction/);
  });

  it("a dropped connection is logged, and the request gets a normal error instead of crashing", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await withDb(env.HYPERDRIVE.connectionString, async (db) => {
        const { rows } = await db.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
        // Kill this connection from a second one, as if Neon restarted.
        await withDb(env.HYPERDRIVE.connectionString, (other) => other.query("SELECT pg_terminate_backend($1)", [rows[0].pid]));
        await expect(db.query("SELECT 1")).rejects.toThrow();
      });
      expect(logged).toHaveBeenCalledWith("[db] connection error:", expect.any(String));
    } finally {
      logged.mockRestore();
    }
  });
});
