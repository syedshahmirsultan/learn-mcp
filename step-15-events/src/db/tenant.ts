import type { Client } from "pg";
import { env } from "cloudflare:workers";
import type { Placement, TenantContext } from "../tenant/context";
import { withDb } from "./client";
import { connectionStringFor, dedicatedHyperdrive, isDedicatedBinding } from "./router";

/**
 * THE way every tool and resource reaches the business database.
 *
 * forTenant opens one transaction, tells Postgres which company it is for,
 * runs the tool's queries, and commits:
 *
 *   BEGIN [READ ONLY]
 *   SELECT set_config('app.tenant_id', $1, true)   -- $1 = ctx.orgId
 *   ...the tool's queries...
 *   COMMIT        (or ROLLBACK if anything threw)
 *
 * Why each part:
 * - The database comes from the tenant router (./router.ts): the shared one
 *   for a shared-tier company, its own for a dedicated one. Tools never know.
 * - The company comes from `ctx`, which src/index.ts built from the
 *   VERIFIED access token. No tool input can change it.
 * - It goes in as a query parameter ($1), never pasted into SQL text.
 * - set_config(..., true) is "local": it ends with this transaction. With
 *   Hyperdrive the connection goes back to a shared pool afterwards, and a
 *   plain SET would still be there for the next request, maybe another
 *   company's (book lesson 19.9).
 * - The row-level security policies (migration 0007) compare every row's
 *   org_id with this setting. A query run without forTenant has no company
 *   set, so it sees no rows at all: a mistake fails closed, not open.
 *
 * Tools still filter by org_id in their own SQL too. Row-level security is the
 * second guard, not a reason to drop the first (see NOTES.md: the query check).
 *
 * src/tools, src/resources and src/sales never import ./client directly;
 * test/query-check.test.ts fails if one does.
 */
export async function forTenant<T>(
  ctx: Pick<TenantContext, "orgId" | "placement">,
  fn: (db: Client) => Promise<T>,
  options: { readOnly?: boolean } = {},
): Promise<T> {
  // Fail closed in code as well as in the database: never run with no company.
  if (!ctx.orgId) throw new Error("forTenant needs the caller's company");
  // The tenant router picks the company's database: shared or dedicated.
  return withDb(connectionStringFor(ctx), async (db) => {
    // READ ONLY: Postgres itself refuses INSERT, UPDATE or DELETE, so a
    // read-only tool can't change data even if one of its queries is wrong.
    await db.query(options.readOnly ? "BEGIN READ ONLY" : "BEGIN");
    try {
      await db.query("SELECT set_config('app.tenant_id', $1, true)", [ctx.orgId]);
      const result = await fn(db);
      await db.query("COMMIT");
      return result;
    } catch (err) {
      await db.query("ROLLBACK").catch(() => {});
      throw err;
    }
  });
}

/**
 * Where a company's data lives, read from the tenants table (migration 0008)
 * in the SHARED database, the catalog. Called once per request by the tenant
 * module (src/tenant/resolve.ts), before the tools run.
 *
 * It reads inside a transaction with the company set, like every other read,
 * so row-level security lets it see this company's row and no other.
 * No row means the shared tier: every new company starts there.
 */
export async function lookupPlacement(orgId: string): Promise<Placement> {
  if (!orgId) throw new Error("lookupPlacement needs a company");
  const row = await withDb(env.HYPERDRIVE.connectionString, async (db) => {
    await db.query("BEGIN READ ONLY");
    try {
      await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      const { rows } = await db.query<{ tier: string; db_binding: string | null }>(
        "SELECT tier, db_binding FROM tenants WHERE org_id = $1",
        [orgId],
      );
      await db.query("COMMIT");
      return rows[0];
    } catch (err) {
      await db.query("ROLLBACK").catch(() => {});
      throw err;
    }
  });
  if (!row || row.tier === "shared") return { tier: "shared" };
  // Fail closed: a dedicated company whose binding the Worker doesn't have is
  // refused, never quietly served from the shared tables.
  if (!isDedicatedBinding(row.db_binding) || !dedicatedHyperdrive(row.db_binding)) {
    throw new Error(`Company's dedicated database binding is not configured on this Worker`);
  }
  return { tier: "dedicated", binding: row.db_binding };
}
