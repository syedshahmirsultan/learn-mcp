import { env } from "cloudflare:workers";
import { introspectWorkflowInstance } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { APPROVAL_EVENT, combine, TOP, type PageTotals } from "../src/reports/report";
import type { ReportRow } from "../src/reports/store";
import { forTenant } from "../src/db/tenant";
import { findReport } from "../src/reports/store";
import { signUpTestUser, type TestUser } from "./auth";
import { withOwnerDb } from "./owner-db";
import { seedDemoInto } from "./sales";
import { B_PRODUCT, MARKER, twoCompanies } from "./two-companies";

// The generate_sales_report Workflow (src/reports/workflow.ts), run in the
// local Workflows engine against the test run's own Neon database: the
// report's totals, the retries, the failure record, the membership check and
// company isolation.

const PAGE_SIZE = 25;

/** Runs one report for `who`, approved by `who` (an admin of their own company), and waits for its instance to end. */
async function runReport(
  who: TestUser,
  year: number,
  setup?: Parameters<Awaited<ReturnType<typeof introspectWorkflowInstance>>["modify"]>[0],
  end: "complete" | "errored" = "complete",
  reportId: string = crypto.randomUUID(),
) {
  const instance = await introspectWorkflowInstance(env.SALES_REPORT, reportId);
  try {
    // Retries still happen, without the 10, 20 and 40 second waits between them.
    await instance.modify(async (m) => {
      await m.disableRetryDelays();
      // The approval arrives as soon as the run waits for it.
      await m.mockEvent({ type: APPROVAL_EVENT, payload: { approverUserId: who.userId, requestId: "req-approve" } });
      if (setup) await setup(m);
    });
    await env.SALES_REPORT.create({
      id: reportId,
      params: { tenant: { orgId: who.orgId, userId: who.userId, requestId: "req-test" }, reportId, year, pageSize: PAGE_SIZE },
    });
    await instance.waitForStatus(end);
    const output = end === "complete" ? await instance.getOutput() : await instance.getError();
    const row = await rowOf(who, reportId);
    return { reportId, output, row };
  } finally {
    await instance.dispose();
  }
}

const rowOf = (who: TestUser, reportId: string, placement = { tier: "shared" as const }) =>
  forTenant({ orgId: who.orgId, placement }, (db) => findReport(db, who.orgId, reportId), { readOnly: true });

/** The same totals, straight from SQL in one query each, to compare the report with. */
async function expectedTotals(orgId: string, year: number) {
  return withOwnerDb(async (db) => {
    const where = `WHERE o.org_id = $1 AND extract(year FROM o.order_date) = $2`;
    const lines = `FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id`;
    const total = await db.query(
      `SELECT count(DISTINCT o.order_id)::int AS orders, sum(i.quantity)::int AS units, sum(i.quantity * i.unit_price)::text AS revenue ${lines} ${where}`,
      [orgId, year],
    );
    const months = await db.query(
      `SELECT to_char(o.order_date, 'YYYY-MM') AS month, count(DISTINCT o.order_id)::int AS orders, sum(i.quantity * i.unit_price)::text AS revenue
       ${lines} ${where} GROUP BY 1 ORDER BY 1`,
      [orgId, year],
    );
    const products = await db.query(
      `SELECT p.name AS product, sum(i.quantity * i.unit_price)::text AS revenue
       ${lines} JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id ${where}
       GROUP BY p.product_id, p.name ORDER BY sum(i.quantity * i.unit_price) DESC, p.name LIMIT ${TOP}`,
      [orgId, year],
    );
    const customers = await db.query(
      `SELECT cu.name AS customer, count(DISTINCT o.order_id)::int AS orders, sum(i.quantity * i.unit_price)::text AS revenue
       ${lines} JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id ${where}
       GROUP BY cu.customer_id, cu.name ORDER BY sum(i.quantity * i.unit_price) DESC, cu.name LIMIT ${TOP}`,
      [orgId, year],
    );
    const orderCount = await db.query(`SELECT count(*)::int AS n FROM orders o ${where}`, [orgId, year]);
    return { total: total.rows[0], months: months.rows, products: products.rows, customers: customers.rows, orderCount: orderCount.rows[0].n as number };
  });
}

