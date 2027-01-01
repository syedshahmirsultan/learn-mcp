/**
 * SERVICE IDENTITIES: who acts when no person does.
 *
 * Stripe's message about a payment has no signed-in user. It must not borrow
 * anybody's name, and it needs far fewer rights than the tools have. So it runs
 * as itself, with a role in Postgres that can do this one job and nothing more:
 *
 *   billing  saves the plan that Stripe says a company has (migration 0005)
 *
 * It can't read the company's settings or any stock. forService
 * (src/db/tenant.ts) is the only way to act as a service, and still for one
 * company at a time.
 */
export const SERVICE_ROLES = { billing: "stockroom_billing" } as const;
export type ServiceName = keyof typeof SERVICE_ROLES;

/** Who a job without a person is for. It never has a userId. */
export interface ServiceEnvelope<S extends ServiceName = ServiceName> {
  readonly orgId: string;
  readonly service: S;
  /** The request that led to the work, to find it in the logs. It gives no rights. */
  readonly requestId: string;
}

export const asService = <S extends ServiceName>(service: S, { orgId, requestId }: { orgId: string; requestId: string }): ServiceEnvelope<S> => ({
  orgId,
  service,
  requestId,
});
