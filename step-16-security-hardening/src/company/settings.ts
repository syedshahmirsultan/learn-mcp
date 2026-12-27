import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import { tenantKey, type TenantContext } from "../tenant";

/**
 * A company's settings: stored in Neon (company_settings, migration 0010,
 * row-level security) and cached in Workers KV.
 *
 * The KV key is tenantKey(ctx, "settings") = "org:<orgId>:settings", built
 * only from the verified context, so a cached answer can never be another
 * company's. Reads try KV first; a miss reads Neon inside the company's
 * transaction and fills the cache. update_company_settings writes Neon, then
 * deletes the key, so the next read fetches the new values.
 *
 * KV is eventually consistent: the delete reaches every Cloudflare location
 * within about a minute, so another location may serve the old values for up
 * to that long. That's fine for settings, never for permissions (roles are
 * always read from D1 on each request, never cached).
 */

export const CURRENCIES = ["PKR", "USD", "EUR", "GBP", "AED", "SAR"] as const;

export const CompanySettings = z.object({
  currency: z.enum(CURRENCIES).describe("ISO 4217 currency the company reports in."),
  fiscalYearStartMonth: z.number().int().min(1).max(12).describe("Month the financial year starts (1 = January)."),
  salesThreshold: z.number().min(0).describe("Orders at or above this total count as large, in the company's currency."),
  monthlyTarget: z
    .number()
    .positive()
    .nullable()
    .describe("Sales target for each calendar month, in the company's currency. Reaching it sends the event sales.threshold_reached. Null: no target."),
  updatedAt: z.string().describe("When the settings last changed (ISO 8601, UTC)."),
});
export type CompanySettings = z.infer<typeof CompanySettings>;

/** The monthly target in words, for the settings tools. */
export const describeTarget = ({ monthlyTarget, currency }: CompanySettings) =>
  monthlyTarget === null ? "no monthly sales target" : `monthly sales target ${monthlyTarget} ${currency}`;

/** What the cache holds: the settings, or a note that the company has none yet. */
const Cached = z.object({ settings: CompanySettings.nullable() });

/** How long a cached copy may live even if nobody updates it (seconds). */
const CACHE_TTL = 300;

export async function getSettings(ctx: TenantContext): Promise<{ settings: CompanySettings | null; fromCache: boolean }> {
  const key = tenantKey(ctx, "settings");
  const hit = Cached.safeParse(await env.SETTINGS_CACHE.get(key, "json"));
  if (hit.success) return { settings: hit.data.settings, fromCache: true };

  const settings = await forTenant(ctx, (db) => readSettings(db, ctx.orgId), { readOnly: true });
  await env.SETTINGS_CACHE.put(key, JSON.stringify({ settings }), { expirationTtl: CACHE_TTL });
  return { settings, fromCache: false };
}

/** The settings as saved, never the cached copy: for showing an admin what a change overwrites. */
export const savedSettings = (ctx: TenantContext) => forTenant(ctx, (db) => readSettings(db, ctx.orgId), { readOnly: true });

export interface SettingsChange {
  currency?: (typeof CURRENCIES)[number];
  fiscalYearStartMonth?: number;
  salesThreshold?: number;
  /** null removes the target. */
  monthlyTarget?: number | null;
}

export class SettingsIncompleteError extends Error {
  constructor() {
    super("This company has no settings yet, so the first update must set all three: currency, fiscalYearStartMonth and salesThreshold.");
  }
}

/**
 * Writes the changed fields (currency, month and large-order threshold the first time), then clears the
 * cache. Admin-only: the TOOL checks the role before calling this.
 */
export async function updateSettings(ctx: TenantContext, change: SettingsChange): Promise<CompanySettings> {
  const saved = await forTenant(ctx, async (db) => {
    const current = await readSettings(db, ctx.orgId);
    const next = {
      currency: change.currency ?? current?.currency,
      fiscalYearStartMonth: change.fiscalYearStartMonth ?? current?.fiscalYearStartMonth,
      salesThreshold: change.salesThreshold ?? current?.salesThreshold,
      // Not ??: null is an answer here (no target), only undefined means "leave it".
      monthlyTarget: change.monthlyTarget === undefined ? (current?.monthlyTarget ?? null) : change.monthlyTarget,
    };
    if (next.currency === undefined || next.fiscalYearStartMonth === undefined || next.salesThreshold === undefined) {
      throw new SettingsIncompleteError();
    }
    await db.query(
      `INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, monthly_target, updated_by, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, now())
       ON CONFLICT (org_id) DO UPDATE
         SET currency = EXCLUDED.currency,
             fiscal_year_start_month = EXCLUDED.fiscal_year_start_month,
             sales_threshold = EXCLUDED.sales_threshold,
             monthly_target = EXCLUDED.monthly_target,
             updated_by = EXCLUDED.updated_by,
             updated_at = now()`,
      [ctx.orgId, next.currency, next.fiscalYearStartMonth, next.salesThreshold, next.monthlyTarget, ctx.userId],
    );
    return (await readSettings(db, ctx.orgId))!;
  });
  // After the write has committed: the next read, anywhere, refetches.
  await env.SETTINGS_CACHE.delete(tenantKey(ctx, "settings"));
  return saved;
}

async function readSettings(db: import("pg").Client, orgId: string): Promise<CompanySettings | null> {
  const { rows } = await db.query<{ currency: string; month: number; threshold: string; target: string | null; updated_at: Date }>(
    `SELECT currency, fiscal_year_start_month AS month, sales_threshold AS threshold, monthly_target AS target, updated_at
       FROM company_settings WHERE org_id = $1`,
    [orgId],
  );
  const r = rows[0];
  if (!r) return null;
  return CompanySettings.parse({
    currency: r.currency,
    fiscalYearStartMonth: r.month,
    salesThreshold: Number(r.threshold),
    monthlyTarget: r.target === null ? null : Number(r.target),
    updatedAt: r.updated_at.toISOString(),
  });
}