describe("combine (pure)", () => {
  it("adds pages up exactly in cents, fills all 12 months, and sorts ties by name", () => {
    const page = (cents: number): PageTotals => ({
      months: [{ month: "2025-03", orders: 1, units: 2, revenueCents: cents }],
      products: [
        { productId: 2, product: "Bravo", category: "Tea", units: 1, revenueCents: cents },
        { productId: 1, product: "Alpha", category: "Tea", units: 1, revenueCents: cents },
      ],
      customers: [{ customerId: 7, customer: "Khan", city: "Lahore", orders: 1, revenueCents: cents }],
    });
    // 0.1 + 0.2 in floating point is 0.30000000000000004; in cents it is exact.
    const report = combine(2025, [page(10), page(20)]);
    expect(report.revenue).toBe(0.3);
    expect(report.orders).toBe(2);
    expect(report.months).toHaveLength(12);
    expect(report.months[2]).toEqual({ month: "2025-03", orders: 2, units: 4, revenue: 0.3 });
    expect(report.months[0]).toEqual({ month: "2025-01", orders: 0, units: 0, revenue: 0 });
    expect(report.top_products.map((p) => p.product)).toEqual(["Alpha", "Bravo"]);
    expect(report.top_customers).toEqual([{ customer: "Khan", city: "Lahore", orders: 2, revenue: 0.3 }]);
    expect(combine(2025, [page(10), page(20)])).toEqual(report);
  });
});

describe("generate_sales_report Workflow", { timeout: 300_000 }, () => {
  let owner: TestUser;
  let year: number;
  beforeAll(async () => {
    owner = await signUpTestUser("Report owner");
    await seedDemoInto(owner.orgId);
    year = await withOwnerDb(async (db) =>
      Number((await db.query("SELECT max(extract(year FROM order_date))::int AS y FROM orders WHERE org_id = $1", [owner.orgId])).rows[0].y),
    );
  }, 120_000);
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    return () => vi.restoreAllMocks();
  });

  it("reads the year in pages and saves a report that matches the SQL totals", async () => {
    const { reportId, output, row } = await runReport(owner, year);
    const expected = await expectedTotals(owner.orgId, year);
    const pages = Math.ceil(expected.orderCount / PAGE_SIZE);
    expect(pages).toBeGreaterThan(1);

    expect(output).toEqual({ reportId, status: "published" });
    expect(row).toMatchObject<Partial<ReportRow>>({
      status: "published",
      approved_by: owner.userId,
      started_by: owner.userId,
      year,
      pages_total: pages,
      pages_done: pages,
      current_step: "publish",
      error: null,
    });
    const report = row!.report!;
    expect(report.pages).toBe(pages);
    expect(report.orders).toBe(expected.total.orders);
    expect(report.units).toBe(expected.total.units);
    expect(report.revenue).toBe(Number(expected.total.revenue));
    for (const m of expected.months) {
      expect(report.months.find((x) => x.month === m.month)).toMatchObject({ orders: m.orders, revenue: Number(m.revenue) });
    }
    expect(report.top_products.map((p) => [p.product, p.revenue])).toEqual(expected.products.map((p) => [p.product, Number(p.revenue)]));
    expect(report.top_customers.map((c) => [c.customer, c.orders, c.revenue])).toEqual(
      expected.customers.map((c) => [c.customer, c.orders, Number(c.revenue)]),
    );
  });

  it("retries a page that fails, and the report still comes out right", async () => {
    const clean = await runReport(owner, year);
    const retried = await runReport(owner, year, async (m) => {
      // read-page-2 fails twice, then works on its third try.
      await m.mockStepError({ name: "read-page-2" }, new Error("Neon is unreachable"), 2);
    });
    expect(retried.row?.status).toBe("published");
    expect(retried.row?.report).toEqual(clean.row?.report);
  });

  it("records the failure on the report when a step fails every try", async () => {
    const { row } = await runReport(
      owner,
      year,
      // 1 try + 3 retries = 4 failures, so the step gives up.
      async (m) => m.mockStepError({ name: "read-page-1" }, new Error("Neon is unreachable"), 4),
      "errored",
    );
    expect(row).toMatchObject({ status: "failed", report: null });
    expect(row?.error).toContain('"read-page-1"');
  });

  it("stops before reading anything if the starter is no longer a member", async () => {
    const leaver = await signUpTestUser("Leaver");
    await seedDemoInto(leaver.orgId);
    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?1 AND organizationId = ?2").bind(leaver.userId, leaver.orgId).run();
    const { reportId, output, row } = await runReport(leaver, year);
    expect(output).toMatchObject({ reportId, status: "refused" });
    expect(row).toMatchObject({ status: "refused", report: null, pages_total: null });
    expect(row?.error).toContain("no longer a member");
  });

  // The steps before the removal are given their saved results, as a replay
  // would. The step named is then the first to run after the person has left.
  const PAGES = [{ first: 1, last: 25, orders: 25 }];
  const EMPTY: PageTotals = { months: [], products: [], customers: [] };
  const saved = (value: unknown) => ({ left: false, value });
  it.each([
    ["plan-pages", [["start", null]], { pages_total: null, pages_done: 0 }],
    ["read-page-1", [["start", null], ["plan-pages", saved(PAGES)]], { pages_done: 0 }],
    ["save-report", [["start", null], ["plan-pages", saved(PAGES)], ["read-page-1", saved(EMPTY)]], { report: null }],
  ] as const)("stops at %s when the starter was removed mid-run", async (_step, done, untouched) => {
    const leaver = await signUpTestUser("Leaver mid-run");
    await seedDemoInto(leaver.orgId);
    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?1 AND organizationId = ?2").bind(leaver.userId, leaver.orgId).run();
    const reportId = crypto.randomUUID();
    await withOwnerDb((db) =>
      db.query("INSERT INTO sales_reports (org_id, report_id, started_by, year, status) VALUES ($1, $2, $3, $4, 'running')", [leaver.orgId, reportId, leaver.userId, year]),
    );
    const { output, row } = await runReport(leaver, year, async (m) => {
      for (const [name, result] of done) await m.mockStepResult({ name }, result);
    }, "complete", reportId);
    expect(output).toMatchObject({ reportId, status: "refused", reason: expect.stringContaining("no longer a member") });
    expect(row).toMatchObject({ status: "refused", report: null, ...untouched });
    expect(row?.error).toContain("no longer a member");
  });

  it("refuses a run whose params name another user's report", async () => {
    const first = await runReport(owner, year);
    const colleague = await signUpTestUser("Colleague");
    // Same report ID, same company, a different user: a second instance can't take over or stop the row.
    const reportId = first.reportId;
    await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'member', ?4)")
      .bind(crypto.randomUUID(), owner.orgId, colleague.userId, Date.now())
      .run();
    const otherId = crypto.randomUUID();
    const instance = await introspectWorkflowInstance(env.SALES_REPORT, otherId);
    try {
      await env.SALES_REPORT.create({
        id: otherId,
        params: { tenant: { orgId: owner.orgId, userId: colleague.userId, requestId: "req-test" }, reportId, year, pageSize: PAGE_SIZE },
      });
      await instance.waitForStatus("complete");
      expect(await instance.getOutput()).toMatchObject({ status: "refused" });
    } finally {
      await instance.dispose();
    }
    // The owner's report was saved before, so it keeps its first ending.
    expect((await rowOf(owner, reportId))?.status).toBe("published");
  });

  it("reads only the starter's own company, and another company can't see the report", async () => {
    const { a, b } = await twoCompanies();
    const { reportId, row } = await runReport(a, year);
    expect(row?.status).toBe("published");
    expect(JSON.stringify(row?.report)).not.toContain(MARKER);
    expect(row?.report?.top_products.map((p) => p.product)).not.toContain(B_PRODUCT);
    // Company B, asking for A's report by its ID, finds nothing.
    expect(await forTenant({ orgId: b.orgId, placement: { tier: "shared" } }, (db) => findReport(db, b.orgId, reportId))).toBeUndefined();
    expect(await forTenant({ orgId: b.orgId, placement: { tier: "shared" } }, (db) => findReport(db, a.orgId, reportId))).toBeUndefined();
  });
});

