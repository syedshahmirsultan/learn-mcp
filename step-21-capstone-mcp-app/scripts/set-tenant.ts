/**
 * Moves a company between tiers in the tenants table (an operator's job,
 * done with the owner role, never by the Worker):
 *
 * npm run db:set-tenant:step-21 -- --org <company id> --dedicated HYPERDRIVE_ENTERPRISE_1 --reason "Contract: data kept apart"
 * npm run db:set-tenant:step-21 -- --org <company id> --shared
 * (db:set-tenant, without :step-21, does the same on your dev branch.)
 *
 * It only changes where the company's queries are routed. It does NOT copy
 * data, so it refuses to move a company that already has rows in the
 * database it would leave: a real move needs an export, an import and a
 * check, done one company at a time (book lesson 19.11).
 */
import { parseArgs } from "node:util";
import pg from "pg";
import { DEDICATED, SHARED, ownerUrlFor, type TenantDatabase } from "./tenant-databases.ts";

const { values } = parseArgs({
  options: {
    org: { type: "string" },
    dedicated: { type: "string" },
    shared: { type: "boolean" },
    reason: { type: "string" },
  },
});
const usage = 'Usage: --org <id> (--shared | --dedicated <BINDING> --reason "why")';
if (!values.org || values.shared === !!values.dedicated) {
  console.error(usage);
  process.exit(1);
}
const target = values.dedicated ? DEDICATED.find((d) => d.binding === values.dedicated) : SHARED;
if (!target) {
  console.error(`Unknown binding ${values.dedicated}. Known: ${DEDICATED.map((d) => d.binding).join(", ")}`);
  process.exit(1);
}
if (values.dedicated && !values.reason?.trim()) {
  console.error("A dedicated company needs a written --reason (book lesson 19.7).");
  process.exit(1);
}

const orgId = values.org;
const sharedUrl = ownerUrlFor(SHARED);
if (!sharedUrl) {
  console.error("MIGRATION_DATABASE_URL is not set (see .env.example).");
  process.exit(1);
}

const current = await query(sharedUrl, (c) =>
  c.query<{ tier: string; db_binding: string | null }>("SELECT tier, db_binding FROM tenants WHERE org_id = $1", [orgId]),
);
const from: TenantDatabase =
  current.rows[0]?.tier === "dedicated" ? DEDICATED.find((d) => d.binding === current.rows[0].db_binding) ?? SHARED : SHARED;

if (from.binding !== target.binding) {
  const fromUrl = ownerUrlFor(from);
  if (!fromUrl) {
    console.error(`No owner URL for ${from.binding}; can't check it holds no data for this company.`);
    process.exit(1);
  }
  const held = await query(fromUrl, (c) => tablesWithRowsOf(c, orgId));
  if (held.length) {
    console.error(`Refused: the company has rows in ${from.binding} (${held.join(", ")}). Moving data is not part of this script.`);
    process.exit(1);
  }
}

await query(sharedUrl, (c) =>
  c.query(
    `INSERT INTO tenants (org_id, tier, db_binding, reason) VALUES ($1, $2, $3, $4)
     ON CONFLICT (org_id) DO UPDATE SET tier = EXCLUDED.tier, db_binding = EXCLUDED.db_binding, reason = EXCLUDED.reason`,
    [orgId, values.dedicated ? "dedicated" : "shared", values.dedicated ?? null, values.dedicated ? values.reason!.trim() : null],
  ),
);
console.log(`Company ${orgId} now uses ${target.binding} (${values.dedicated ? "dedicated" : "shared"} tier).`);

/**
 * The tables where this company has rows. Every table with an org_id is looked
 * at, so a new one can't be forgotten. Not the catalog's own, which are kept in
 * the shared database for every company (src/db/tenant.ts, forCatalog).
 */
async function tablesWithRowsOf(c: pg.Client, org: string): Promise<string[]> {
  const catalog = ["tenants", "company_plans", "checkout_sessions", "stripe_events"];
  const { rows } = await c.query<{ name: string }>(
    `SELECT table_name AS name FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'org_id' AND table_name <> ALL($1) ORDER BY 1`,
    [catalog],
  );
  const held: string[] = [];
  for (const { name } of rows) {
    const found = await c.query(`SELECT 1 FROM ${c.escapeIdentifier(name)} WHERE org_id = $1 LIMIT 1`, [org]);
    if (found.rowCount) held.push(name);
  }
  return held;
}

async function query<T>(url: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  client.on("error", () => {});
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => {});
  }
}
