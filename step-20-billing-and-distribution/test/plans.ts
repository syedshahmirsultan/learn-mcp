import { runInDurableObject } from "cloudflare:test";
import { PLANS, type PlanName } from "../src/billing/plans";
import { companyUsage } from "../src/state";
import type { Usage, UsageKind } from "../src/state/company-usage";
import { withOwnerDb } from "./owner-db";

/** Gives a company a plan, as the webhook would after a payment (or a cancellation). */
export async function setPlan(orgId: string, plan: PlanName): Promise<void> {
  await withOwnerDb((db) =>
    db.query(
      `INSERT INTO company_plans (org_id, plan, status, stripe_subscription_id) VALUES ($1, $2, 'active', $3)
       ON CONFLICT (org_id) DO UPDATE SET plan = $2, status = 'active', stripe_subscription_id = $3`,
      [orgId, plan, plan === "free" ? null : `sub_test_${orgId}`],
    ),
  );
}

/** Says that the company used this much this month. */
export const setUsage = (orgId: string, used: Partial<Record<UsageKind, number>>, month = new Date().toISOString().slice(0, 7)) =>
  runInDurableObject(companyUsage({ orgId }), (_instance, ctx) => {
    for (const [kind, n] of Object.entries(used)) {
      ctx.storage.sql.exec("INSERT INTO usage (month, kind, used) VALUES (?1, ?2, ?3) ON CONFLICT (month, kind) DO UPDATE SET used = ?3", month, kind, n);
    }
  });

export const usageOf = (orgId: string): Promise<Usage> => companyUsage({ orgId }).read();
export const limitOf = (plan: PlanName, kind: UsageKind): number => PLANS[plan][kind];
