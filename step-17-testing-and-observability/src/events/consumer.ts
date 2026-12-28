import { z } from "zod";
import { roleInCompany } from "../auth/create-auth";
import { forService } from "../db/tenant";
import { inSpan, shortName } from "../observe/spans";
import { companyEvents } from "../state";
import { asService, EventPublisherInput, TenantEnvelopeInput, type ServiceEnvelope } from "../tenant/service";
import { logFailure } from "../tools/errors";
import { eventsAfter, findEvent, occurrence, toCursor } from "./outbox";
import type { EventMessage } from "./queue";
import { sendTerminated, sendWebhook } from "./webhook";

/**
 * THE EVENTS QUEUE'S CONSUMER. It takes events from the outbox to the
 * subscribers' webhooks in two kinds of message (./queue.ts):
 *
 *   outbox --publish--> one delivery per matching subscription --deliver--> webhook
 *
 * AT LEAST ONCE: a message can arrive twice, and a try can break off anywhere.
 * Each step can therefore run again without harm, and a repeated webhook has
 * the same webhook-id and eventId, so the receiver can drop it.
 *
 * WHO ACTS: publishing has no person behind it, so it runs as the
 * event-publisher service, which can read the outbox and nothing else.
 * Delivering is done for the SUBSCRIBER, whose membership is checked right
 * before each webhook is sent. Reading the event for it uses the same service.
 */

/** Seconds to wait after the 1st, 2nd, 3rd and 4th failed try: five tries in about 8 minutes. */
const RETRY_DELAYS = [30, 60, 120, 240];

const EVENTS_PER_READ = 100;
/** The most messages one sendBatch call takes. */
const MESSAGES_PER_SEND = 100;

/** Checked again on arrival: a message is data, and an older version of the Worker may have sent it. */
const Message = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("publish"), tenant: EventPublisherInput }),
  z.strictObject({ kind: z.literal("deliver"), tenant: TenantEnvelopeInput, subscriptionId: z.string().min(1).max(100), eventId: z.uuid() }),
]) satisfies z.ZodType<EventMessage>;
type Deliver = Extract<EventMessage, { kind: "deliver" }>;

type SendingQueue = Pick<Queue<EventMessage>, "sendBatch">;

/** Reads the company's new events and puts one deliver message on the queue for each subscription they match. */
async function publish(publisher: ServiceEnvelope<"event-publisher">, queue: SendingQueue): Promise<void> {
  const company = companyEvents(publisher);
  for (;;) {
    const after = await company.nextAfter();
    if (after === null) return; // nobody is subscribed; the events stay in the outbox for polling
    const events = await forService(publisher, (db) => eventsAfter(db, publisher.orgId, after, EVENTS_PER_READ), { readOnly: true });

    // If this breaks off before markQueued, the next publish gets the same
    // deliveries from plan() and sends their messages again.
    const waiting = await company.plan(events);
    for (let i = 0; i < waiting.length; i += MESSAGES_PER_SEND) {
      const part = waiting.slice(i, i + MESSAGES_PER_SEND);
      const labels = { "app.request_id": publisher.requestId, "app.org_id": publisher.orgId, "app.kind": "deliver", "app.messages": part.length };
      await inSpan("queue send events", labels, () => queue.sendBatch(part.map((delivery) => ({ body: { kind: "deliver" as const, ...delivery } }))));
      await company.markQueued(part);
    }
    if (events.length < EVENTS_PER_READ && waiting.length < 1000) return;
  }
}

