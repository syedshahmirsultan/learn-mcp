import { z } from "zod";
import type { TenantEnvelope } from "./context";

/**
 * SERVICE IDENTITIES: who acts when no person does.
 *
 * Most background work is done FOR somebody (an import, a report), and checks
 * that person's membership and role right before each change. A few jobs have
 * no person behind them: they only tidy up or pass a message on, and must
 * happen even if the person who once started the work has left. They must not
 * borrow that person's name either. Each runs as itself, with a role in
 * Postgres that can do that one job and nothing more (migration 0020):
 *
 *   event-publisher  reads the event outbox, to pass events on
 *   import-closer    records rows that could not be imported as failed
 *   report-closer    ends a report that expired or broke
 *   billing          saves the plan that Stripe says a company has (migration 0022)
 *
 * None of them can read or save an order. forService (src/db/tenant.ts) is the
 * only way to act as one, and still for one company at a time.
 */
export const SERVICE_ROLES = {
  "event-publisher": "stockroom_event_publisher",
  "import-closer": "stockroom_import_closer",
  "report-closer": "stockroom_report_closer",
  billing: "stockroom_billing",
} as const;
export type ServiceName = keyof typeof SERVICE_ROLES;

/** Like the tenant envelope, but with a service in the user's place. It never has a userId. */
export interface ServiceEnvelope<S extends ServiceName = ServiceName> {
  readonly orgId: string;
  readonly service: S;
  /** The request that led to the work, to find it in the logs. It gives no rights. */
  readonly requestId: string;
}

export const asService = <S extends ServiceName>(service: S, { orgId, requestId }: Pick<TenantEnvelope, "orgId" | "requestId">): ServiceEnvelope<S> => ({
  orgId,
  service,
  requestId,
});

// --- Checks for envelopes that come back from a queue or a Workflow. ---
// They are data by then: an older version of the Worker may have sent them.

const Id = z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/);

export const TenantEnvelopeInput = z.strictObject({ orgId: Id, userId: Id, requestId: Id });
export const EventPublisherInput = z.strictObject({ orgId: Id, service: z.literal("event-publisher"), requestId: Id });
