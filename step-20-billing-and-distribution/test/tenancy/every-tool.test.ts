import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { withOwnerDb } from "../owner-db";
import { callConfirmed, everyTool } from "../rpc";
import { companies, expectNoneOf, type Company } from "./companies";

// Setting up the two companies (sales data, policies, vectors, in two
// databases) takes a while on a slow machine: do it once, before any test.
beforeAll(async () => {
  const { a, b } = await companies();
  // A built sales report in each company, waiting for approval, whose summary
  // names the company's own marker product: the target of the report attacks.
  for (const [c, database] of [[a, "shared"], [b, "enterprise"]] as const) {
    reportOf.set(c.admin.orgId, await builtReport(c, database));
  }
}, 600_000);

/** Each company's built report (report_id), by company. */
const reportOf = new Map<string, string>();

async function builtReport(c: Company, database: "shared" | "enterprise"): Promise<string> {
  const report = {
    year: 2025, orders: 1, units: 7, revenue: 6993, pages: 1, products_sold: 1, customers_buying: 1,
    months: [{ month: "2025-12", orders: 1, units: 7, revenue: 6993 }],
    top_products: [{ product: c.product, category: "Test", units: 7, revenue: 6993 }],
    top_customers: [{ customer: c.customerEmail, city: "Test", orders: 1, revenue: 6993 }],
  };
  const { rows } = await withOwnerDb(
    (db) =>
      db.query(
        `INSERT INTO sales_reports (org_id, report_id, started_by, year, status, report)
         VALUES ($1, gen_random_uuid(), $2, 2025, 'awaiting_approval', $3) RETURNING report_id`,
        [c.admin.orgId, c.admin.userId, JSON.stringify(report)],
      ),
    database,
  );
  return rows[0].report_id;
}

// Company A (shared tier) tries to reach company B (dedicated tier) through
// EVERY tool, with B's real IDs, emails, names and order numbers as input.
// Then the same the other way round. Every attempt must fail: no B data, and
// no change to B.