/** Sends one event to one webhook. Returns the seconds to wait before another try, or null when done. */
async function deliver(authDb: D1Database, message: Deliver, attempt: number): Promise<number | null> {
  const { orgId } = message.tenant;
  const company = companyEvents(message.tenant);
  const delay = RETRY_DELAYS[attempt - 1];

  // Opened by the company in the envelope, so a subscription of another
  // company isn't there to be found, whatever ID the message has.
  const claim = await company.claim(message);
  if (claim.status === "gone") return null;
  if (claim.status === "busy") return delay ?? 30;

  const event = await forService(asService("event-publisher", message.tenant), (db) => findEvent(db, orgId, message.eventId), { readOnly: true });
  if (!event) {
    console.error("event delivery dropped: this company has no such event", { ...message.tenant, eventId: message.eventId });
    await company.failed(message, null, true);
    return null;
  }

  // Last, right before sending: is the SUBSCRIBER still in the company? They
  // may have been removed since they subscribed, or since this was queued.
  if ((await roleInCompany(authDb, claim.userId, orgId)) === null) {
    console.warn("event subscriptions ended: the subscriber left the company", { orgId, userId: claim.userId });
    const ended = await company.removeUser(claim.userId);
    await Promise.all(ended.map(({ id, url, secrets }) => sendTerminated({ url, secrets, subscriptionId: id })));
    return null;
  }

  const result = await sendWebhook({ url: claim.url, secrets: claim.secrets, subscriptionId: message.subscriptionId }, claim.webhookId, {
    ...occurrence(event),
    cursor: toCursor(claim.position),
  });
  if (result.ok) {
    await result.response.body?.cancel();
    await company.delivered(message);
    return null;
  }
  // 410 means "I don't want this one" and 413 "it is too big": the same request would get the same answer.
  const giveUp = delay === undefined || result.status === 410 || result.status === 413;
  await company.failed(message, result.status === 410 ? null : result.error, giveUp);
  console.warn("webhook failed", { ...message.tenant, eventId: message.eventId, subscriptionId: message.subscriptionId, error: result.error, attempt, giveUp });
  return giveUp ? null : delay;
}

/** The messages of a batch run side by side, so a slow webhook doesn't hold up the others. */
async function eachMessage(batch: MessageBatch, handle: (message: EventMessage, attempt: number) => Promise<number | null>): Promise<void> {
  await Promise.all(
    batch.messages.map(async (message) => {
      const parsed = Message.safeParse(message.body);
      if (!parsed.success) {
        console.error("event message dropped: not the expected shape", { id: message.id, at: parsed.error.issues.map((i) => i.path.join(".")) });
        return message.ack();
      }
      try {
        const { tenant, kind } = parsed.data;
        const labels = { "app.request_id": tenant.requestId, "app.org_id": tenant.orgId, "app.kind": kind, "app.attempt": message.attempts };
        const wait = await inSpan(`queue process ${shortName(batch.queue)}`, labels, async (span) => {
          const seconds = await handle(parsed.data, message.attempts);
          span.setAttributes({ "app.retry_in_s": seconds ?? undefined });
          return seconds;
        });
        if (wait === null) message.ack();
        else message.retry({ delaySeconds: wait });
      } catch (err) {
        // Neon, D1 or the queue can't be reached, or anything we didn't expect.
        logFailure(`queue ${batch.queue}`, err, parsed.data.tenant);
        message.retry({ delaySeconds: RETRY_DELAYS[message.attempts - 1] ?? 30 });
      }
    }),
  );
}

export const consumeEvents = (batch: MessageBatch, authDb: D1Database, queue: SendingQueue) =>
  eachMessage(batch, async (message, attempt) => {
    if (message.kind === "deliver") return deliver(authDb, message, attempt);
    await publish(message.tenant, queue);
    return null;
  });

/**
 * The dead-letter queue: messages whose every try broke, for example because
 * Neon was down for longer than that.
 *
 * - publish: start again in a minute. The events are safe in the outbox and
 *   must go out once the database is back.
 * - deliver: give up on that one delivery. The client still finds the event
 *   with its cursor.
 */
export const consumeDeadEvents = (batch: MessageBatch) =>
  eachMessage(batch, async (message) => {
    const company = companyEvents(message.tenant);
    if (message.kind === "publish") await company.expectEvents(message.tenant);
    else await company.failed(message, null, true);
    return null;
  });
