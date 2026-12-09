import type { Client } from "pg";
import type { Caller } from "../auth/caller";
import { withDb } from "./client";

/**
 * THE way every tool and resource reaches the business database.
 *
 * forTenant opens one transaction, tells Postgres which company it is for,
 * runs the tool's queries, and commits:
 *
 *   BEGIN [READ ONLY]
 *   SELECT set_config('app.tenant_id', $1, true)   -- $1 = caller.orgId
 *   ...the tool's queries...
 *   COMMIT        (or ROLLBACK if anything threw)
 *
 * Why each part:
 * - The company comes from `caller`, which src/index.ts built from the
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
  caller: Pick<Caller, "orgId">,
  fn: (db: Client) => Promise<T>,
  options: { readOnly?: boolean } = {},
): Promise<T> {
  // Fail closed in code as well as in the database: never run with no company.
  if (!caller.orgId) throw new Error("forTenant needs the caller's company");
  return withDb(async (db) => {
    // READ ONLY: Postgres itself refuses INSERT, UPDATE or DELETE, so a
    // read-only tool can't change data even if one of its queries is wrong.
    await db.query(options.readOnly ? "BEGIN READ ONLY" : "BEGIN");
    try {
      await db.query("SELECT set_config('app.tenant_id', $1, true)", [caller.orgId]);
      const result = await fn(db);
      await db.query("COMMIT");
      return result;
    } catch (err) {
      await db.query("ROLLBACK").catch(() => {});
      throw err;
    }
  });
}
