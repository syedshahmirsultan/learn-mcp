import { z } from "zod";

/**
 * The sales report's shapes, and combine(): how the pages' partial totals
 * become one report. No database and no Workflow here, only arithmetic, so it
 * gives the same answer every time it runs (the "combine" step relies on it).
 */

/** What starts a report: the Workflow's params (src/reports/workflow.ts). */
export const ReportParams = z.object({
  // The step 7 tenant envelope, from the verified token of the call that
  // started the report. It carries no role: the Workflow looks it up again.
  tenant: z.object({ orgId: z.string().min(1), userId: z.string().min(1), requestId: z.string().min(1) }),
  // Also the Workflow instance's ID.
  reportId: z.uuid(),
  year: z.number().int().min(2000).max(2100),
  // Orders per page. 500 by default; the tests use small pages to get several.
  pageSize: z.number().int().min(10).max(1000).default(500),
});
export type ReportParams = z.input<typeof ReportParams>;

/**
 * The approval event that approve_report sends to a waiting run. Its type may
 * use only letters, digits, "-" and "_" (no "."). The payload says WHO
 * approved, from the approver's verified token; whether they still may is
 * checked again in the publish step.
 */
export const APPROVAL_EVENT = "report-approved";
export const ApprovalEvent = z.object({
  approverUserId: z.string().min(1),
  requestId: z.string().min(1),
});
export type ApprovalEvent = z.infer<typeof ApprovalEvent>;

/**
 * How the error of a report with too many orders begins. The job ran and said
 * no, unlike a step that broke, and a task tells the two apart
 * (src/tasks/report-task.ts).
 */
export const TOO_MANY_ORDERS = "This year has more than";

/** One page: a range of order IDs, both ends included. */
export type Page = { first: number; last: number };

/**
 * One page's totals. Money is in whole cents (paisa), so adding pages up is
 * exact: adding up rupees as floating-point numbers would drift.
 */
export type PageTotals = {
  months: { month: string; orders: number; units: number; revenueCents: number }[];
  products: { productId: number; product: string; category: string; units: number; revenueCents: number }[];
  customers: { customerId: number; customer: string; city: string; orders: number; revenueCents: number }[];
};

/** The finished report, as saved in sales_reports.report. Money in rupees, 2 decimals. */
export type SalesReport = {
  year: number;
  orders: number;
  units: number;
  revenue: number;
  /** All 12 months of the year, in order, with zeros for a month without orders. */
  months: { month: string; orders: number; units: number; revenue: number }[];
  /** The 10 products with the most revenue. */
  top_products: { product: string; category: string; units: number; revenue: number }[];
  /** The 10 customers with the most revenue. */
  top_customers: { customer: string; city: string; orders: number; revenue: number }[];
  products_sold: number;
  customers_buying: number;
  /** How many pages of orders the Workflow read. */
  pages: number;
};

export const TOP = 10;

const rupees = (cents: number) => cents / 100;

/** Adds entries with the same key together. */
function sumBy<T>(items: T[], key: (t: T) => string | number, add: (into: T, from: T) => void): T[] {
  const byKey = new Map<string | number, T>();
  for (const item of items) {
    const found = byKey.get(key(item));
    if (found) add(found, item);
    else byKey.set(key(item), { ...item });
  }
  return [...byKey.values()];
}

/** Most revenue first; the name breaks a tie, so the order never changes between runs. */
const byRevenue = <T extends { revenueCents: number }>(name: (t: T) => string) => (a: T, b: T) =>
  b.revenueCents - a.revenueCents || name(a).localeCompare(name(b));

/**
 * Merges the pages' partial totals into the report. Each order sits on exactly
 * one page (pages are ranges of order IDs), so order counts simply add up.
 */
export function combine(year: number, pages: PageTotals[]): SalesReport {
  const months = sumBy(pages.flatMap((p) => p.months), (m) => m.month, (into, m) => {
    into.orders += m.orders;
    into.units += m.units;
    into.revenueCents += m.revenueCents;
  });
  const products = sumBy(pages.flatMap((p) => p.products), (p) => p.productId, (into, p) => {
    into.units += p.units;
    into.revenueCents += p.revenueCents;
  }).sort(byRevenue((p) => p.product));
  const customers = sumBy(pages.flatMap((p) => p.customers), (c) => c.customerId, (into, c) => {
    into.orders += c.orders;
    into.revenueCents += c.revenueCents;
  }).sort(byRevenue((c) => c.customer));

  const allMonths = Array.from({ length: 12 }, (_, i) => {
    const month = `${year}-${String(i + 1).padStart(2, "0")}`;
    const m = months.find((x) => x.month === month);
    return { month, orders: m?.orders ?? 0, units: m?.units ?? 0, revenue: rupees(m?.revenueCents ?? 0) };
  });
  const totalCents = months.reduce((sum, m) => sum + m.revenueCents, 0);

  return {
    year,
    orders: months.reduce((sum, m) => sum + m.orders, 0),
    units: months.reduce((sum, m) => sum + m.units, 0),
    revenue: rupees(totalCents),
    months: allMonths,
    top_products: products.slice(0, TOP).map((p) => ({ product: p.product, category: p.category, units: p.units, revenue: rupees(p.revenueCents) })),
    top_customers: customers.slice(0, TOP).map((c) => ({ customer: c.customer, city: c.city, orders: c.orders, revenue: rupees(c.revenueCents) })),
    products_sold: products.length,
    customers_buying: customers.length,
    pages: pages.length,
  };
}
