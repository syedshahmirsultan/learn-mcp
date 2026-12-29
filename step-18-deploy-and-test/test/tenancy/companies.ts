import { env } from "cloudflare:workers";
import { accessTokenFor, signUpTestUser, type TestUser } from "../auth";
import { embedProductDescriptions, loadPolicies } from "../../db/load-policies";
import { testEmbedder } from "../../src/embeddings/test-embedder";
import { withOwnerDb } from "../owner-db";
import { callConfirmed, callTool } from "../rpc";
import { seedDemoInto } from "../sales";

/**
 * The two companies every test in test/tenancy/ attacks with:
 *
 * - A: SHARED tier. Demo sales in the shared database, plus a customer,
 *   product and order whose names contain A_MARKER.
 * - B: DEDICATED tier (its own database, HYPERDRIVE_ENTERPRISE_1). Demo
 *   sales plus B_MARKER rows in that database, company settings, and a
 *   second person (a plain member).
 *
 * Both also have policies loaded for search (A: policies/company-a, B:
 * policies/company-b) plus a "house-rules" document and a product
 * description that contain their marker, all embedded with the test embedder.
 *
 * Every secret of B's is collected in `secretsOf(b)`, so a test can search a
 * whole response A received for any of them. If one ever shows up, B leaked.
 */
export const A_MARKER = "Zalpha";
export const B_MARKER = "Zbravo";

export interface Company {
  admin: TestUser;
  member: TestUser;
  adminEmail: string;
  memberEmail: string;
  customerEmail: string;
  product: string;
  orderNo: string;
  /** B's real order ids and dates, as a guesser would want them. */
  orders: { id: number; date: string }[];
}

export interface Companies {
  a: Company;
  b: Company;
}

let setup: Promise<Companies> | undefined;

export function companies(): Promise<Companies> {
  return (setup ??= (async () => {
    const [aAdmin, bAdmin, aPerson, bPerson] = await Promise.all([
      signUpTestUser(`${A_MARKER} admin`),
      signUpTestUser(`${B_MARKER} admin`),
      signUpTestUser(`${A_MARKER} member`),
      signUpTestUser(`${B_MARKER} member`),
    ]);
    // B moves to the dedicated tier before it has any data.
    await withOwnerDb((db) =>
      db.query("INSERT INTO tenants (org_id, tier, db_binding, reason) VALUES ($1, 'dedicated', 'HYPERDRIVE_ENTERPRISE_1', 'test: contract')", [
        bAdmin.orgId,
      ]),
    );
    const [a, b] = await Promise.all([
      build(aAdmin, aPerson, A_MARKER, "shared"),
      build(bAdmin, bPerson, B_MARKER, "enterprise"),
    ]);
    // B has settings, and they're in B's cache entry.
    await callConfirmed("update_company_settings", { currency: "AED", fiscalYearStartMonth: 4, salesThreshold: 424242 }, bAdmin.token);
    await callTool("get_company_settings", {}, bAdmin.token);
    // Both have a company playbook, with their marker in every list, so a
    // test can search for it in anything the other company receives.
    await Promise.all(
      [
        [aAdmin, A_MARKER],
        [bAdmin, B_MARKER],
      ].map(([admin, marker]) => callConfirmed("update_company_playbook", playbookFor(marker as string), (admin as TestUser).token)),
    );
    return { a, b };
  })());
}

async function build(admin: TestUser, person: TestUser, marker: string, database: "shared" | "enterprise"): Promise<Company> {
  await seedDemoInto(admin.orgId, database);
  const slug = marker.toLowerCase();
  const customerEmail = `${slug}.buyer@${slug}.test`;
  const product = `${marker} Widget`;
  const orderNo = `SO-${marker.toUpperCase()}`;
  const orders = await withOwnerDb(async (db) => {
    await db.query("BEGIN");
    await db.query("INSERT INTO customers (org_id, name, email, city) VALUES ($1, $2, $3, 'Quetta')", [admin.orgId, `${marker} Buyer`, customerEmail]);
    await db.query(
      "INSERT INTO products (org_id, category_id, name, list_price) SELECT $1, min(category_id), $2, 999 FROM categories WHERE org_id = $1",
      [admin.orgId, product],
    );
    await db.query(
      `INSERT INTO orders (org_id, order_no, customer_id, order_date)
       SELECT $1, $2, customer_id, '2025-12-31' FROM customers WHERE org_id = $1 AND email = $3`,
      [admin.orgId, orderNo, customerEmail],
    );
    await db.query(
      `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
       SELECT $1, o.order_id, p.product_id, 7, 999 FROM orders o, products p
        WHERE o.org_id = $1 AND o.order_no = $2 AND p.org_id = $1 AND p.name = $3`,
      [admin.orgId, orderNo, product],
    );
    await db.query("COMMIT");
    const { rows } = await db.query<{ id: number; date: string }>(
      "SELECT order_id AS id, to_char(order_date, 'YYYY-MM-DD') AS date FROM orders WHERE org_id = $1 ORDER BY order_id",
      [admin.orgId],
    );
    return rows;
  }, database);

  // Search data, in the company's own database, like `npm run embed`.
  await withOwnerDb(async (db) => {
    const folder = database === "shared" ? "company-a" : "company-b";
    const houseRules = { documentId: "house-rules", text: `# House rules\n\n1. ${marker} house rules: every ${marker} customer gets a widget for testing.\n` };
    await loadPolicies(db, admin.orgId, [...env.TEST_POLICIES[folder], houseRules], testEmbedder());
    await db.query("BEGIN");
    await db.query("SELECT set_config('app.tenant_id', $1, true)", [admin.orgId]);
    await db.query("UPDATE products SET description = $3 WHERE org_id = $1 AND name = $2", [admin.orgId, product, `The ${marker} widget, a widget for testing.`]);
    await db.query("COMMIT");
    await embedProductDescriptions(db, admin.orgId, testEmbedder());
  }, database);

  // A second person, a plain member of this company (on top of their own personal company).
  await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'member', ?4)")
    .bind(crypto.randomUUID(), admin.orgId, person.userId, new Date().toISOString())
    .run();
  const member = { userId: person.userId, orgId: admin.orgId, token: await accessTokenFor(person.userId, admin.orgId) };

  const emailOf = async (id: string) =>
    (await env.AUTH_DB.prepare('SELECT email FROM "user" WHERE id = ?1').bind(id).first<{ email: string }>())!.email;
  return {
    admin,
    member,
    adminEmail: await emailOf(admin.userId),
    memberEmail: await emailOf(person.userId),
    customerEmail,
    product,
    orderNo,
    orders,
  };
}

/** The playbook each test company sets: its marker in every item. */
export function playbookFor(marker: string) {
  return {
    salesTargets: [`${marker} target: monthly revenue of 424,242`],
    productTerms: [`${marker} terms: no discount on the ${marker} Widget`],
    signOffSteps: [`${marker} sign-off: the ${marker} manager approves discounts`],
  };
}

/** Everything of B's that must never appear in anything A receives. */
export function secretsOf(c: Company): string[] {
  return [c.admin.orgId, c.admin.userId, c.member.userId, c.adminEmail, c.memberEmail, c.customerEmail, c.product, c.orderNo, markerOf(c)];
}

function markerOf(c: Company): string {
  return c.product.split(" ")[0];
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
