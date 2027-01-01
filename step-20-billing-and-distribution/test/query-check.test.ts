import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { Client } from "pg";
import { forTenant } from "../src/db/tenant";
import { eventsAfter, findEvent, recentEvents, startAfter } from "../src/events/outbox";
import { recordThresholdReached } from "../src/events/sales-events";
import { importProgress } from "../src/imports/progress";
import { failRows, findImport, handledRows, lookUp, markQueued, refuseImport, startImport } from "../src/imports/store";
import { COMPARISON_NAMES, COMPARISONS } from "../src/sales/compare";
import { askToConfirm, cancelReport, findOwnReport, resumeReport, startOrFindReport } from "../src/reports/store";
import { insertOrder, OrderInputError, submitDraftOrder } from "../src/sales/create-order";
import { readDashboard } from "../src/sales/dashboard";
import { hasFlatSales, hasOrders } from "../src/sales/has-data";
import { listOrders } from "../src/sales/orders";
import { answerQuestion, QUESTION_NAMES } from "../src/sales/questions";
import { loadSchema } from "../src/sales/schema";
import { salesSummary } from "../src/sales/summary";
import { GROUPING_NAMES } from "../src/sales/totals";
import { withOwnerDb } from "./owner-db";
import { envelopeOf } from "./sales";
import { B_EMAIL, B_PRODUCT, MARKER, twoCompanies } from "./two-companies";

/**
 * THE QUERY CHECK: does every query filter by company ITSELF?
 *
 * The data matrix can't tell. Row-level security hides B's rows from the
 * connector role whether or not a query says WHERE org_id = $1, so a query
 * that forgot its filter still passes the matrix, and the only thing keeping
 * B's rows out is the policy. One more mistake (a policy dropped in a later
 * migration, a role that bypasses it) and it leaks.
 *
 * So here every query function the tools use runs twice for company A:
 *   1. as the connector, through forTenant (row-level security on), and
 *   2. as the OWNER role, which on Neon has BYPASSRLS, so the policies don't
 *      apply and only the query's own org_id filter can keep B's rows out.
 * The results must be identical. A query with no org_id filter returns B's
 * rows too in run 2, and the test fails, naming the query.
 *
 * Planted bug it caught (see NOTES.md): totals SQL with no "o.org_id = $1".
 */

/** Runs fn as the owner (no row-level security) with company A set, then rolls back. */
function asOwnerBypassingRls<T>(orgId: string, fn: (db: Client) => Promise<T>): Promise<T> {
  return withOwnerDb(async (db) => {
    await db.query("BEGIN");
    try {
      await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      return await fn(db);
    } finally {
      await db.query("ROLLBACK");
    }
  });
}

const asOwnerCommitting = <T>(orgId: string, fn: (db: Client) => Promise<T>): Promise<T> =>
  withOwnerDb(async (db) => {
    await db.query("SELECT set_config('app.tenant_id', $1, false)", [orgId]);
    return fn(db);
  });

/** Both ways, for company A; returns [connector result, owner result]. */
async function bothWays<T>(fn: (db: Client, orgId: string) => Promise<T>): Promise<[T, T]> {
  const { a } = await twoCompanies();
  const viaRls = await forTenant({ orgId: a.orgId, placement: { tier: "shared" } }, (db) => fn(db, a.orgId), { readOnly: true });
  const ownFilterOnly = await asOwnerBypassingRls(a.orgId, (db) => fn(db, a.orgId));
  return [viaRls, ownFilterOnly];
}

