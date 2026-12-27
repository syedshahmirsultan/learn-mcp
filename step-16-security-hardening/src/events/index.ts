import { ProtocolError, ProtocolErrorCode, type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { audited } from "../audit";
import { forTenant } from "../db/tenant";
import { companyEvents, userState } from "../state";
import { MAX_SUBSCRIPTIONS, type SaveResult } from "../state/company-events";
import { tenantEnvelope, type TenantContext } from "../tenant";
import { logFailure } from "../tools/errors";
import { callbackUrlProblem } from "./callback-url";
import { describeEvents } from "./definitions";
import { eventNamed, eventsAfter, fromCursor, matches, occurrence, startAfter, toCursor } from "./outbox";
import { publishAfter, type EventQueue } from "./queue";
import { isWebhookSecret, verifyEndpoint } from "./webhook";

/**
 * The server side of the MCP Events extension: what a client may ask.
 *
 *   events/list         which events are there?
 *   events/poll         what is new since my cursor?
 *   events/subscribe    send them to this webhook, until this time
 *   events/unsubscribe  stop
 *
 * The SDK has no helper for Events yet, so the methods are registered here by
 * hand, from the specification:
 * https://github.com/modelcontextprotocol/ext-events
 *
 * Any member may use them: the events say nothing that list_orders and
 * get_sales_summary don't. The company and the user come from ctx, never from
 * the request.
 */
export const EVENTS_EXTENSION = "io.modelcontextprotocol/events";

/** Error codes the extension defines. */
export const EventErrorCode = { NotFound: -32023, ResourceExhausted: -32025, Unsupported: -32026, CallbackEndpointError: -32027 } as const;

export const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const MIN_TTL_MS = 5 * 60 * 1000;
const NEXT_POLL_MS = 30_000;
const MAX_POLL_EVENTS = 100;

const Name = z.string().min(1).max(200);
const Arguments = z.record(z.string().max(100), z.unknown()).optional();
const Position = { cursor: z.string().max(200).nullish(), maxAgeMs: z.number().int().min(0).nullish() };

const PollParams = z.object({ name: Name, arguments: Arguments, ...Position, maxEvents: z.number().int().min(1).nullish() });
const SubscribeParams = z.object({
  name: Name,
  arguments: Arguments,
  ...Position,
  delivery: z.object({ mode: z.string().max(100), url: z.string().max(2048), secret: z.string().max(200) }),
  ttlMs: z.number().int().min(0).nullish(),
});
const UnsubscribeParams = z.object({ name: Name, arguments: Arguments, delivery: z.object({ url: z.string().max(2048) }) });

export function attachEvents(server: McpServer, ctx: TenantContext, queue: EventQueue): void {
  // `extensions` is where the specification puts it. ChatGPT follows an
  // earlier draft, which looks for `events` at the top level.
  server.server.registerCapabilities({ extensions: { [EVENTS_EXTENSION]: {} }, events: {} } as Parameters<typeof server.server.registerCapabilities>[0]);

  server.server.setRequestHandler("events/list", { params: z.object({}) }, async () => ({ resultType: "complete", events: describeEvents() }));
  server.server.setRequestHandler("events/poll", { params: PollParams }, (params) => answer("events/poll", () => poll(ctx, params)));
  server.server.setRequestHandler("events/subscribe", { params: SubscribeParams }, (params) => answer("events/subscribe", () => audited(ctx, "events/subscribe", true, () => subscribe(ctx, queue, params))));
  server.server.setRequestHandler("events/unsubscribe", { params: UnsubscribeParams }, (params) => answer("events/unsubscribe", () => audited(ctx, "events/unsubscribe", true, () => unsubscribe(ctx, params))));
}

async function poll(ctx: TenantContext, params: z.output<typeof PollParams>) {
  const filter = checkedFilter(params.name, params.arguments);
  const cursor = checkedCursor(params.cursor);
  const max = Math.min(params.maxEvents ?? MAX_POLL_EVENTS, MAX_POLL_EVENTS);

  const { after, truncated, rows } = await forTenant(
    ctx,
    async (db) => {
      const start = await startAfter(db, ctx.orgId, cursor, params.maxAgeMs ?? undefined);
      return { ...start, rows: cursor === null ? [] : await eventsAfter(db, ctx.orgId, start.after, MAX_POLL_EVENTS) };
    },
    { readOnly: true },
  );
  // The cursor moves past events that don't match too, or the client would get stuck behind them.
  const events: ReturnType<typeof occurrence>[] = [];
  let position = after;
  for (const row of rows) {
    if (events.length === max) break;
    if (matches(row, params.name, filter)) events.push(occurrence(row));
    position = row.seq;
  }
  const hasMore = rows.length === MAX_POLL_EVENTS || (rows.at(-1)?.seq ?? after) > position;
  return { resultType: "complete", events, cursor: toCursor(position), truncated, hasMore, nextPollMs: NEXT_POLL_MS };
}

async function subscribe(ctx: TenantContext, queue: EventQueue, params: z.output<typeof SubscribeParams>) {
  const { name, delivery, ttlMs } = params;
  const filter = checkedFilter(name, params.arguments);
  const cursor = checkedCursor(params.cursor);
  if (delivery.mode !== "webhook") {
    throw new ProtocolError(EventErrorCode.Unsupported, "Only webhook delivery can be subscribed to. To poll, call events/poll.", { feature: "deliveryMode", value: delivery.mode });
  }
  const url = checkedUrl(delivery.url);
  if (!isWebhookSecret(delivery.secret)) throw invalid('delivery.secret must be "whsec_" followed by 24 to 64 bytes in base64');

  // Subscribing makes this server send requests to a URL the client chose, so
  // it counts towards the user's limit of write calls.
  const limit = await userState(ctx).takeWriteCall();
  if (!limit.allowed) {
    throw new ProtocolError(EventErrorCode.ResourceExhausted, `Too many calls. Try again in ${limit.retryAfterSeconds} seconds.`, { limit: "calls", retryAfterMs: limit.retryAfterSeconds * 1000 });
  }

  const company = companyEvents(ctx);
  const id = await subscriptionId(ctx, url, name, filter);
  const seen = await company.look(ctx.userId, id, url);
  if (seen.isFull) throw tooMany();
  if (!seen.isVerified) {
    const reason = await verifyEndpoint({ url, secrets: [delivery.secret], subscriptionId: id });
    if (reason) throw new ProtocolError(EventErrorCode.CallbackEndpointError, "The callback URL did not pass verification.", { reason });
    await company.markVerified(ctx.userId, url);
  }

  // A new subscription starts at the cursor, or from now. One that is still
  // live keeps its place, and save() ignores this.
  const start = await forTenant(ctx, (db) => startAfter(db, ctx.orgId, cursor, params.maxAgeMs ?? undefined), { readOnly: true });
  // The client suggests how long; null asks for no end, which we don't grant.
  const ttl = Math.max(MIN_TTL_MS, Math.min(ttlMs ?? DEFAULT_TTL_MS, DEFAULT_TTL_MS));
  const expiresAt = Date.now() + ttl;
  // A publish message afterwards sends whatever came after `start`: events the
  // cursor asks for again, and any saved while we were busy subscribing.
  const saved = await publishAfter(
    tenantEnvelope(ctx),
    queue,
    async (): Promise<SaveResult> => await company.save({ id, userId: ctx.userId, name, arguments: filter, url, secret: delivery.secret, expiresAt }, start.after),
  );
  if (saved.status === "full") throw tooMany();
  return {
    resultType: "complete",
    id,
    refreshBefore: new Date(expiresAt).toISOString(),
    cursor: toCursor(saved.position),
    truncated: saved.isNew && start.truncated,
    ...(saved.isNew ? {} : { deliveryStatus: saved.deliveryStatus }),
  };
}

async function unsubscribe(ctx: TenantContext, params: z.output<typeof UnsubscribeParams>) {
  const id = await subscriptionId(ctx, checkedUrl(params.delivery.url), params.name, checkedFilter(params.name, params.arguments));
  // Not an error when there is none: it may have expired, or this is a repeated call.
  await companyEvents(ctx).remove(ctx.userId, id);
  return { resultType: "complete" };
}

/**
 * Who, where and what for, in one fixed ID. The same request gives the same
 * ID, so subscribing twice refreshes one subscription instead of adding
 * another. The company and user are part of it, and only ever come from ctx.
 */
async function subscriptionId(ctx: TenantContext, url: string, name: string, filter: Record<string, unknown>): Promise<string> {
  const sorted = Object.entries(filter).sort(([a], [b]) => (a < b ? -1 : 1));
  const key = new TextEncoder().encode(JSON.stringify([ctx.orgId, ctx.userId, url, name, sorted]));
  return `sub_${Buffer.from(await crypto.subtle.digest("SHA-256", key)).toString("hex").slice(0, 32)}`;
}

function checkedFilter(name: string, args: Record<string, unknown> | undefined): Record<string, unknown> {
  const event = eventNamed(name);
  if (!event) throw new ProtocolError(EventErrorCode.NotFound, "There is no event with this name. events/list shows them all.", { kind: "event" });
  const filter = event.filter.safeParse(args ?? {});
  if (!filter.success) throw invalid(`arguments: ${filter.error.issues.map((i) => i.message).join("; ")}`);
  return filter.data;
}

function checkedCursor(cursor: string | null | undefined): number | null {
  if (cursor === null || cursor === undefined) return null;
  const seq = fromCursor(cursor);
  if (seq === undefined) throw invalid("cursor is not one this server gave out");
  return seq;
}

function checkedUrl(url: string): string {
  const problem = callbackUrlProblem(url);
  if (problem) throw invalid(problem);
  return new URL(url).href;
}

const invalid = (message: string) => new ProtocolError(ProtocolErrorCode.InvalidParams, message);
const tooMany = () =>
  new ProtocolError(EventErrorCode.ResourceExhausted, `At most ${MAX_SUBSCRIPTIONS} subscriptions per user. Unsubscribe from one first.`, { limit: "subscriptions", max: MAX_SUBSCRIPTIONS });

/** Keeps database errors out of the answer. */
async function answer<T>(method: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof ProtocolError) throw err;
    logFailure(method, err);
    throw new ProtocolError(ProtocolErrorCode.InternalError, `${method} could not be finished just now. It is safe to send it again in a few seconds.`);
  }
}

/**
 * The Mcp-Name header must repeat the event's name, so that a proxy can route
 * without reading the body. The SDK checks it for tools but doesn't know the
 * events methods, so src/index.ts asks this first. Returns the refusal, or
 * null when the request may go on.
 *
 * Clients on an older protocol version send no Mcp-Method header, and have no
 * such rule.
 */
export async function eventHeaderProblem(request: Request): Promise<Response | null> {
  if (!/^events\/(poll|stream|subscribe|unsubscribe)$/.test(request.headers.get("Mcp-Method") ?? "")) return null;
  let body: { id?: unknown; params?: { name?: unknown } } | null;
  try {
    body = await request.clone().json();
  } catch {
    return null; // not JSON: the SDK has its own answer for that
  }
  if (body?.params?.name === request.headers.get("Mcp-Name")) return null;
  return Response.json(
    { jsonrpc: "2.0", id: body?.id ?? null, error: { code: -32020, message: "The Mcp-Name header must be the same as params.name" } },
    { status: 400 },
  );
}
