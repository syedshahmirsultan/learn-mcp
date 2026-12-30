import type { Client } from "pg";
import type { z } from "zod";
import type { TenantEnvelope } from "../tenant/context";
import { EVENTS, type EventDefinition, type EventName } from "./definitions";

/**
 * The SQL for the event outbox (migration 0019). Each function runs inside a
 * forTenant transaction, and filters by company itself as well.
 */

/** One saved event. `seq` is its place in the company's own list: 1, 2, 3... */
export interface OutboxEvent {
  seq: number;
  eventId: string;
  name: EventName;
  timestamp: string;
  data: Record<string, unknown>;
  /** Whose call caused it: the step 7 tenant envelope. Never sent to a client. */
  tenant: TenantEnvelope;
}

/** An event as a client receives it. */
export const occurrence = ({ eventId, name, timestamp, data }: OutboxEvent) => ({ eventId, name, timestamp, data });

export const eventNamed = (name: string) => EVENTS.find((e) => e.name === name);

/** Is this the event a client asked for, and does it pass the client's filter? */
export function matches(event: OutboxEvent, name: string, filterArguments: unknown): boolean {
  const definition = event.name === name ? eventNamed(name) : undefined;
  if (!definition) return false;
  // Parsed again: a payload or filter saved by an older version of the Worker
  // must still fit. The cast is safe because both come from this definition.
  const data = definition.data.safeParse(event.data);
  const filter = definition.filter.safeParse(filterArguments);
  return data.success && filter.success && (definition.matches as (d: unknown, f: unknown) => boolean)(data.data, filter.data);
}

/**
 * Adds an event to the outbox, in the SAME transaction as the change that
 * caused it. Call lockOrders first: it keeps seq in commit order.
 *
 * If the same thing was already recorded, nothing is added.
 */
export async function recordEvent<D extends z.ZodObject, F extends z.ZodObject>(
  db: Client,
  tenant: TenantEnvelope,
  event: EventDefinition<D, F>,
  payload: z.input<D>,
): Promise<void> {
  const data = event.data.parse(payload);
  await db.query(
    `INSERT INTO event_outbox (org_id, seq, name, dedupe_key, data, user_id, request_id)
     SELECT $1, coalesce(max(seq), 0) + 1, $2, $3, $4::jsonb, $5, $6 FROM event_outbox WHERE org_id = $1
     ON CONFLICT (org_id, name, dedupe_key) DO NOTHING`,
    [tenant.orgId, event.name, event.dedupeKey(data), JSON.stringify(data), tenant.userId, tenant.requestId],
  );
}

type Row = { org_id: string; user_id: string; request_id: string; seq: string; event_id: string; name: EventName; data: Record<string, unknown>; occurred_at: Date };
const COLUMNS = "org_id, user_id, request_id, seq, event_id, name, data, occurred_at";
const fromRow = (r: Row): OutboxEvent => ({
  seq: Number(r.seq),
  eventId: r.event_id,
  name: r.name,
  timestamp: r.occurred_at.toISOString(),
  data: r.data,
  tenant: { orgId: r.org_id, userId: r.user_id, requestId: r.request_id },
});

/** The company's events after number `after`, oldest first. */
export async function eventsAfter(db: Client, orgId: string, after: number, limit: number): Promise<OutboxEvent[]> {
  const { rows } = await db.query<Row>(`SELECT ${COLUMNS} FROM event_outbox WHERE org_id = $1 AND seq > $2 ORDER BY seq LIMIT $3`, [orgId, after, limit]);
  return rows.map(fromRow);
}

export async function findEvent(db: Client, orgId: string, eventId: string): Promise<OutboxEvent | undefined> {
  const { rows } = await db.query<Row>(`SELECT ${COLUMNS} FROM event_outbox WHERE org_id = $1 AND event_id = $2`, [orgId, eventId]);
  return rows.map(fromRow)[0];
}

/**
 * For list_recent_events. With `after`: the oldest `limit` events after that
 * number, so nothing is missed when the caller reads on. Without it: the latest
 * `limit` events. Oldest first either way. `last` is where to read on from.
 */
export async function recentEvents(
  db: Client,
  orgId: string,
  { name, after, limit }: { name?: EventName; after: number | null; limit: number },
): Promise<{ events: OutboxEvent[]; last: number; hasMore: boolean }> {
  // The end of the list first: an event saved between the two queries is then
  // left for the next call, not skipped.
  const end = await db.query<{ last: string }>("SELECT coalesce(max(seq), 0) AS last FROM event_outbox WHERE org_id = $1", [orgId]);
  const last = Number(end.rows[0].last);
  // One more than asked for shows whether there are more.
  const { rows } = await db.query<Row>(
    `SELECT ${COLUMNS} FROM event_outbox
      WHERE org_id = $1 AND seq > $2 AND seq <= $3 AND ($4::text IS NULL OR name = $4)
      ORDER BY seq ${after === null ? "DESC" : "ASC"} LIMIT $5`,
    [orgId, after ?? 0, last, name ?? null, limit + 1],
  );
  const events = rows.slice(0, limit).map(fromRow);
  if (after === null) return { events: events.reverse(), last, hasMore: false };
  const hasMore = rows.length > limit;
  return { events, last: hasMore ? events[events.length - 1].seq : last, hasMore };
}

/** Older events than this are not sent again, however old the client's cursor is. */
export const REPLAY_LIMIT_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Where a client's reading starts: the number after which it gets events.
 *
 * - No cursor: from now on.
 * - A cursor: right after it, but not further back than maxAgeMs or the replay
 *   limit. `truncated` tells the client that events were skipped.
 */
export async function startAfter(
  db: Client,
  orgId: string,
  cursor: number | null,
  maxAgeMs: number | undefined,
): Promise<{ after: number; truncated: boolean }> {
  const oldest = new Date(Date.now() - Math.min(maxAgeMs ?? REPLAY_LIMIT_MS, REPLAY_LIMIT_MS));
  const { rows } = await db.query<{ last: string; too_old: string }>(
    `SELECT coalesce(max(seq), 0) AS last, coalesce(max(seq) FILTER (WHERE occurred_at < $2), 0) AS too_old
       FROM event_outbox WHERE org_id = $1`,
    [orgId, oldest],
  );
  const last = Number(rows[0].last);
  if (cursor === null) return { after: last, truncated: false };
  // Past the end: not a position this company ever had. Start from now.
  if (cursor > last) return { after: last, truncated: true };
  const tooOld = Number(rows[0].too_old);
  return cursor < tooOld ? { after: tooOld, truncated: true } : { after: cursor, truncated: false };
}

/**
 * A cursor is a position in the company's list, for the client to hand back
 * unread. It gives no access: every query still filters by the caller's own
 * company, so another company's cursor is only a number.
 */
export const toCursor = (seq: number) => `c${seq}`;
export function fromCursor(cursor: string): number | undefined {
  return /^c[0-9]{1,15}$/.test(cursor) ? Number(cursor.slice(1)) : undefined;
}
