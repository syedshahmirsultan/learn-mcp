import { env } from "cloudflare:workers";
import { accessTokenFor, signUpTestUser, type TestUser } from "../auth";
import { withOwnerDb } from "../owner-db";
import { giveSample } from "../sample";
import { saveSettings } from "../two-companies";

/**
 * The two companies every test in test/tenancy/ attacks with:
 *
 * - A: SHARED tier.
 * - B: DEDICATED tier (its own database, HYPERDRIVE_ENTERPRISE_1).
 *
 * Each has a manager, a staff member, settings, stock and orders in its own
 * database, a plan and a Checkout session. Their names contain the company's marker.
 *
 * Every secret of B's is collected in `secretsOf(b)`, so a test can search a
 * whole response A received for any of them. If one ever shows up, B leaked.
 */
export const A_MARKER = "Zalpha";
export const B_MARKER = "Zbravo";

export interface Company {
  manager: TestUser;
  staff: TestUser;
  managerEmail: string;
  staffEmail: string;
  marker: string;
  /** In no message or description of the server's own, so seeing it means a leak. */
  timeZone: string;
  checkoutSession: string;
  database: "shared" | "enterprise";
}

export interface Companies {
  a: Company;
  b: Company;
}

let setup: Promise<Companies> | undefined;

export function companies(): Promise<Companies> {
  return (setup ??= (async () => {
    const [aManager, bManager, aPerson, bPerson] = await Promise.all([
      signUpTestUser(`${A_MARKER} manager`),
      signUpTestUser(`${B_MARKER} manager`),
      signUpTestUser(`${A_MARKER} staff`),
      signUpTestUser(`${B_MARKER} staff`),
    ]);
    // B moves to the dedicated tier before it has any data.
    await withOwnerDb((db) =>
      db.query("INSERT INTO tenants (org_id, tier, db_binding, reason) VALUES ($1, 'dedicated', 'HYPERDRIVE_ENTERPRISE_1', 'test: contract')", [bManager.orgId]),
    );
    const [a, b] = await Promise.all([
      build(aManager, aPerson, A_MARKER, { currency: "PKR", timeZone: "Asia/Almaty" }, "shared"),
      build(bManager, bPerson, B_MARKER, { currency: "AED", timeZone: "Asia/Muscat" }, "enterprise"),
    ]);
    return { a, b };
  })());
}

async function build(manager: TestUser, person: TestUser, marker: string, settings: { currency: string; timeZone: string }, database: Company["database"]): Promise<Company> {
  await saveSettings(manager, settings, database);
  // A has the grocery sample and B the stationer's, each text with its marker.
  await giveSample(manager, database === "shared" ? "grocery" : "stationery", marker, database);
  // Plans and Checkout sessions are in the shared database for every company.
  const checkoutSession = `cs_test_${marker}_${crypto.randomUUID()}`;
  await withOwnerDb((db) => db.query("INSERT INTO checkout_sessions (session_id, org_id, user_id, plan) VALUES ($1, $2, $3, 'team')", [checkoutSession, manager.orgId, manager.userId]));

  // A second person, staff of this company (on top of their own personal company).
  await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'staff', ?4)")
    .bind(crypto.randomUUID(), manager.orgId, person.userId, new Date().toISOString())
    .run();
  const staff = { userId: person.userId, orgId: manager.orgId, token: await accessTokenFor(person.userId, manager.orgId) };

  const emailOf = async (id: string) => (await env.AUTH_DB.prepare('SELECT email FROM "user" WHERE id = ?1').bind(id).first<{ email: string }>())!.email;
  return {
    manager,
    staff,
    managerEmail: await emailOf(manager.userId),
    staffEmail: await emailOf(person.userId),
    marker,
    timeZone: settings.timeZone,
    checkoutSession,
    database,
  };
}

/** Everything of a company's that must never appear in anything the other one receives. */
export function secretsOf(c: Company): string[] {
  return [c.manager.orgId, c.manager.userId, c.staff.userId, c.managerEmail, c.staffEmail, c.marker, c.timeZone, c.checkoutSession];
}

/**
 * Fails with the first secret of `victim` found in `response`. A secret the
 * attacker typed into `input` themselves (an error that repeats the email or
 * URI they asked about) is not a leak, so it is skipped; every other secret
 * is still checked.
 */
export function expectNoneOf(victim: Company, response: unknown, label: string, input?: unknown): void {
  const text = JSON.stringify(response);
  const typed = input === undefined ? "" : JSON.stringify(input);
  for (const secret of secretsOf(victim)) {
    if (typed.includes(secret)) continue;
    if (text.includes(secret)) throw new Error(`${label}: response contains the other company's "${secret}"`);
  }
}
