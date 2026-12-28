import { DurableObject } from "cloudflare:workers";
import { matches, type OutboxEvent } from "../events/outbox";
import type { EventMessage } from "../events/queue";
import { inSpan } from "../observe/spans";
import { describeError } from "../redact";
import type { TenantEnvelope } from "../tenant/context";
import type { ServiceEnvelope } from "../tenant/service";

/** At most this many webhook subscriptions per user in one company. */
export const MAX_SUBSCRIPTIONS = 20;

/** How long after a possible new event the object checks that it was sent on. */
export const SWEEP_AFTER_MS = 60_000;

/** After a client replaces its signing secret, the old one also signs for this long. */
export const OLD_SECRET_MS = 10 * 60_000;

/** An endpoint that answered the challenge isn't challenged again for this long. */
export const VERIFIED_FOR_MS = 7 * 24 * 60 * 60 * 1000;

/** A delivery someone is busy sending: a second copy of its message waits this long. */
export const CLAIM_MS = 20_000;

export interface NewSubscription {
  id: string;
  userId: string;
  name: string;
  arguments: Record<string, unknown>;
  url: string;
  secret: string;
  expiresAt: number;
}

/** Why the last delivery failed. Only these words are ever shown to the client, never what the endpoint said. */
export type DeliveryError = "connection_refused" | "timeout" | "tls_error" | "http_4xx" | "http_5xx" | "challenge_failed";

export interface DeliveryStatus {
  active: true;
  lastDeliveryAt: string | null;
  lastError: DeliveryError | null;
  failedSince?: string;
}

export type SaveResult = { status: "full" } | { status: "saved"; isNew: boolean; position: number; deliveryStatus: DeliveryStatus };

export interface PendingDelivery {
  subscriptionId: string;
  eventId: string;
}

/** With the event's own tenant envelope, for its queue message. */
export interface PlannedDelivery extends PendingDelivery {
  tenant: TenantEnvelope;
}

export interface Destination {
  userId: string;
  url: string;
  /** The current secret, and the one it replaced for a few minutes after a change. */
  secrets: string[];
}

export type ClaimResult =
  | { status: "gone" } // already delivered or given up on, or the subscription ended
  | { status: "busy" }
  | ({ status: "ready"; webhookId: string; position: number } & Destination);

type SubscriptionRow = {
  id: string;
  user_id: string;
  name: string;
  arguments: string;
  url: string;
  secret: string;
  old_secret: string | null;
  old_secret_until: number;
  expires_at: number;
  scanned_seq: number;
  last_delivery_at: number | null;
  last_error: DeliveryError | null;
  failed_since: number | null;
};

const iso = (ms: number) => new Date(ms).toISOString();

/**
 * ONE COMPANY'S WEBHOOK SUBSCRIPTIONS, and how far each has got.
 *
 * One object per company, so an event has ONE place to ask "who wants this?".
 * It holds every member's subscriptions, so each row carries its user, and
 * each method that acts for a user takes that user and filters by it.
 *
 * The events themselves stay in Neon (event_outbox). This object only keeps,
 * for each subscription, the number of the last event it looked at
 * (scanned_seq), and one `deliveries` row for each event still to be sent.
 *
 * Like UserState, it touches only its own storage and never calls Neon, D1 or
 * a webhook, so nothing slow ever makes it wait. Its alarm does send one queue
 * message.
 *
 * Get it ONLY through companyEvents(ctx) (./index.ts), which names it from
 * the verified company, or from the company in a queue message's envelope.
 */
