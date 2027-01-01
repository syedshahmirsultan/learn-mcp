import type { Client } from "pg";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import type { TenantContext } from "../tenant";

/**
 * A company's settings, one row in Neon (company_settings, migration 0003,
 * row-level security). Read fresh every time, not cached: it is one small row,
 * and a change must count at once for everybody in the company.
 */

export const CURRENCIES = ["PKR", "USD", "EUR", "GBP", "AED", "SAR"] as const;

/** An IANA name such as Asia/Karachi. Not an offset such as +05:00, which would be wrong for half the year in many places. */
const NAME = /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){0,2}$/;

export function isTimeZone(name: string): boolean {
  if (!NAME.test(name)) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

export const CompanySettings = z.object({
  currency: z.enum(CURRENCIES).describe("ISO 4217 currency for costs and order totals."),
  timeZone: z.string().describe("IANA time zone, such as Asia/Karachi. It decides which day something happened on."),
  updatedAt: z.string().describe("When the settings last changed (ISO 8601, UTC)."),
});
export type CompanySettings = z.infer<typeof CompanySettings>;

export const inWords = ({ currency, timeZone }: Pick<CompanySettings, "currency" | "timeZone">): string => `currency ${currency}, time zone ${timeZone}`;

/** The company's settings, or null when a manager hasn't set them yet. */
export const getSettings = (ctx: TenantContext): Promise<CompanySettings | null> => forTenant(ctx, (db) => readSettings(db, ctx.orgId), { readOnly: true });

export interface SettingsChange {
  currency?: (typeof CURRENCIES)[number];
  timeZone?: string;
}

export class SettingsIncompleteError extends Error {
  constructor() {
    super("This company has no settings yet, so the first update must set both: currency and timeZone. Nothing was changed.");
  }
}

/**
 * Writes the changed fields, and says what was there before. Managers only:
 * the TOOL checks the role before calling this.
 */
export async function updateSettings(ctx: TenantContext, change: SettingsChange): Promise<{ before: CompanySettings | null; settings: CompanySettings }> {
  return forTenant(ctx, async (db) => {
    const before = await readSettings(db, ctx.orgId, "FOR UPDATE");
    const currency = change.currency ?? before?.currency;
    const timeZone = change.timeZone ?? before?.timeZone;
    if (currency === undefined || timeZone === undefined) throw new SettingsIncompleteError();
    await db.query(
      `INSERT INTO company_settings (org_id, currency, time_zone, updated_by) VALUES ($1, $2, $3, $4)
       ON CONFLICT (org_id) DO UPDATE
         SET currency = EXCLUDED.currency, time_zone = EXCLUDED.time_zone, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [ctx.orgId, currency, timeZone, ctx.userId],
    );
    return { before, settings: (await readSettings(db, ctx.orgId))! };
  });
}

/** Runs inside the company's transaction, and filters by org_id itself as well. */
export async function readSettings(db: Client, orgId: string, lock: "" | "FOR UPDATE" = ""): Promise<CompanySettings | null> {
  const { rows } = await db.query<{ currency: string; time_zone: string; updated_at: Date }>(
    `SELECT currency, time_zone, updated_at FROM company_settings WHERE org_id = $1 ${lock}`,
    [orgId],
  );
  const r = rows[0];
  return r ? CompanySettings.parse({ currency: r.currency, timeZone: r.time_zone, updatedAt: r.updated_at.toISOString() }) : null;
}
