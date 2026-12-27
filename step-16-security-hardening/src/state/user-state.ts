import { DurableObject } from "cloudflare:workers";

/** The limits create_order has for one order, so a full draft can always be submitted. */
export const MAX_DRAFT_LINES = 20;
export const MAX_LINE_QUANTITY = 10_000;

/** A submit that hasn't reported back after this long was cut off part-way, so another may try. */
export const SUBMIT_TIMEOUT_MS = 60_000;

/** A draft nobody has changed or tried to submit for this long is cleared. Looking at it doesn't count. */
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

/** At most this many write-tool calls per user, in this company, in any window this long. */
export const WRITE_LIMIT = 20;
export const WRITE_WINDOW_MS = 60_000;

/** At most this many calls of any kind per user, in this company, in the same window. */
export const CALL_LIMIT = 120;
/** At most this many searches: each one runs the AI model, whose daily quota all companies share. */
export const SEARCH_LIMIT = 20;
const CALL_LIMITS = { any: CALL_LIMIT, search: SEARCH_LIMIT };
export type CallKind = keyof typeof CALL_LIMITS;

export type WriteCallResult = { allowed: true } | { allowed: false; retryAfterSeconds: number };

export interface DraftItem {
  product: string;
  quantity: number;
}

/** An order being built over several tool calls. No prices: create_order's logic sets them when it is saved. */
export interface Draft {
  customerEmail: string | null;
  /** YYYY-MM-DD, or null for "the day it is submitted". */
  orderDate: string | null;
  items: DraftItem[];
}

/** What one add_to_draft call brings; anything left out stays as it is. */
export interface DraftAddition {
  customerEmail?: string | null;
  orderDate?: string | null;
  items?: DraftItem[];
}

export type AddResult =
  | { status: "added"; draft: Draft }
  | { status: "submitting" }
  | { status: "unfinished" }
  | { status: "other_customer"; current: string }
  | { status: "other_date"; current: string }
  | { status: "too_many_lines" }
  | { status: "quantity_too_big"; product: string; current: number };

export type BeginSubmitResult =
  | { status: "ready"; token: string; draftId: string; draft: Draft & { customerEmail: string } }
  | { status: "empty" }
  | { status: "no_customer" }
  | { status: "no_items" }
  | { status: "submitting" };

/**
 * How a submit ended. "unknown": the connection broke, so the order may or may
 * not be saved in Neon.
 */
export type SubmitOutcome = "saved" | "not_saved" | "unknown";

type DraftRow = {
  draft_id: string;
  updated_at: number;
  customer_email: string | null;
  order_date: string | null;
  submit_token: string | null;
  submit_started_at: number | null;
};