describe("query check: every tool query filters by company on its own", () => {
  it("precondition: the owner role really bypasses row-level security", async () => {
    const { b } = await twoCompanies();
    const { a } = await twoCompanies();
    const seen = await asOwnerBypassingRls(a.orgId, async (db) =>
      (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [b.orgId])).rows[0].n,
    );
    // If this were 0, the comparisons below would prove nothing.
    expect(seen).toBeGreaterThan(0);
  });

  it.each(QUESTION_NAMES)("answer_business_question %s", async (q) => {
    const [rls, own] = await bothWays((db, org) => answerQuestion(db, org, q, null, 50));
    expect(own).toEqual(rls);
  });

  it.each(GROUPING_NAMES)("get_sales_summary by %s", async (g) => {
    const [rls, own] = await bothWays((db, org) => salesSummary(db, org, g, null, null, 50));
    expect(own).toEqual(rls);
  });

  it.each([
    ["no filters", {}],
    ["customer", { customer: MARKER.toLowerCase() }],
    ["product", { product: MARKER.toLowerCase() }],
    ["order number", { orderNo: "SO-1001" }],
    ["smallest total", { minTotal: 1 }],
  ])("list_orders (%s)", async (_label, filters) => {
    const [rls, own] = await bothWays((db, org) => listOrders(db, org, filters, 50));
    expect(own).toEqual(rls);
  });

  it("show_dashboard, every part", async () => {
    const period = { from: "2000-01-01", to: "2026-12-31", end: "2026-12-31", soFar: false, months: 324 };
    const [rls, own] = await bothWays((db, org) =>
      readDashboard(db, org, period, { from: "1999-01-01", to: "2026-12-31" }, [
        { kind: "kpi", metric: "revenue" },
        { kind: "kpi", metric: "large_orders" },
        { kind: "chart", by: "month" },
        { kind: "chart", by: "customer", limit: 10 },
        { kind: "table", of: "large_orders", limit: 20 },
      ], { largeFrom: 1, monthlyTarget: 1 }),
    );
    expect(own).toEqual(rls);
    expect(rls.orders).toBeGreaterThan(0);
  });

  it.each(COMPARISON_NAMES)("compare_designs %s", async (q) => {
    const [rls, own] = await bothWays((db, org): Promise<unknown> => COMPARISONS[q].run(db, org));
    expect(own).toEqual(rls);
  });

  it("describe_schema and the sales://schema resource (row counts)", async () => {
    const [rls, own] = await bothWays((db, org) => loadSchema(db, org));
    expect(own).toEqual(rls);
  });

  it("the 'has data' checks", async () => {
    const [rls, own] = await bothWays(async (db, org) => [await hasOrders(db, org), await hasFlatSales(db, org)]);
    expect(own).toEqual(rls);
  });

  it("create_order's lookups can't find B's customer or product, even without row-level security", async () => {
    const { a } = await twoCompanies();
    for (const order of [
      { customerEmail: B_EMAIL, orderDate: "2025-06-01", items: [{ product: "Stapler Heavy Duty", quantity: 1 }] },
      { customerEmail: "ayesha@khanstationers.pk", orderDate: "2025-06-01", items: [{ product: B_PRODUCT, quantity: 1 }] },
    ]) {
      await expect(asOwnerBypassingRls(a.orgId, (db) => insertOrder(db, envelopeOf(a), order))).rejects.toBeInstanceOf(OrderInputError);
    }
  });

  it("submit_draft's lookup never returns B's order for the same draft ID, even without row-level security", async () => {
    const { a, b } = await twoCompanies();
    const draftId = crypto.randomUUID();
    const saved = await forTenant({ orgId: b.orgId, placement: { tier: "shared" } }, (db) =>
      submitDraftOrder(db, envelopeOf(b), draftId, { customerEmail: B_EMAIL, orderDate: "2025-06-01", items: [{ product: B_PRODUCT, quantity: 1 }] }),
    );
    expect(saved.alreadySaved).toBe(false);
    const mine = await asOwnerBypassingRls(a.orgId, (db) =>
      submitDraftOrder(db, envelopeOf(a), draftId, {
        customerEmail: "ayesha@khanstationers.pk",
        orderDate: "2025-06-01",
        items: [{ product: "Stapler Heavy Duty", quantity: 1 }],
      }),
    );
    expect(mine.alreadySaved).toBe(false);
    expect(JSON.stringify(mine)).not.toContain(B_PRODUCT);
  });

  it("bulk_import_orders never finds or changes B's import of the same file, even without row-level security", async () => {
    const { a, b } = await twoCompanies();
    const file = { fileHash: "ab".repeat(32), totalRows: 3 };
    const theirs = await forTenant({ orgId: b.orgId, placement: { tier: "shared" } }, (db) => startImport(db, b.orgId, { userId: b.userId, ...file }));
    await asOwnerBypassingRls(a.orgId, async (db) => {
      const mine = await startImport(db, a.orgId, { userId: a.userId, ...file });
      expect(mine.isNew).toBe(true);
      expect(mine.record.import_id).not.toBe(theirs.record.import_id);
      await markQueued(db, a.orgId, theirs.record.import_id);
      const { rows } = await db.query("SELECT status FROM imports WHERE org_id = $1 AND import_id = $2", [b.orgId, theirs.record.import_id]);
      expect(rows).toEqual([{ status: "sending" }]);
    });
  });

  it("the import consumer and get_import_status can't reach B's import, customers or products, even without row-level security", async () => {
    const { a, b } = await twoCompanies();
    const id = await forTenant({ orgId: b.orgId, placement: { tier: "shared" } }, async (db) => {
      const { record } = await startImport(db, b.orgId, { userId: b.userId, fileHash: "cd".repeat(32), totalRows: 2 });
      await failRows(db, b.orgId, record.import_id, [{ row: 2, reason: "B's row" }]);
      return record.import_id;
    });
    await asOwnerBypassingRls(a.orgId, async (db) => {
      expect(await findImport(db, a.orgId, id)).toBeUndefined();
      expect(await handledRows(db, a.orgId, id, [2])).toEqual(new Set());
      // Even with B's own user ID: the company alone must be enough.
      expect(await importProgress(db, a.orgId, b.userId, id)).toBeNull();
      expect(await importProgress(db, a.orgId, b.userId, null)).toBeNull();
      const row = { row: 2, orderDate: "2025-06-01", customerEmail: B_EMAIL, product: B_PRODUCT, quantity: 1, unitPrice: null };
      expect(await lookUp(db, a.orgId, [row])).toEqual([{ customerId: null, productId: null }]);
      await refuseImport(db, a.orgId, id, "A tried");
      expect((await findImport(db, b.orgId, id))?.status).toBe("sending");
    });
  });

  it("events: neither the outbox nor the monthly total can see B's rows, even without row-level security", async () => {
    const { a, b } = await twoCompanies();
    const theirs = await asOwnerCommitting(b.orgId, async (db) => {
      await insertOrder(db, envelopeOf(b), { customerEmail: B_EMAIL, orderDate: "2025-07-01", items: [{ product: B_PRODUCT, quantity: 1 }] });
      await db.query(
        "INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, monthly_target, updated_by) VALUES ($1, 'PKR', 7, 1, 1, 'test')",
        [b.orgId],
      );
      return (await eventsAfter(db, b.orgId, 0, 100)).at(-1)!;
    });
    await asOwnerBypassingRls(a.orgId, async (db) => {
      expect(await findEvent(db, a.orgId, theirs.eventId)).toBeUndefined();
      expect(await startAfter(db, a.orgId, null, undefined)).toEqual({ after: 0, truncated: false });
      expect(await recentEvents(db, a.orgId, { after: null, limit: 50 })).toEqual({ events: [], last: 0, hasMore: false });
      // A has no target of its own, so B's must not be used for A's orders, nor A's call record anything for B.
      const { rows } = await db.query<{ order_id: number }>("SELECT order_id FROM orders WHERE org_id = $1", [b.orgId]);
      await recordThresholdReached(db, envelopeOf(a), rows.map((r) => r.order_id));
      expect(await eventsAfter(db, a.orgId, 0, 100)).toEqual([]);
    });
  });

  it("sales report tasks", async () => {
    // A report of company B, waiting for its starter's answer.
    const { a, b } = await twoCompanies();
    const id = await asOwnerCommitting(b.orgId, async (db) => {
      const { row } = await startOrFindReport(db, b.orgId, b.userId, 2024, 2025);
      await db.query("UPDATE sales_reports SET status = 'awaiting_confirmation', orders_total = 1 WHERE report_id = $1", [row.report_id]);
      return row.report_id;
    });
    await asOwnerBypassingRls(a.orgId, async (db) => {
      // Even with B's own user ID: the company alone must be enough.
      expect(await findOwnReport(db, a.orgId, b.userId, id)).toBeUndefined();
      expect((await startOrFindReport(db, a.orgId, b.userId, 2024, 2025)).row.report_id).not.toBe(id);
      expect(await cancelReport(db, a.orgId, id, "A tried")).toBe(false);
      await resumeReport(db, a.orgId, id);
      await askToConfirm(db, a.orgId, id, 99);
      expect(await findOwnReport(db, b.orgId, b.userId, id)).toMatchObject({ status: "awaiting_confirmation", orders_total: 1 });
    });
    await asOwnerCommitting(b.orgId, (db) => cancelReport(db, b.orgId, id, "test cleanup"));
  });
});



describe("query check: every tool reaches the database through forTenant", () => {
  // Static, because a forgotten forTenant fails closed (no rows) rather than
  // leaking, and a tool that returns nothing can look like "no data yet".
  it("no tool, resource or query module opens its own connection", () => {
    // The source files are read in Node by vitest.config.ts (the Workers
    // runtime can't read the project's files) and passed in as a binding.
    const files = Object.entries(env.TEST_SOURCES).filter(([path]) =>
      /^src\/(tools|resources|sales|prompts|imports|reports|tasks|events)\//.test(path),
    );
    expect(files.length).toBeGreaterThan(10);
    const offenders = files
      // Type-only imports (import type { Client } from "pg") are fine: they
      // vanish at build time and open nothing.
      .filter(([, text]) => /from\s+["'](pg|[./]*db\/client)["']/.test(text.replace(/import type [^;]+;/g, "")))
      .map(([path]) => path);
    expect(offenders).toEqual([]);
  });
});
