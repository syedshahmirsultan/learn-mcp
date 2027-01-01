import { signUpTestUser, type TestUser } from "./auth";
import { withOwnerDb } from "./owner-db";
import { giveSample } from "./sample";

/**
 * Two companies for the isolation tests, set up once per test file. Both are
 * on the shared tier, with their own settings, stock and orders (db/seed). Everything that can hold text
 * in B contains MARKER, so a test can search every response A gets for that
 * word: if it ever appears, B's data leaked to A.
 */
export const MARKER = "Zmarker";
export const SETTINGS = { a: { currency: "PKR", timeZone: "Asia/Almaty" }, b: { currency: "AED", timeZone: "Asia/Muscat" } } as const;

export interface TwoCompanies {
  a: TestUser;
  b: TestUser;
}

/** Saves a company's settings directly, without the confirmation the tool asks for. */
export const saveSettings = (who: TestUser, { currency, timeZone }: { currency: string; timeZone: string }, database: "shared" | "enterprise" = "shared") =>
  withOwnerDb(
    (db) =>
      db.query(
        `INSERT INTO company_settings (org_id, currency, time_zone, updated_by) VALUES ($1, $2, $3, $4)
         ON CONFLICT (org_id) DO UPDATE SET currency = $2, time_zone = $3, updated_by = $4`,
        [who.orgId, currency, timeZone, who.userId],
      ),
    database,
  );

let setup: Promise<TwoCompanies> | undefined;

export function twoCompanies(): Promise<TwoCompanies> {
  return (setup ??= (async () => {
    const [a, b] = await Promise.all([signUpTestUser("Company A"), signUpTestUser(`${MARKER} B`)]);
    await Promise.all([saveSettings(a, SETTINGS.a), saveSettings(b, SETTINGS.b)]);
    await Promise.all([giveSample(a, "grocery"), giveSample(b, "stationery", MARKER)]);
    return { a, b };
  })());
}
