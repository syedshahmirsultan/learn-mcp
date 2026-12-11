/**
 * Every tenant database this step has, in one list, for the scripts that run
 * on your machine (migrations, passwords, Hyperdrive configs). Runs in Node,
 * never in the Worker.
 *
 * - "HYPERDRIVE": the shared database (neondb), with the shared tables and
 *   the tenants table. Its owner URL is MIGRATION_DATABASE_URL.
 * - Each dedicated database: the binding name the tenants table and
 *   cloudflare.config.ts uses, its Neon database name, and its Hyperdrive config
 *   name. Its owner URL is MIGRATION_DATABASE_URL_<binding>.
 *
 * Add a dedicated database here, in src/db/router.ts (DEDICATED_BINDINGS) and
 * in cloudflare.config.ts together.
 */
export interface TenantDatabase {
  binding: string;
  database: string;
  hyperdriveName: string;
}

export const SHARED: TenantDatabase = { binding: "HYPERDRIVE", database: "neondb", hyperdriveName: "learn-mcp-step-10" };

export const DEDICATED: TenantDatabase[] = [
  { binding: "HYPERDRIVE_ENTERPRISE_1", database: "tenant_enterprise_1", hyperdriveName: "learn-mcp-step-10-enterprise-1" },
];

export const ALL = [SHARED, ...DEDICATED];

/** The owner role's direct URL for one tenant database, from the env file the npm script loaded. */
export function ownerUrlFor(db: TenantDatabase): string | undefined {
  return db === SHARED ? process.env.MIGRATION_DATABASE_URL : process.env[`MIGRATION_DATABASE_URL_${db.binding}`];
}

/** The same URL with another database name: the connector role works on every database of its branch. */
export function withDatabase(url: string, database: string): string {
  const u = new URL(url);
  u.pathname = `/${database}`;
  return u.toString();
}
