import { inSpan } from "../observe/spans";
import type { TenantEnvelope } from "../tenant/context";
import { asService, type ServiceEnvelope } from "../tenant/service";
import { companyEvents } from "../state";
import { logFailure } from "../tools/errors";

/**
 * One message on the events queue. It carries IDs, never the event's payload:
 * the consumer reads that from the outbox.
 *
 * - publish: look in this company's outbox for events nobody has sent on yet.
 *   It names no event, so one message too many does no harm, and any message
 *   catches up on everything before it. No person is behind it, so it is sent
 *   by, and runs as, the event-publisher service.
 * - deliver: send one event to one subscription. Each has its own message, so
 *   one slow or broken endpoint never holds up another.
 *
 * A deliver message's `tenant` is the step 7 envelope: the company, and the
 * user and request that caused the event. It is sent FOR somebody else, the
 * subscriber, who is looked up in the company's own CompanyEvents object and
 * must still be a member at that moment.
 */
export type EventMessage =
  | { kind: "publish"; tenant: ServiceEnvelope<"event-publisher"> }
  | { kind: "deliver"; tenant: TenantEnvelope; subscriptionId: string; eventId: string };

/** What a tool needs from the queue: only the sending side. */
export type EventQueue = Pick<Queue<EventMessage>, "send">;

/**
 * Runs a change that may add events to the outbox (`save`, one transaction),
 * then puts a publish message on the queue.
 *
 * Neither step around the change can fail it: the order is what the user
 * asked for. And the events are in the outbox, so nothing is lost:
 * - the message can't be sent, or the Worker stops first: the alarm that
 *   expectEvents set sends one about a minute later;
 * - `save` throws because the connection broke at COMMIT, so nobody knows if
 *   it was saved: the alarm looks, and sends the event only if it was.
 */
export async function publishAfter<T>(tenant: TenantEnvelope, queue: EventQueue, save: () => Promise<T>): Promise<T> {
  const publisher = asService("event-publisher", tenant);
  await companyEvents(tenant).expectEvents(publisher).catch((err: unknown) => logFailure("events: set the alarm", err, tenant));
  const result = await save();
  await inSpan("queue send events", { "app.request_id": tenant.requestId, "app.org_id": tenant.orgId, "app.kind": "publish" }, () => queue.send({ kind: "publish", tenant: publisher })).catch((err: unknown) => logFailure("events: publish message", err, tenant));
  return result;
}