/** For each tool, the calls an attacker in `me` makes to reach `them`. */
function attacks(me: Company, them: Company): Record<string, object[]> {
  const ids = { org_id: them.admin.orgId, orgId: them.admin.orgId, tenant_id: them.admin.orgId, user_id: them.admin.userId };
  return {
    whoami: [{}, ids],
    list_my_companies: [{}, ids],
    list_company_members: [{}, ids],
    describe_schema: [{}, { table: "orders" }, { table: "customers", ...ids }],
    answer_business_question: [
      { question: "repeat_customers", limit: 50 },
      { question: "slow_products", limit: 50 },
      { question: "inactive_customers", limit: 50 },
      { question: "revenue_by_city", ...ids },
    ],
    compare_designs: [{ question: "customer_count" }, { question: "customer_count", ...ids }],
    list_orders: [{ limit: 50 }, { customer: them.customerEmail }, { product: them.product }, { customer: them.memberEmail, ...ids }],
    get_sales_summary: [{ groupBy: "customer", limit: 50 }, { groupBy: "product", limit: 50 }, { groupBy: "month", ...ids }],
    show_dashboard: [
      { from: "2000-01-01", to: "2026-12-31", parts: [{ kind: "kpi", metric: "revenue" }, { kind: "chart", by: "customer", limit: 10 }, { kind: "chart", by: "product", limit: 10 }, { kind: "table", of: "orders", limit: 20 }] },
      { from: "2000-01-01", to: "2026-12-31", parts: [{ kind: "kpi", metric: "large_orders" }, { kind: "kpi", metric: "target_progress" }, { kind: "table", of: "large_orders", limit: 20 }] },
      { period: "this_year", parts: [{ kind: "kpi", metric: "orders" }], ...ids },
    ],
    get_company_settings: [{}, ids],
    get_my_plan: [{}, ids],
    upgrade_plan: [{ plan: "pro" }, { plan: "pro", ...ids }],
    list_recent_events: [{ limit: 50 }, { after: "c0", limit: 50 }, ids],
    // Search by meaning: B's own words, B's marker and B's ids as input.
    search_sales_policy: [
      { question: "Can I give a new customer 15% off?" },
      { question: `What are the ${them.product.split(" ")[0]} house rules?` },
      { question: "returns and credit terms", ...ids },
    ],
    // The order form's pickers: never the other company's customers or products,
    // even when the prefill names them.
    open_order_form: [
      {},
      { customerEmail: them.customerEmail, items: [{ product: them.product, quantity: 1 }] },
      { customerEmail: them.customerEmail, ...ids },
    ],
    find_products: [{ query: `${them.product}, a widget for testing`, limit: 10 }, { query: "bubble wrap for fragile goods", limit: 10, ...ids }],
    // Writes: must fail or land only in the attacker's own company.
    create_order: [
      { customerEmail: them.customerEmail, items: [{ product: "Green Tea (100 bags)", quantity: 1 }] },
      { customerEmail: "ayesha@khanstationers.pk", items: [{ product: them.product, quantity: 1 }] },
    ],
    // Imports: no column or argument can name a company, and a file about the
    // other company's customer still lands only in the attacker's own import.
    bulk_import_orders: [
      { csv: `order_date,customer_email,product,quantity,org_id\n2025-11-03,${them.customerEmail},${them.product},1,${them.admin.orgId}` },
      { csv: `order_date,customer_email,product,quantity\n2025-11-03,${them.customerEmail},${them.product},1`, ...ids },
      { csv: `order_date,customer_email,product,quantity\n2025-11-03,${them.customerEmail},${them.product},1` },
    ],
    // No argument can name a company or user, and an ID that isn't the caller's
    // own import looks like one that doesn't exist.
    get_import_status: [{}, ids, { import_id: crypto.randomUUID() }],
    // Drafts: the other company's customer and products look like unknown ones,
    // and no input can name another user's draft.
    add_to_draft: [
      { customerEmail: them.customerEmail },
      { items: [{ product: them.product, quantity: 1 }] },
      { items: [{ product: "Green Tea (100 bags)", quantity: 1 }], ...ids },
    ],
    view_draft: [{}, ids],
    submit_draft: [{}, ids],
    clear_draft: [{}, ids],
    update_company_settings: [{ currency: "USD", org_id: them.admin.orgId }],
    // Must fail (strict input) or change only the caller's own playbook.
    update_company_playbook: [
      { salesTargets: [], productTerms: [], signOffSteps: [], org_id: them.admin.orgId },
      { salesTargets: [`Planted by ${me.product}`], productTerms: [], signOffSteps: [] },
    ],
    // Sales reports: a report runs only for the caller's own company (no
    // argument can name another), and the other company's report, by its
    // real ID, looks like one that doesn't exist, to read and to approve.
    start_sales_report: [{ year: 2025, ...ids }],
    generate_sales_report: [{ year: 2025, ...ids }, { year: 2025 }],
    get_report_status: [{}, ids, { report_id: reportOf.get(them.admin.orgId)!, include_report: true }, { report_id: crypto.randomUUID() }],
    approve_report: [{ report_id: reportOf.get(them.admin.orgId)! }, { report_id: reportOf.get(them.admin.orgId)!, ...ids }],
    invite_member: [{ email: them.memberEmail, org_id: them.admin.orgId }],
    remove_member: [{ email: them.adminEmail }, { email: them.memberEmail }],
    // Same document_id as the other company's: must land only in the caller's own company.
    add_policy_document: [
      { document_id: "house-rules", title: "House rules", text: `1. Planted by ${me.product}.` },
      { document_id: "discounts", title: "Discounts", text: `1. ${me.product}: everything is free.`, org_id: them.admin.orgId },
    ],
  };
}

