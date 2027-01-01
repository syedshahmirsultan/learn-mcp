import { DurableObject } from "cloudflare:workers";

/** What a plan limits, by its name in PLANS (src/billing/plans.ts). */
export const USAGE_KINDS = ["toolCalls", "reportYears", "importedRows"] as const;
export type UsageKind = (typeof USAGE_KINDS)[number];

/** What a company has used in one calendar month, in UTC. `month` is YYYY-MM. */
export type Usage = { month: string } & Record<UsageKind, number>;

export interface Take {
  kind: UsageKind;
  amount: number;
  /** What the company's plan allows per month, read from Neon for this call. */
  limit: number;
  /**
   * For work that may be started again after a broken connection: its own ID.
   * The same ID is only ever counted once.
   */
  id?: string;
}

/** `used` is without what was asked for when that was refused. */
export type TakeResult = { allowed: boolean; used: number; month: string };

/** A used ID is remembered this long: no report or import is still being started by then. */
const REMEMBER_MS = 62 * 24 * 60 * 60 * 1000;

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
      CREATE TABLE IF NOT EXISTS taken ( -- one row per report or import that was counted
        id TEXT PRIMARY KEY,
        month TEXT NOT NULL,
        kind TEXT NOT NULL,
        amount INTEGER NOT NULL,
        taken_at INTEGER NOT NULL
      );
    `);
  }

  /** Counts `amount`, or refuses and counts nothing. */
  async take({ kind, amount, limit, id }: Take): Promise<TakeResult> {
    const { sql } = this.ctx.storage;
    const now = Date.now();
    const month = monthOf(now);
    const used = this.used(month, kind);
    if (id && sql.exec("SELECT 1 FROM taken WHERE id = ?", id).toArray().length > 0) return { allowed: true, used, month };
    if (used + amount > limit) return { allowed: false, used, month };
    this.ctx.storage.transactionSync(() => {
      // A new month starts from zero by itself: it has no row yet.
      sql.exec("DELETE FROM usage WHERE month <> ?", month);
      sql.exec("INSERT INTO usage (month, kind, used) VALUES (?1, ?2, ?3) ON CONFLICT (month, kind) DO UPDATE SET used = used + ?3", month, kind, amount);
      if (id) {
        sql.exec("DELETE FROM taken WHERE taken_at < ?", now - REMEMBER_MS);
        sql.exec("INSERT INTO taken (id, month, kind, amount, taken_at) VALUES (?, ?, ?, ?, ?)", id, month, kind, amount, now);
      }
    });
    return { allowed: true, used: used + amount, month };
  }

  /** Takes back what was counted for work that never ran. A second call changes nothing. */
  async giveBack(id: string): Promise<void> {
    const { sql } = this.ctx.storage;
    this.ctx.storage.transactionSync(() => {
      const row = sql.exec<{ month: string; kind: string; amount: number }>("DELETE FROM taken WHERE id = ? RETURNING month, kind, amount", id).toArray()[0];
      if (row) sql.exec("UPDATE usage SET used = max(0, used - ?) WHERE month = ? AND kind = ?", row.amount, row.month, row.kind);
    });
  }

  async read(): Promise<Usage> {
    const month = monthOf(Date.now());
    const [toolCalls, reportYears, importedRows] = USAGE_KINDS.map((kind) => this.used(month, kind));
    return { month, toolCalls, reportYears, importedRows };
  }

  private used(month: string, kind: UsageKind): number {
    return this.ctx.storage.sql.exec<{ used: number }>("SELECT used FROM usage WHERE month = ? AND kind = ?", month, kind).toArray()[0]?.used ?? 0;
  }
}

const monthOf = (at: number): string => new Date(at).toISOString().slice(0, 7);