export class CompanyEvents extends DurableObject {
  private readonly queue: Queue<EventMessage>;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.queue = env.EVENT_DELIVERIES as unknown as Queue<EventMessage>;
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS subscriptions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        name TEXT NOT NULL,
        arguments TEXT NOT NULL,
        url TEXT NOT NULL,
        secret TEXT NOT NULL,
        old_secret TEXT,
        old_secret_until INTEGER NOT NULL DEFAULT 0,
        expires_at INTEGER NOT NULL,
        scanned_seq INTEGER NOT NULL, -- every event up to here was matched against the filter
        last_delivery_at INTEGER,
        last_error TEXT,
        failed_since INTEGER
      );
      CREATE TABLE IF NOT EXISTS deliveries ( -- only the ones not finished yet
        subscription_id TEXT NOT NULL,
        event_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        webhook_id TEXT NOT NULL, -- the same on every try, so the receiver can spot a repeat
        tenant TEXT NOT NULL, -- the event's tenant envelope
        queued INTEGER NOT NULL DEFAULT 0, -- 1 once its message is on the queue
        claimed_until INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (subscription_id, event_id)
      );
      CREATE TABLE IF NOT EXISTS verified_urls (
        user_id TEXT NOT NULL,
        url TEXT NOT NULL,
        until INTEGER NOT NULL,
        PRIMARY KEY (user_id, url)
      );
      CREATE TABLE IF NOT EXISTS sweep (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        due_at INTEGER NOT NULL, -- when the alarm sends the message
        armed_at INTEGER NOT NULL, -- the last time an event may have been added
        tenant TEXT NOT NULL
      );
    `);
  }

  // --- Subscribing -------------------------------------------------------

  /** What subscribing needs to know first: must the URL be challenged, and is this a new subscription? */
  async look(userId: string, id: string, url: string): Promise<{ isNew: boolean; isVerified: boolean; isFull: boolean }> {
    this.removeExpired();
    const isNew = this.find(id) === undefined;
    const { sql } = this.ctx.storage;
    const isVerified = sql.exec("SELECT 1 FROM verified_urls WHERE user_id = ? AND url = ?", userId, url).toArray().length > 0;
    return { isNew, isVerified, isFull: isNew && this.countOf(userId) >= MAX_SUBSCRIPTIONS };
  }

  /** The endpoint answered this user's challenge. */
  async markVerified(userId: string, url: string): Promise<void> {
    this.ctx.storage.sql.exec("INSERT OR REPLACE INTO verified_urls (user_id, url, until) VALUES (?, ?, ?)", userId, url, Date.now() + VERIFIED_FOR_MS);
    await this.setAlarm();
  }

  /**
   * Adds the subscription, or refreshes it: a new expiry, and a new secret if
   * it changed. `startAfter` only counts for a new one; a live subscription
   * keeps its place.
   */
  async save(sub: NewSubscription, startAfter: number): Promise<SaveResult> {
    this.removeExpired();
    const { sql } = this.ctx.storage;
    const current = this.find(sub.id);
    if (!current) {
      if (this.countOf(sub.userId) >= MAX_SUBSCRIPTIONS) return { status: "full" };
      sql.exec(
        "INSERT INTO subscriptions (id, user_id, name, arguments, url, secret, expires_at, scanned_seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        sub.id, sub.userId, sub.name, JSON.stringify(sub.arguments), sub.url, sub.secret, sub.expiresAt, startAfter,
      );
    } else {
      sql.exec("UPDATE subscriptions SET expires_at = ? WHERE id = ?", sub.expiresAt, sub.id);
      if (current.secret !== sub.secret) {
        sql.exec(
          "UPDATE subscriptions SET secret = ?, old_secret = ?, old_secret_until = ? WHERE id = ?",
          sub.secret, current.secret, Date.now() + OLD_SECRET_MS, sub.id,
        );
      }
    }
    await this.setAlarm();
    const row = this.find(sub.id)!;
    return {
      status: "saved",
      isNew: !current,
      position: this.positionOf(row),
      deliveryStatus: {
        active: true,
        lastDeliveryAt: row.last_delivery_at === null ? null : iso(row.last_delivery_at),
        lastError: row.last_error,
        ...(row.failed_since === null ? {} : { failedSince: iso(row.failed_since) }),
      },
    };
  }

  /** Ends one of this user's subscriptions. False when they have no such one. */
  async remove(userId: string, id: string): Promise<boolean> {
    const row = this.find(id);
    if (!row || row.user_id !== userId) return false;
    this.forget(id);
    return true;
  }

  /** Ends everything of a user who left the company, and says where to report it. */
  async removeUser(userId: string): Promise<({ id: string } & Destination)[]> {
    const { sql } = this.ctx.storage;
    const rows = sql.exec<SubscriptionRow>("SELECT * FROM subscriptions WHERE user_id = ?", userId).toArray();
    for (const row of rows) this.forget(row.id);
    sql.exec("DELETE FROM verified_urls WHERE user_id = ?", userId);
    return rows.map((row) => ({ id: row.id, ...destinationOf(row) }));
  }

  // --- Publishing --------------------------------------------------------

  /** After which event to read the outbox next, or null when nobody is subscribed. */
  async nextAfter(): Promise<number | null> {
    this.removeExpired();
    return this.ctx.storage.sql.exec<{ after: number | null }>("SELECT min(scanned_seq) AS after FROM subscriptions").one().after;
  }

  /**
   * Matches these events (in order, none left out) against every subscription
   * that hasn't seen them, and notes one delivery per match. Returns every
   * delivery that has no queue message yet, including any left over from a try
   * that broke off before its messages were sent.
   *
   * Running it twice with the same events adds nothing the second time.
   */
  async plan(events: OutboxEvent[]): Promise<PlannedDelivery[]> {
    const { sql } = this.ctx.storage;
    this.ctx.storage.transactionSync(() => {
      for (const sub of sql.exec<SubscriptionRow>("SELECT * FROM subscriptions").toArray()) {
        const unseen = events.filter((e) => e.seq > sub.scanned_seq);
        if (unseen.length === 0) continue;
        for (const event of unseen) {
          if (!matches(event, sub.name, JSON.parse(sub.arguments))) continue;
          sql.exec(
            "INSERT OR IGNORE INTO deliveries (subscription_id, event_id, seq, webhook_id, tenant) VALUES (?, ?, ?, ?, ?)",
            sub.id, event.eventId, event.seq, `msg_${crypto.randomUUID().replaceAll("-", "")}`, JSON.stringify(event.tenant),
          );
        }
        sql.exec("UPDATE subscriptions SET scanned_seq = ? WHERE id = ?", unseen[unseen.length - 1].seq, sub.id);
      }
    });
    return sql
      .exec<{ subscription_id: string; event_id: string; tenant: string }>("SELECT subscription_id, event_id, tenant FROM deliveries WHERE queued = 0 ORDER BY seq LIMIT 1000")
      .toArray()
      .map((r) => ({ subscriptionId: r.subscription_id, eventId: r.event_id, tenant: JSON.parse(r.tenant) as TenantEnvelope }));
  }

  /** Their messages are on the queue. */
  async markQueued(deliveries: PendingDelivery[]): Promise<void> {
    for (const d of deliveries) {
      this.ctx.storage.sql.exec("UPDATE deliveries SET queued = 1 WHERE subscription_id = ? AND event_id = ?", d.subscriptionId, d.eventId);
    }
  }

  // --- Delivering --------------------------------------------------------

  /** Takes one delivery to send now, so that two copies of its message don't both send it. */
  async claim({ subscriptionId, eventId }: PendingDelivery): Promise<ClaimResult> {
    this.removeExpired();
    const { sql } = this.ctx.storage;
    const sub = this.find(subscriptionId);
    const delivery = sql
      .exec<{ webhook_id: string; claimed_until: number }>(
        "SELECT webhook_id, claimed_until FROM deliveries WHERE subscription_id = ? AND event_id = ?",
        subscriptionId, eventId,
      )
      .toArray()[0];
    if (!sub || !delivery) return { status: "gone" };
    const now = Date.now();
    if (delivery.claimed_until > now) return { status: "busy" };
    sql.exec("UPDATE deliveries SET claimed_until = ? WHERE subscription_id = ? AND event_id = ?", now + CLAIM_MS, subscriptionId, eventId);
    return { status: "ready", webhookId: delivery.webhook_id, position: this.positionOf(sub), ...destinationOf(sub) };
  }

  /** The endpoint took it: this delivery is done. */
  async delivered({ subscriptionId, eventId }: PendingDelivery): Promise<void> {
    const { sql } = this.ctx.storage;
    sql.exec("DELETE FROM deliveries WHERE subscription_id = ? AND event_id = ?", subscriptionId, eventId);
    sql.exec("UPDATE subscriptions SET last_delivery_at = ?, last_error = NULL, failed_since = NULL WHERE id = ?", Date.now(), subscriptionId);
  }

  /** It failed. `giveUp`: there will be no other try. The event stays in the outbox, where a cursor can still reach it. */
  async failed({ subscriptionId, eventId }: PendingDelivery, error: DeliveryError | null, giveUp: boolean): Promise<void> {
    const { sql } = this.ctx.storage;
    if (giveUp) sql.exec("DELETE FROM deliveries WHERE subscription_id = ? AND event_id = ?", subscriptionId, eventId);
    else sql.exec("UPDATE deliveries SET claimed_until = 0 WHERE subscription_id = ? AND event_id = ?", subscriptionId, eventId);
    if (error) {
      sql.exec("UPDATE subscriptions SET last_error = ?, failed_since = coalesce(failed_since, ?) WHERE id = ?", error, Date.now(), subscriptionId);
    }
  }

  // --- The safety net ----------------------------------------------------

  /**
   * Called BEFORE a transaction that may add events. If the Worker stops right
   * after the commit, or the queue refuses the message, the alarm sends that
   * message about a minute later, as the event-publisher service: an alarm has
   * no person behind it.
   */
  async expectEvents(tenant: ServiceEnvelope<"event-publisher">): Promise<void> {
    const now = Date.now();
    // A sweep that is already due soon keeps its time: moving it on each call
    // would put it off for ever in a busy company. armed_at makes the alarm run
    // once more for the later call.
    this.ctx.storage.sql.exec(
      `INSERT INTO sweep (id, due_at, armed_at, tenant) VALUES (1, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET armed_at = excluded.armed_at, tenant = excluded.tenant`,
      now + SWEEP_AFTER_MS, now, JSON.stringify(tenant),
    );
    await this.setAlarm();
  }

  override async alarm(): Promise<void> {
    this.removeExpired();
    const { sql } = this.ctx.storage;
    const sweep = sql.exec<{ due_at: number; armed_at: number; tenant: string }>("SELECT due_at, armed_at, tenant FROM sweep").toArray()[0];
    if (sweep && sweep.due_at <= Date.now()) {
      let sent = true;
      try {
        const tenant = JSON.parse(sweep.tenant) as ServiceEnvelope<"event-publisher">;
        await inSpan("queue send events", { "app.request_id": tenant.requestId, "app.org_id": tenant.orgId, "app.kind": "publish" }, () => this.queue.send({ kind: "publish", tenant }));
      } catch (err) {
        sent = false;
        console.error("event sweep: the queue refused the message, trying again in a minute", { error: describeError(err) });
      }
      // Read again: another call may have come in while the message was sent.
      const { armed_at } = sql.exec<{ armed_at: number }>("SELECT armed_at FROM sweep").one();
      if (!sent) sql.exec("UPDATE sweep SET due_at = ?", Date.now() + SWEEP_AFTER_MS);
      else if (armed_at + SWEEP_AFTER_MS > Date.now()) sql.exec("UPDATE sweep SET due_at = ?", armed_at + SWEEP_AFTER_MS);
      else sql.exec("DELETE FROM sweep");
    }
    await this.setAlarm();
  }

  /** An object has one alarm: set it for whatever comes first. */
  private async setAlarm(): Promise<void> {
    const { at } = this.ctx.storage.sql
      .exec<{ at: number | null }>(
        "SELECT min(at) AS at FROM (SELECT min(due_at) AS at FROM sweep UNION ALL SELECT min(expires_at) FROM subscriptions UNION ALL SELECT min(until) FROM verified_urls)",
      )
      .one();
    if (at === null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(at);
  }

  // --- Helpers -----------------------------------------------------------

  private find(id: string): SubscriptionRow | undefined {
    return this.ctx.storage.sql.exec<SubscriptionRow>("SELECT * FROM subscriptions WHERE id = ?", id).toArray()[0];
  }

  private countOf(userId: string): number {
    return this.ctx.storage.sql.exec<{ n: number }>("SELECT count(*) AS n FROM subscriptions WHERE user_id = ?", userId).one().n;
  }

  /** The place it is safe to restart from: every event up to here was delivered, given up on, or didn't match. */
  private positionOf(sub: SubscriptionRow): number {
    const { first } = this.ctx.storage.sql
      .exec<{ first: number | null }>("SELECT min(seq) AS first FROM deliveries WHERE subscription_id = ?", sub.id)
      .one();
    return first === null ? sub.scanned_seq : first - 1;
  }

  private forget(id: string): void {
    this.ctx.storage.sql.exec("DELETE FROM deliveries WHERE subscription_id = ?", id);
    this.ctx.storage.sql.exec("DELETE FROM subscriptions WHERE id = ?", id);
  }

  /** An expired subscription is gone at once; the alarm only makes sure its secret doesn't stay behind. */
  private removeExpired(): void {
    const { sql } = this.ctx.storage;
    const now = Date.now();
    for (const { id } of sql.exec<{ id: string }>("SELECT id FROM subscriptions WHERE expires_at <= ?", now).toArray()) this.forget(id);
    sql.exec("DELETE FROM verified_urls WHERE until <= ?", now);
  }
}

function destinationOf(row: SubscriptionRow): Destination {
  const secrets = [row.secret];
  if (row.old_secret !== null && row.old_secret_until > Date.now()) secrets.push(row.old_secret);
  return { userId: row.user_id, url: row.url, secrets };
}