/**
 * ONE USER'S SHORT-LIVED STATE IN ONE COMPANY, with its own private SQLite
 * database. Every call for the same name reaches the same object, wherever it
 * comes from, so its reads and writes are strongly consistent.
 *
 * It holds APPLICATION state, not an MCP session: /mcp stays stateless
 * (createMcpHandler), and a new chat or another client sees the same draft.
 * Orders themselves live in Neon; this is never the record of a sale.
 *
 * It never calls Neon itself. While an object waits on something outside its
 * own storage, other calls can run in between. So the tools do that work, and
 * the methods here only touch storage, with nothing able to slip in.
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
      CREATE TABLE IF NOT EXISTS draft (
        id INTEGER PRIMARY KEY CHECK (id = 1), -- one draft per user
        draft_id TEXT NOT NULL, -- goes on the saved order, so it can't be saved twice
        customer_email TEXT,
        order_date TEXT,
        updated_at INTEGER NOT NULL, -- the last change or submit; the alarm counts from here
        submit_token TEXT, -- set while submit_draft is saving the order
        submit_started_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS draft_items (
        position INTEGER PRIMARY KEY,
        product TEXT NOT NULL COLLATE NOCASE UNIQUE,
        quantity INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS write_calls (
        called_at INTEGER NOT NULL -- one row per allowed write call in the last minute
      );
      CREATE TABLE IF NOT EXISTS calls ( -- the same, for the limits in CALL_LIMITS
        kind TEXT NOT NULL,
        called_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS used_confirmations (
        id TEXT PRIMARY KEY,
        forget_at INTEGER NOT NULL -- by then the confirmation has expired anyway
      );
    `);
  }

  /**
   * Counts one write-tool call, or refuses it when the user already made
   * WRITE_LIMIT in the last minute. Counting and refusing happen in one go,
   * with no await in between, so calls sent at the same moment can't all read
   * "19 so far" and all get through.
   *
   * The window slides: it is always the last 60 seconds, not a clock minute,
   * so nobody gets 40 calls in by straddling two minutes. Refused calls aren't
   * counted, so trying too early doesn't make the wait longer.
   */
  async takeWriteCall(): Promise<WriteCallResult> {
    const { sql } = this.ctx.storage;
    const now = Date.now();
    sql.exec("DELETE FROM write_calls WHERE called_at <= ?", now - WRITE_WINDOW_MS);
    const { calls, oldest } = sql
      .exec<{ calls: number; oldest: number | null }>("SELECT count(*) AS calls, min(called_at) AS oldest FROM write_calls")
      .one();
    if (calls >= WRITE_LIMIT) {
      // A place frees up when the oldest call leaves the window.
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(((oldest ?? now) + WRITE_WINDOW_MS - now) / 1000)) };
    }
    sql.exec("INSERT INTO write_calls (called_at) VALUES (?)", now);
    return { allowed: true };
  }

  /** The same sliding window, for calls of any kind and for searches. `count` is how many calls came in one request. */
  async takeCalls(kind: CallKind, count = 1): Promise<WriteCallResult> {
    const { sql } = this.ctx.storage;
    const now = Date.now();
    sql.exec("DELETE FROM calls WHERE called_at <= ?", now - WRITE_WINDOW_MS);
    const { calls, oldest } = sql
      .exec<{ calls: number; oldest: number | null }>("SELECT count(*) AS calls, min(called_at) AS oldest FROM calls WHERE kind = ?", kind)
      .one();
    if (calls + count > CALL_LIMITS[kind]) {
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(((oldest ?? now) + WRITE_WINDOW_MS - now) / 1000)) };
    }
    for (let i = 0; i < count; i++) sql.exec("INSERT INTO calls (kind, called_at) VALUES (?, ?)", kind, now);
    return { allowed: true };
  }

  /**
   * Uses up one confirmation (src/confirm). True the first time only: a seal
   * proves that a confirmation is ours, but not that it is new. Without this,
   * sending the same confirmed create_order twice would record two orders.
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

  /** The user's draft, or null when there is none. */
  async getDraft(): Promise<Draft | null> {
    return this.read();
  }

  /**
   * Adds to the draft, starting one if there is none. A product already in
   * the draft gets the quantities added together. All or nothing: a refused
   * addition changes nothing.
   */
  async addToDraft(addition: DraftAddition): Promise<AddResult> {
    const row = this.row();
    if (this.isSubmitting(row)) return { status: "submitting" };
    // Its order may already be saved: anything added now could be lost with it.
    if (row?.submit_token) return { status: "unfinished" };
    // One draft is one order: never quietly move it to another customer or day.
    if (addition.customerEmail && row?.customer_email && row.customer_email.toLowerCase() !== addition.customerEmail.toLowerCase()) {
      return { status: "other_customer", current: row.customer_email };
    }
    if (addition.orderDate && row?.order_date && row.order_date !== addition.orderDate) {
      return { status: "other_date", current: row.order_date };
    }
    // Work out the new lines first, and write only if every limit holds.
    const lines = new Map((this.read()?.items ?? []).map((i) => [i.product.toLowerCase(), { ...i }]));
    for (const { product, quantity } of addition.items ?? []) {
      const key = product.toLowerCase();
      const current = lines.get(key)?.quantity ?? 0;
      if (current + quantity > MAX_LINE_QUANTITY) return { status: "quantity_too_big", product, current };
      lines.set(key, { product, quantity: current + quantity });
    }
    if (lines.size > MAX_DRAFT_LINES) return { status: "too_many_lines" };

    const { sql } = this.ctx.storage;
    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      sql.exec(
        `INSERT INTO draft (id, draft_id, customer_email, order_date, updated_at) VALUES (1, ?4, ?1, ?2, ?3)
         ON CONFLICT (id) DO UPDATE SET
           customer_email = coalesce(customer_email, ?1),
           order_date = coalesce(order_date, ?2),
           updated_at = ?3`,
        addition.customerEmail ?? null,
        addition.orderDate ?? null,
        now,
        crypto.randomUUID(), // used only when this starts a new draft
      );
      for (const { product, quantity } of lines.values()) {
        sql.exec(
          "INSERT INTO draft_items (product, quantity) VALUES (?, ?) ON CONFLICT (product) DO UPDATE SET quantity = excluded.quantity",
          product,
          quantity,
        );
      }
    });
    await this.expireAfter(now);
    return { status: "added", draft: this.read()! };
  }

  /**
   * Throws the draft away. Refused while it is being submitted.
   * "cleared_unfinished": an earlier submit never reported back, so its order
   * may be saved in Neon all the same.
   */
  async clearDraft(): Promise<"cleared" | "cleared_unfinished" | "empty" | "submitting"> {
    const row = this.row();
    if (!row) return "empty";
    if (this.isSubmitting(row)) return "submitting";
    await this.deleteDraft();
    return row.submit_token ? "cleared_unfinished" : "cleared";
  }

  /**
   * Step 1 of submitting: hands over the draft and locks it, so a second
   * submit (or an add) can't run while the tool saves the order in Neon.
   * Only the first of two simultaneous calls gets "ready".
   *
   * A draft whose earlier submit was cut off is handed over again with the
   * SAME draftId. That is safe: Neon allows one order per draft ID (migration
   * 0014), so if the first submit did save, the tool gets that order back.
   */
  async beginSubmit(): Promise<BeginSubmitResult> {
    const row = this.row();
    const draft = this.read();
    if (!row || !draft) return { status: "empty" };
    if (this.isSubmitting(row)) return { status: "submitting" };
    if (draft.items.length === 0) return { status: "no_items" };
    if (!draft.customerEmail) return { status: "no_customer" };
    const token = crypto.randomUUID();
    // Submitting counts as touching the draft, so the alarm can never clear it
    // while its order is being saved.
    const now = Date.now();
    this.ctx.storage.sql.exec("UPDATE draft SET submit_token = ?1, submit_started_at = ?2, updated_at = ?2", token, now);
    await this.expireAfter(now);
    return { status: "ready", token, draftId: row.draft_id, draft: { ...draft, customerEmail: draft.customerEmail } };
  }

  /**
   * Step 2, after Neon answered. The token makes sure a late answer can only
   * finish its OWN submit, never clear a newer draft.
   * - saved: the order is committed, so the draft goes.
   * - not_saved: the draft stays, and can be changed again.
   * - unknown: the draft stays and can be submitted again at once, but not
   *   changed, because its order may already be saved as it is.
   */
  async endSubmit(token: string, outcome: SubmitOutcome): Promise<void> {
    if (this.row()?.submit_token !== token) return;
    const { sql } = this.ctx.storage;
    if (outcome === "saved") await this.deleteDraft();
    else if (outcome === "not_saved") sql.exec("UPDATE draft SET submit_token = NULL, submit_started_at = NULL");
    else sql.exec("UPDATE draft SET submit_started_at = 0"); // long ago: no longer running
  }

  /**
   * Cloudflare calls this at the time set by expireAfter, waking the object if
   * it has left memory. No request is needed. It clears a draft left untouched
   * for DRAFT_TTL_MS.
   *
   * It looks at the draft again instead of trusting that it was woken for a
   * good reason: an alarm runs AT LEAST once, so it can come a second time,
   * when the user may have started a new draft. Too early means try later.
   */
  async alarm(): Promise<void> {
    const row = this.row();
    if (!row) return;
    if (Date.now() < row.updated_at + DRAFT_TTL_MS) return this.expireAfter(row.updated_at);
    await this.deleteDraft();
  }

  /**
   * Sets the alarm for DRAFT_TTL_MS after the draft was last touched. An object
   * has one alarm, so this replaces the earlier one: each change starts the 24
   * hours again. The alarm is kept in storage with the draft, so it survives
   * the object leaving memory, which a setTimeout would not.
   */
  private expireAfter(touchedAt: number): Promise<void> {
    return this.ctx.storage.setAlarm(touchedAt + DRAFT_TTL_MS);
  }

  private row(): DraftRow | undefined {
    return this.ctx.storage.sql
      .exec<DraftRow>("SELECT draft_id, updated_at, customer_email, order_date, submit_token, submit_started_at FROM draft")
      .toArray()[0];
  }

  private read(): Draft | null {
    const row = this.row();
    if (!row) return null;
    const items = this.ctx.storage.sql
      .exec<{ product: string; quantity: number }>("SELECT product, quantity FROM draft_items ORDER BY position")
      .toArray();
    return { customerEmail: row.customer_email, orderDate: row.order_date, items };
  }

  private isSubmitting(row: DraftRow | undefined): boolean {
    return !!row?.submit_token && Date.now() - (row.submit_started_at ?? 0) < SUBMIT_TIMEOUT_MS;
  }

  /** Deletes the draft and its alarm, so an empty object is never woken for nothing. */
  private async deleteDraft(): Promise<void> {
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("DELETE FROM draft_items");
      this.ctx.storage.sql.exec("DELETE FROM draft");
    });
    await this.ctx.storage.deleteAlarm();
  }
}
