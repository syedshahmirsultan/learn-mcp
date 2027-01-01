import { DurableObject } from "cloudflare:workers";

/** What a plan limits, by its name in PLANS (src/billing/plans.ts). */
export const USAGE_KINDS = ["toolCalls"] as const;
export type UsageKind = (typeof USAGE_KINDS)[number];

/** What a company has used in one calendar month, in UTC. `month` is YYYY-MM. */
export type Usage = { month: string } & Record<UsageKind, number>;

export interface Take {
  kind: UsageKind;
  amount: number;
  /** What the company's plan allows per month, read from Neon for this call. */
  limit: number;
}

/** `used` is without what was asked for when that was refused. */
export type TakeResult = { allowed: boolean; used: number; month: string };

/**
 * WHAT ONE COMPANY HAS USED THIS MONTH, with its own private SQLite database.
 * Every call of every member reaches the same object, wherever it comes from.
 *
 * Reading the number, comparing it with the limit and adding to it happen in
 * one go, with no await in between. So calls that arrive together are counted
 * one at a time, and twenty at once can't all read "99 so far".
 *
 * It doesn't know the plan. That is in Neon, the record of who has paid, and
 * comes along with each call as `limit`. An upgrade therefore counts from the
 * next call, and keeps what was used so far.
 *
 * Like UserState it trusts its caller, so get it ONLY through
 * companyUsage(ctx) (./index.ts).
 */
export class CompanyUsage extends DurableObject {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS usage (
        month TEXT NOT NULL,
        kind TEXT NOT NULL,
        used INTEGER NOT NULL,
        PRIMARY KEY (month, kind)
      );
    `);
  }

  /** Counts `amount`, or refuses and counts nothing. */
  async take({ kind, amount, limit }: Take): Promise<TakeResult> {
    const { sql } = this.ctx.storage;
    const month = monthOf(Date.now());
    const used = this.used(month, kind);
    if (used + amount > limit) return { allowed: false, used, month };
    // A new month starts from zero by itself: it has no row yet.
    sql.exec("DELETE FROM usage WHERE month <> ?", month);
    sql.exec("INSERT INTO usage (month, kind, used) VALUES (?1, ?2, ?3) ON CONFLICT (month, kind) DO UPDATE SET used = used + ?3", month, kind, amount);
    return { allowed: true, used: used + amount, month };
  }

  async read(): Promise<Usage> {
    const month = monthOf(Date.now());
    return { month, toolCalls: this.used(month, "toolCalls") };
  }

  private used(month: string, kind: UsageKind): number {
    return this.ctx.storage.sql.exec<{ used: number }>("SELECT used FROM usage WHERE month = ? AND kind = ?", month, kind).toArray()[0]?.used ?? 0;
  }
}

const monthOf = (at: number): string => new Date(at).toISOString().slice(0, 7);