describe("approval: wait-for-approval and publish", { timeout: 300_000 }, () => {
  let owner: TestUser; // admin of the company
  let year: number;
  beforeAll(async () => {
    owner = await signUpTestUser("Approval owner");
    await seedDemoInto(owner.orgId);
    year = await withOwnerDb(async (db) =>
      Number((await db.query("SELECT max(extract(year FROM order_date))::int AS y FROM orders WHERE org_id = $1", [owner.orgId])).rows[0].y),
    );
  }, 120_000);
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    return () => vi.restoreAllMocks();
  });

  /** Another user, added to owner's company with `role`. */
  async function joinOwnersCompany(role: "admin" | "member"): Promise<TestUser> {
    const user = await signUpTestUser(`Owner's ${role}`);
    await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, ?4, ?5)")
      .bind(crypto.randomUUID(), owner.orgId, user.userId, role, Date.now())
      .run();
    return { ...user, orgId: owner.orgId };
  }

  /** Starts a report for `starter` and returns once it is built and waiting for approval. */
  async function waitingReport(starter: TestUser, setup?: Parameters<Awaited<ReturnType<typeof introspectWorkflowInstance>>["modify"]>[0]) {
    const reportId = crypto.randomUUID();
    const instance = await introspectWorkflowInstance(env.SALES_REPORT, reportId);
    await instance.modify(async (m) => {
      await m.disableRetryDelays();
      if (setup) await setup(m);
    });
    await env.SALES_REPORT.create({
      id: reportId,
      params: { tenant: { orgId: starter.orgId, userId: starter.userId, requestId: "req-test" }, reportId, year, pageSize: PAGE_SIZE },
    });
    await instance.waitForStepResult({ name: "save-report" });
    return { reportId, instance };
  }
  const auditOf = async (action: string, requestId: string) =>
    (await withOwnerDb((db) => db.query("SELECT actor_type, actor, result FROM audit_log WHERE org_id = $1 AND action = $2 AND request_id = $3 ORDER BY id", [owner.orgId, action, requestId]))).rows;
  /** What approve_report sends. */
  const approve = async (reportId: string, approverUserId: string) =>
    (await env.SALES_REPORT.get(reportId)).sendEvent({ type: APPROVAL_EVENT, payload: { approverUserId, requestId: "req-approve" } });

  it("waits for the approval, then publishes it with the approver's name", async () => {
    const { reportId, instance } = await waitingReport(owner);
    try {
      expect(await rowOf(owner, reportId)).toMatchObject({ status: "awaiting_approval", current_step: "wait-for-approval", approved_by: null });

      await approve(reportId, owner.userId);
      await instance.waitForStatus("complete");
      expect(await instance.getOutput()).toEqual({ reportId, status: "published" });
      const row = await rowOf(owner, reportId);
      expect(row).toMatchObject({ status: "published", approved_by: owner.userId, current_step: "publish", error: null });
      expect(row?.published_at).toBeInstanceOf(Date);
      expect(await auditOf("sales-report: publish", "req-approve")).toEqual([{ actor_type: "user", actor: owner.userId, result: "ok" }]);
    } finally {
      await instance.dispose();
    }
  });

  it("refuses when the approver was demoted before the report was published", async () => {
    const approver = await joinOwnersCompany("admin");
    const { reportId, instance } = await waitingReport(owner);
    try {
      await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ?1 AND organizationId = ?2").bind(approver.userId, owner.orgId).run();
      await approve(reportId, approver.userId);
      await instance.waitForStatus("complete");
      expect(await instance.getOutput()).toMatchObject({ reportId, status: "refused" });
      const row = await rowOf(owner, reportId);
      expect(row).toMatchObject({ status: "refused", approved_by: null, published_at: null });
      expect(row?.error).toContain("no longer an admin");
    } finally {
      await instance.dispose();
    }
  });

  it("refuses when the starter left the company before the report was published", async () => {
    const starter = await joinOwnersCompany("member");
    const { reportId, instance } = await waitingReport(starter);
    try {
      await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?1 AND organizationId = ?2").bind(starter.userId, owner.orgId).run();
      await approve(reportId, owner.userId);
      await instance.waitForStatus("complete");
      const row = await rowOf(owner, reportId);
      expect(row).toMatchObject({ status: "refused", approved_by: null });
      expect(row?.error).toContain("started this report is no longer a member");
    } finally {
      await instance.dispose();
    }
  });

  it("still publishes when the starter was only demoted: any member may have a report", async () => {
    const starter = await joinOwnersCompany("admin");
    const { reportId, instance } = await waitingReport(starter);
    try {
      await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ?1 AND organizationId = ?2").bind(starter.userId, owner.orgId).run();
      await approve(reportId, owner.userId);
      await instance.waitForStatus("complete");
      expect(await rowOf(owner, reportId)).toMatchObject({ status: "published", approved_by: owner.userId });
    } finally {
      await instance.dispose();
    }
  });

  it("refuses an approval it can't read", async () => {
    const { reportId, instance } = await waitingReport(owner);
    try {
      await (await env.SALES_REPORT.get(reportId)).sendEvent({ type: APPROVAL_EVENT, payload: { approver: "someone" } });
      await instance.waitForStatus("complete");
      expect((await rowOf(owner, reportId))?.error).toContain("could not be read");
    } finally {
      await instance.dispose();
    }
  });

  it("expires when nobody approves it in time", async () => {
    const { reportId, instance } = await waitingReport(owner, async (m) => m.forceEventTimeout({ name: "wait-for-approval" }));
    try {
      await instance.waitForStatus("complete");
      expect(await instance.getOutput()).toMatchObject({ reportId, status: "expired" });
      const row = await rowOf(owner, reportId);
      expect(row).toMatchObject({ status: "expired", current_step: "expire", approved_by: null });
      expect(row?.error).toContain("Nobody approved this report within 7 days");
      expect(await auditOf("sales-report: expire", "req-test")).toEqual([{ actor_type: "service", actor: "report-closer", result: "ok" }]);
    } finally {
      await instance.dispose();
    }
  });
});