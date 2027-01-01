import { DurableObject } from "cloudflare:workers";

/** At most this many write-tool calls per user, in this company, in any window this long. */
export const WRITE_LIMIT = 20;
export const WRITE_WINDOW_MS = 60_000;

/** At most this many calls of any kind per user, in this company, in the same window. */
export const CALL_LIMIT = 120;

export type LimitResult = { allowed: true } | { allowed: false; retryAfterSeconds: number };

/**
 * ONE USER'S SHORT-LIVED STATE IN ONE COMPANY, with its own private SQLite
 * database: how many calls they just made, and which confirmations they used.
 * Every call for the same name reaches the same object, wherever it comes from,
 * so its reads and writes are strongly consistent.
 *
 * It holds APPLICATION state, not an MCP session: /mcp stays stateless
 * (createMcpHandler). Business records live in Neon, never here.
 *
 * It never calls Neon itself. While an object waits on something outside its
 * own storage, other calls can run in between. The methods here only touch
 * storage, with nothing able to slip in.
 *
 * The object trusts its caller: it can't tell who is asking, only which
 * object was opened. So get it ONLY through userState(ctx) (./index.ts),
 * which names it from the verified company and user.
 */
export class UserState extends DurableObject {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Runs each time the object wakes, so the tables always exist before the
    // first call.
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS calls ( -- one row per allowed call in the last minute
        kind TEXT NOT NULL, -- 'any' or 'write'
        called_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS used_confirmations (
        id TEXT PRIMARY KEY,
        forget_at INTEGER NOT NULL -- by then the confirmation has expired anyway
      );
    `);
  }

  /** Counts one write-tool call, or refuses it when the user already made WRITE_LIMIT in the last minute. */
  async takeWriteCall(): Promise<LimitResult> {
    return this.take("write", 1, WRITE_LIMIT);
  }

  /** The same for calls of any kind. `count` is how many calls came in one request. */
  async takeCalls(count = 1): Promise<LimitResult> {
    return this.take("any", count, CALL_LIMIT);
  }

  /**
   * Counting and refusing happen in one go, with no await in between, so calls
   * sent at the same moment can't all read "19 so far" and all get through.
   *
   * The window slides: it is always the last 60 seconds, not a clock minute,
   * so nobody gets 40 calls in by straddling two minutes. Refused calls aren't
   * counted, so trying too early doesn't make the wait longer.
   */
  private take(kind: "any" | "write", count: number, limit: number): LimitResult {
    const { sql } = this.ctx.storage;
    const now = Date.now();
    sql.exec("DELETE FROM calls WHERE called_at <= ?", now - WRITE_WINDOW_MS);
    const { calls, oldest } = sql
      .exec<{ calls: number; oldest: number | null }>("SELECT count(*) AS calls, min(called_at) AS oldest FROM calls WHERE kind = ?", kind)
      .one();
    if (calls + count > limit) {
      // A place frees up when the oldest call leaves the window.
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(((oldest ?? now) + WRITE_WINDOW_MS - now) / 1000)) };
    }
    for (let i = 0; i < count; i++) sql.exec("INSERT INTO calls (kind, called_at) VALUES (?, ?)", kind, now);
    return { allowed: true };
  }

  /**
   * Uses up one confirmation (src/confirm). True the first time only: a seal
   * proves that a confirmation is ours, but not that it is new. Without this,
   * sending the same confirmed call twice would do it twice.
   */
  async useConfirmation(id: string, keepSeconds: number): Promise<boolean> {
    const { sql } = this.ctx.storage;
    const now = Date.now();
    sql.exec("DELETE FROM used_confirmations WHERE forget_at <= ?", now);
    return (
      sql
        .exec("INSERT INTO used_confirmations (id, forget_at) VALUES (?, ?) ON CONFLICT (id) DO NOTHING RETURNING id", id, now + (keepSeconds + 1) * 1000)
        .toArray().length === 1
    );
  }
}