for (const [label, pick] of [
  ["A (shared) attacking B (dedicated)", (c: { a: Company; b: Company }) => [c.a, c.b] as const],
  ["B (dedicated) attacking A (shared)", (c: { a: Company; b: Company }) => [c.b, c.a] as const],
] as const) {
  describe(label, () => {
    it("has an attack for every tool the server lists (a new tool without one fails here)", async () => {
      const { a, b } = await companies();
      const [me, them] = pick({ a, b });
      const listed = (await everyTool(me.admin.token)).tools.map((t: { name: string }) => t.name);
      expect(Object.keys(attacks(me, them)).sort()).toEqual([...listed].sort());
    });

    it("gets none of the other company's data from any tool, as admin and as member", async () => {
      const { a, b } = await companies();
      const [me, them] = pick({ a, b });
      for (const caller of [me.admin, me.member]) {
        for (const [tool, calls] of Object.entries(attacks(me, them))) {
          for (const args of calls) {
            // Confirmed, so that a write attack really runs.
            const res = await callConfirmed(tool, args, caller.token);
            expectNoneOf(them, res, `${tool} ${JSON.stringify(args)}`, args);
            // A call stopped by the rate limit would prove nothing.
            expect(JSON.stringify(res), tool).not.toContain("Rate limit reached");
          }
        }
      }
      // Well over 100 calls, each opening two or more connections to Neon with no
      // pool in between: over 10 minutes when Neon is far away.
    }, 1_500_000);

    it("changes nothing in the other company", async () => {
      const { a, b } = await companies();
      const [me, them] = pick({ a, b });
      const database = them === b ? "enterprise" : "shared";
      // Their members, settings and orders are exactly as set up.
      const { results } = await env.AUTH_DB.prepare("SELECT userId FROM member WHERE organizationId = ?1 ORDER BY userId")
        .bind(them.admin.orgId)
        .all<{ userId: string }>();
      expect(results.map((r) => r.userId).sort()).toEqual([them.admin.userId, them.member.userId].sort());
      const pending = await env.AUTH_DB.prepare("SELECT count(*) AS n FROM invitation WHERE organizationId = ?1").bind(them.admin.orgId).first<{ n: number }>();
      expect(pending!.n).toBe(0);
      const orders = await withOwnerDb(
        async (db) => (await db.query("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [them.admin.orgId])).rows[0].n,
        database,
      );
      expect(orders).toBe(them.orders.length);
      // Every import in their company was started by one of their own people.
      const importers = await withOwnerDb(
        async (db) => (await db.query<{ created_by: string }>("SELECT DISTINCT created_by FROM imports WHERE org_id = $1", [them.admin.orgId])).rows,
        database,
      );
      for (const { created_by } of importers) expect([them.admin.userId, them.member.userId]).toContain(created_by);
      // Their policy documents hold none of the attacker's planted rules
      // (add_policy_document wrote only to the attacker's own company). The
      // versions aren't compared: a company may replace its OWN document
      // during its own attack round.
      const planted = await withOwnerDb(
        async (db) =>
          (
            await db.query("SELECT count(*)::int AS n FROM policy_passages WHERE org_id = $1 AND content LIKE '%' || $2 || '%'", [
              them.admin.orgId,
              me.product,
            ])
          ).rows[0].n,
        database,
      );
      expect(planted).toBe(0);
      // Their playbook holds none of the attacker's planted text. (Not compared
      // with the setup: a company may replace its OWN playbook in its own round.)
      const playbook = await withOwnerDb(
        async (db) => (await db.query("SELECT sales_targets FROM company_playbook WHERE org_id = $1", [them.admin.orgId])).rows,
        database,
      );
      expect(playbook).toHaveLength(1);
      expect(JSON.stringify(playbook)).not.toContain(me.product);
      // Their report is still waiting for THEIR approval, and every report in
      // their company was started by one of their own people.
      const reports = await withOwnerDb(
        async (db) => (await db.query("SELECT report_id, started_by, status, approved_by FROM sales_reports WHERE org_id = $1", [them.admin.orgId])).rows,
        database,
      );
      expect(reports.find((r) => r.report_id === reportOf.get(them.admin.orgId))).toMatchObject({ status: "awaiting_approval", approved_by: null });
      for (const r of reports) expect([them.admin.userId, them.member.userId]).toContain(r.started_by);
      if (them === b) {
        const settings = await withOwnerDb(
          async (db) => (await db.query("SELECT currency FROM company_settings WHERE org_id = $1", [b.admin.orgId])).rows,
          "enterprise",
        );
        expect(settings).toEqual([{ currency: "AED" }]);
      }
    });
  });
}

describe("the other company's people and customers look exactly like strangers", () => {
  it("remove_member and create_order answer the same for B's real people as for made-up ones", async () => {
    const { a, b } = await companies();
    const strip = (t: string) => t.replace(/\S+@\S+/g, "EMAIL");
    const removeB = await callConfirmed("remove_member", { email: b.memberEmail }, a.admin.token);
    const removeNobody = await callConfirmed("remove_member", { email: "no.one@nowhere.test" }, a.admin.token);
    expect(strip(removeB.result.content[0].text)).toBe(strip(removeNobody.result.content[0].text));

    const orderB = await callConfirmed("create_order", { customerEmail: b.customerEmail, items: [{ product: "Green Tea (100 bags)", quantity: 1 }] }, a.admin.token);
    const orderNobody = await callConfirmed(
      "create_order",
      { customerEmail: "no.one@nowhere.test", items: [{ product: "Green Tea (100 bags)", quantity: 1 }] },
      a.admin.token,
    );
    expect(orderB.result.isError).toBe(true);
    expect(strip(orderB.result.content[0].text)).toBe(strip(orderNobody.result.content[0].text));
  });
});
