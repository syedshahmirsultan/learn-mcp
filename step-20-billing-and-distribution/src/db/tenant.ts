import type { Client } from "pg";
import { env } from "cloudflare:workers";
import type { PlanName } from "../billing/plans";
import type { Placement, TenantContext } from "../tenant/context";
import { inSpan } from "../observe/spans";
import { SERVICE_ROLES, type ServiceEnvelope } from "../tenant/service";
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
  return inTransaction(ctx, fn, options);
}

/**
 * The same, for a job with no person behind it (src/tenant/service.ts): one
 * transaction for one company, as the service's own Postgres role, which can
 * do that job and nothing else (migration 0020).
 *
 * There is no request to resolve the company's database once, so it is looked
 * up here. The role name comes from our own table of services, never from the
 * message.
 */
export async function forService<T>(who: ServiceEnvelope, fn: (db: Client) => Promise<T>, options: { readOnly?: boolean } = {}): Promise<T> {
  // Plans are in the shared database for every company (forCatalog, below).
  const placement = who.service === "billing" ? CATALOG : await lookupPlacement(who.orgId);
  return inTransaction({ orgId: who.orgId, placement }, fn, { ...options, role: SERVICE_ROLES[who.service] });
}

/** The shared database, which also says where each company's data is and which plan it has. */
const CATALOG: Placement = { tier: "shared" };

/**
 * The same as forTenant, for the few tables that are in the shared database
 * even for a company with a database of its own: its plan (src/billing).
 */
export async function forCatalog<T>(ctx: Pick<TenantContext, "orgId">, fn: (db: Client) => Promise<T>, options: { readOnly?: boolean } = {}): Promise<T> {
  return inTransaction({ orgId: ctx.orgId, placement: CATALOG }, fn, options);
}

/**
 * THE WEBHOOK'S LOOKUP: which company is this Checkout session, or this
 * subscription, recorded for? Null if it isn't ours.
 *
 * A message from Stripe has no signed-in user. So no company is set, and
 * row-level security hides the record that would tell us. Each of these calls
 * one database function (migration 0022) that takes one exact ID and returns
 * the company, and nothing else. Whatever follows uses forService, as that company.
 * Only src/billing/webhook.ts calls them, after checking Stripe's signature.
 */
export const companyOfCheckoutSession = (sessionId: string): Promise<string | null> => findCompany("SELECT company_of_checkout_session($1) AS org", sessionId);
export const companyOfSubscription = (subscriptionId: string): Promise<string | null> => findCompany("SELECT company_of_subscription($1) AS org", subscriptionId);

function findCompany(sql: string, id: string): Promise<string | null> {
  return inSpan("db find company", { "db.system.name": "postgresql" }, () =>
    withDb(env.HYPERDRIVE.connectionString, async (db) => (await db.query<{ org: string | null }>(sql, [id])).rows[0].org),
  );
}

async function inTransaction<T>(
  ctx: Pick<TenantContext, "orgId" | "placement">,
  fn: (db: Client) => Promise<T>,
  options: { readOnly?: boolean; role?: (typeof SERVICE_ROLES)[keyof typeof SERVICE_ROLES] },
): Promise<T> {
  // Fail closed in code as well as in the database: never run with no company.
  if (!ctx.orgId) throw new Error("forTenant needs the caller's company");
  // The tenant router picks the company's database: shared or dedicated.
  const labels = { "db.system.name": "postgresql", "app.org_id": ctx.orgId, "app.tier": ctx.placement.tier, "app.read_only": options.readOnly === true, "app.service_role": options.role };
  return inSpan("db transaction", labels, () => withDb(connectionStringFor(ctx), async (db) => {
    // READ ONLY: Postgres itself refuses INSERT, UPDATE or DELETE, so a
    // read-only tool can't change data even if one of its queries is wrong.
    await db.query(options.readOnly ? "BEGIN READ ONLY" : "BEGIN");
    try {
      await db.query("SELECT set_config('app.tenant_id', $1, true)", [ctx.orgId]);
      // LOCAL, like the company: it ends with this transaction.
      if (options.role) await db.query(`SET LOCAL ROLE ${options.role}`);
      const result = await fn(db);
      await db.query("COMMIT");
      return result;
    } catch (err) {
      await db.query("ROLLBACK").catch(() => {});
      throw err;
    }
  }));
}

/**
 * Where a company's data lives (the tenants table, migration 0008) and which
 * plan it has (company_plans, migration 0022), read together from the SHARED
 * database, the catalog. Called once per request by the tenant module
 * (src/tenant/resolve.ts), before the tools run. Nothing is cached.
 *
 * It reads inside a transaction with the company set, like every other read,
 * so row-level security lets it see this company's row and no other.
 * No row means the shared tier and the Free plan: every new company starts there.
 */
export async function lookUpCompany(orgId: string): Promise<{ placement: Placement; plan: PlanName }> {
  if (!orgId) throw new Error("lookUpCompany needs a company");
  const row = await inSpan("db find company database", { "db.system.name": "postgresql", "app.org_id": orgId }, () => withDb(env.HYPERDRIVE.connectionString, async (db) => {
    await db.query("BEGIN READ ONLY");
    try {
      await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      const { rows } = await db.query<{ tier: string | null; db_binding: string | null; plan: PlanName | null }>(
        `SELECT t.tier, t.db_binding, p.plan
           FROM (SELECT $1::text AS org_id) me
           LEFT JOIN tenants t       ON t.org_id = me.org_id
           LEFT JOIN company_plans p ON p.org_id = me.org_id`,
        [orgId],
      );
      await db.query("COMMIT");
      return rows[0];
    } catch (err) {
      await db.query("ROLLBACK").catch(() => {});
      throw err;
    }
  }));
  const plan = row.plan ?? "free";
  if (row.tier === null || row.tier === "shared") return { placement: { tier: "shared" }, plan };
  // Fail closed: a dedicated company whose binding the Worker doesn't have is
  // refused, never quietly served from the shared tables.
  if (!isDedicatedBinding(row.db_binding) || !dedicatedHyperdrive(row.db_binding)) {
    throw new Error(`Company's dedicated database binding is not configured on this Worker`);
  }
  return { placement: { tier: "dedicated", binding: row.db_binding }, plan };
}

/** Only where the data lives, for work that runs outside a request. */
export const lookupPlacement = async (orgId: string): Promise<Placement> => (await lookUpCompany(orgId)).placement;
