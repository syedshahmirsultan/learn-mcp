import type { Client } from "pg";
import type { PaidPlan, PlanName } from "./plans";

/**
 * The SQL of the billing tables (migration 0005). Every function runs inside a
 * transaction that src/db/tenant.ts opened for one company, and filters by
 * org_id itself as well.
 */

export interface CompanyPlan {
  plan: PlanName;
  /** Stripe's word for the subscription, such as "active" or "past_due". Null: never had one. */
  status: string | null;
  customerId: string | null;
  subscriptionId: string | null;
  periodEnd: Date | null;
  cancelsAt: Date | null;
}

const NO_PLAN: CompanyPlan = { plan: "free", status: null, customerId: null, subscriptionId: null, periodEnd: null, cancelsAt: null };
const COLUMNS = `plan, status, stripe_customer_id AS "customerId", stripe_subscription_id AS "subscriptionId", current_period_end AS "periodEnd", cancels_at AS "cancelsAt"`;

/** The company's plan. No row means Free. */
export async function readPlan(db: Client, orgId: string): Promise<CompanyPlan> {
  const { rows } = await db.query<CompanyPlan>(`SELECT ${COLUMNS} FROM company_plans WHERE org_id = $1`, [orgId]);
  return rows[0] ?? NO_PLAN;
}

// --- Checkout (as the server's ordinary role) ---

export async function saveCheckout(db: Client, orgId: string, session: { id: string; userId: string; plan: PaidPlan }): Promise<void> {
  await db.query("INSERT INTO checkout_sessions (session_id, org_id, user_id, plan) VALUES ($1, $2, $3, $4)", [session.id, orgId, session.userId, session.plan]);
}

/** Checkouts of the last days that Stripe hasn't reported as complete, newest first. */
export async function unfinishedCheckouts(db: Client, orgId: string): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    `SELECT session_id AS id FROM checkout_sessions
      WHERE org_id = $1 AND completed_at IS NULL AND created_at > now() - interval '3 days'
      ORDER BY created_at DESC LIMIT 5`,
    [orgId],
  );
  return rows.map((r) => r.id);
}

// --- The webhook (as the "billing" service) ---

/** Remembers the event. False: it was handled before, so there is nothing to do. */
export async function takeEvent(db: Client, orgId: string, event: { id: string; type: string }): Promise<boolean> {
  const { rowCount } = await db.query("INSERT INTO stripe_events (event_id, org_id, type) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [event.id, orgId, event.type]);
  return rowCount === 1;
}

/** The company's plan, locked until the transaction ends, so its events are handled one at a time. */
export async function lockPlan(db: Client, orgId: string): Promise<CompanyPlan> {
  // There must be a row to lock, also for a company's first payment.
  await db.query("INSERT INTO company_plans (org_id) VALUES ($1) ON CONFLICT DO NOTHING", [orgId]);
  const { rows } = await db.query<CompanyPlan>(`SELECT ${COLUMNS} FROM company_plans WHERE org_id = $1 FOR UPDATE`, [orgId]);
  return rows[0];
}

export async function completeCheckout(db: Client, orgId: string, sessionId: string, subscriptionId: string): Promise<void> {
  await db.query("UPDATE checkout_sessions SET subscription_id = $3, completed_at = now() WHERE org_id = $1 AND session_id = $2 AND completed_at IS NULL", [orgId, sessionId, subscriptionId]);
}

/** The subscriptions this company bought here, newest first. More than one is rare. */
export async function subscriptionsOf(db: Client, orgId: string): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    "SELECT subscription_id AS id FROM checkout_sessions WHERE org_id = $1 AND subscription_id IS NOT NULL ORDER BY completed_at DESC LIMIT 5",
    [orgId],
  );
  return rows.map((r) => r.id);
}

export async function savePlan(db: Client, orgId: string, p: CompanyPlan): Promise<void> {
  await db.query(
    `UPDATE company_plans SET plan = $2, status = $3, stripe_customer_id = $4, stripe_subscription_id = $5,
            current_period_end = $6, cancels_at = $7, updated_at = now()
      WHERE org_id = $1`,
    [orgId, p.plan, p.status, p.customerId, p.subscriptionId, p.periodEnd, p.cancelsAt],
  );
}
