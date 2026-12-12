import { env } from "cloudflare:workers";
import type { TenantContext } from "../tenant/context";
export type { Placement } from "../tenant/context";

/**
 * THE TENANT ROUTER: which database a company's queries go to.
 *
 * - Shared tier: the shared Hyperdrive config (HYPERDRIVE), the shared
 *   tables, kept apart by row-level security.
 * - Dedicated tier: the company's own Neon database, through its own
 *   Hyperdrive config, named in the tenants table (migration 0008).
 *
 * Only src/db/tenant.ts (forTenant) and the tenant module call this. Tools,
 * resources and prompts never do, so no tool knows which tier it is using:
 * they call forTenant(ctx, ...) and get a client for the right database.
 * Both tiers still set app.tenant_id per transaction, so row-level security
 * guards a dedicated database too, in case a company is ever routed wrong.
 */

/**
 * Every Hyperdrive binding a dedicated company may use. A binding name read
 * from the database must be on this list, so a bad row can't point a company
 * at some other binding. Add one here (and in cloudflare.config.ts) per dedicated
 * database.
 */
export const DEDICATED_BINDINGS = ["HYPERDRIVE_ENTERPRISE_1"] as const;
export type DedicatedBinding = (typeof DEDICATED_BINDINGS)[number];

export function isDedicatedBinding(name: unknown): name is DedicatedBinding {
  return typeof name === "string" && (DEDICATED_BINDINGS as readonly string[]).includes(name);
}

/**
 * The Hyperdrive binding for a dedicated database, or undefined when the name
 * isn't on the list or this Worker was deployed without that binding (step 11
 * is: see cloudflare.config.ts). Callers must refuse on undefined, never fall
 * back to the shared database.
 */
export function dedicatedHyperdrive(
  name: unknown,
  bindings: Partial<Record<DedicatedBinding, Hyperdrive>> = env,
): Hyperdrive | undefined {
  return isDedicatedBinding(name) ? bindings[name] : undefined;
}

/** The connection string for the company's database. */
export function connectionStringFor(ctx: Pick<TenantContext, "placement">): string {
  const p = ctx.placement;
  if (p.tier === "shared") return env.HYPERDRIVE.connectionString;
  // Checked again here, not only when the row was read: fail closed.
  const hyperdrive = dedicatedHyperdrive(p.binding);
  if (!hyperdrive) throw new Error("Unknown dedicated database binding");
  return hyperdrive.connectionString;
}
