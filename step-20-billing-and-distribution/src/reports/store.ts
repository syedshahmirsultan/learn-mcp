import type { Client } from "pg";
import { LINES } from "../sales/totals";
import type { Page, PageTotals, SalesReport } from "./report";

/**
 * The SQL behind the sales report Workflow. Every function takes a
 * transaction that forTenant opened for the report's company (row-level
 * security is on), and also names the company in its own WHERE, as every
 * query here does.
 *
 * Every write is safe to repeat, because a Workflow step can run more than
 * once: each one either sets fixed values or only moves a report FORWARD
 * (its WHERE skips a report that is already past that point).
 */

export interface ReportRow {
  report_id: string;
  started_by: string;
  year: number;
  /** The last year covered; null when it is only `year`. */
  through_year: number | null;
  status: "queued" | "running" | "awaiting_confirmation" | "awaiting_approval" | "published" | "refused" | "expired" | "failed" | "cancelled";
  current_step: string | null;
  pages_done: number;
  pages_total: number | null;
  /** How many orders it covers; set when its starter is asked to confirm the size. */
  orders_total: number | null;
  report: SalesReport | null;
  error: string | null;
  approved_by: string | null;
  created_at: Date;
  updated_at: Date;
  published_at: Date | null;
}

/** Not built yet, and not stopped: its run still has work to do. */
export const isOpen = (row: Pick<ReportRow, "status">): boolean =>
  row.status === "queued" || row.status === "running" || row.status === "awaiting_confirmation";

export async function findReport(db: Client, orgId: string, reportId: string): Promise<ReportRow | undefined> {
  const { rows } = await db.query<ReportRow>("SELECT * FROM sales_reports WHERE org_id = $1 AND report_id = $2", [orgId, reportId]);
  return rows[0];
}

/**
 * Adds the report's row if it isn't there yet (start_sales_report normally
 * adds it first), and returns the row as it now is. ON CONFLICT DO NOTHING
 * makes a second call find the first one's row instead of adding another.
 */
export async function ensureReport(db: Client, orgId: string, reportId: string, userId: string, year: number, throughYear = year): Promise<ReportRow> {
  await db.query(
    `INSERT INTO sales_reports (org_id, report_id, started_by, year, through_year) VALUES ($1, $2, $3, $4, NULLIF($5::int, $4::int))
     ON CONFLICT (org_id, report_id) DO NOTHING`,
    [orgId, reportId, userId, year, throughYear],
  );
  const row = await findReport(db, orgId, reportId);
  if (!row) throw new Error("sales_reports row missing right after it was added");
  return row;
}

/** queued -> running. Running again changes nothing. */
export async function markRunning(db: Client, orgId: string, reportId: string): Promise<void> {
  await db.query(
    `UPDATE sales_reports SET status = 'running', current_step = 'start', updated_at = now()
      WHERE org_id = $1 AND report_id = $2 AND status = 'queued'`,
    [orgId, reportId],
  );
}

/**
 * Where each page of the report's orders starts and ends, in order-ID order,
 * and how many there are in it. row_number() numbers the orders 0, 1, 2...; dividing by the page
 * size gives each order its page. Order IDs only grow, so an order added
 * while the report runs comes after the last page and is left out: the
 * report covers the orders that existed when it was planned.
 */
export async function planPages(db: Client, orgId: string, year: number, throughYear: number, pageSize: number): Promise<Page[]> {
  const { rows } = await db.query<Page>(
    `SELECT min(order_id)::int AS first, max(order_id)::int AS last, count(*)::int AS orders
       FROM (SELECT order_id, (row_number() OVER (ORDER BY order_id) - 1) / $3 AS page
               FROM orders
              WHERE org_id = $1 AND order_date >= make_date($2, 1, 1) AND order_date < make_date($4 + 1, 1, 1)) numbered
      GROUP BY page
      ORDER BY page`,
    [orgId, year, pageSize, throughYear],
  );
  return rows;
}

/** Records how many pages there are. Running again sets the same number. */
export async function setPagesTotal(db: Client, orgId: string, reportId: string, total: number): Promise<void> {
  await db.query(
    `UPDATE sales_reports SET pages_total = $3, current_step = 'plan-pages', updated_at = now()
      WHERE org_id = $1 AND report_id = $2 AND status = 'running'`,
    [orgId, reportId, total],
  );
}

// One page: this company's orders in the report's years whose ID is in the page's range.
const PAGE_WHERE = `
  WHERE o.org_id = $1
    AND o.order_date >= make_date($2, 1, 1) AND o.order_date < make_date($5 + 1, 1, 1)
    AND o.order_id BETWEEN $3 AND $4`;

// Whole cents, so pages add up exactly. unit_price has 2 decimals, so this is
// always a whole number, and float8 holds it exactly.
const REVENUE_CENTS = "round(sum(i.quantity * i.unit_price) * 100)::float8 AS \"revenueCents\"";

/** One page's totals by month, product and customer. Reads only. */
export async function readPage(db: Client, orgId: string, year: number, throughYear: number, page: Page): Promise<PageTotals> {
  const args = [orgId, year, page.first, page.last, throughYear];
  const months = await db.query<PageTotals["months"][number]>(
    `SELECT to_char(o.order_date, 'YYYY-MM') AS month,
            count(DISTINCT o.order_id)::int AS orders,
            sum(i.quantity)::int AS units,
            ${REVENUE_CENTS}
     ${LINES} ${PAGE_WHERE}
      GROUP BY 1 ORDER BY 1`,
    args,
  );
  const products = await db.query<PageTotals["products"][number]>(
    `SELECT p.product_id AS "productId", p.name AS product, c.name AS category,
            sum(i.quantity)::int AS units,
            ${REVENUE_CENTS}
     ${LINES}
       JOIN products p   ON p.org_id = i.org_id AND p.product_id = i.product_id
       JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
     ${PAGE_WHERE}
      GROUP BY p.product_id, p.name, c.name ORDER BY p.product_id`,
    args,
  );
  const customers = await db.query<PageTotals["customers"][number]>(
    `SELECT cu.customer_id AS "customerId", cu.name AS customer, cu.city,
            count(DISTINCT o.order_id)::int AS orders,
            ${REVENUE_CENTS}
     ${LINES}
       JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
     ${PAGE_WHERE}
      GROUP BY cu.customer_id, cu.name, cu.city ORDER BY cu.customer_id`,
    args,
  );
  return { months: months.rows, products: products.rows, customers: customers.rows };
}

/**
 * Progress for get_report_status: page `done` (1-based) is finished.
 * GREATEST keeps the count from going back if an older page's step runs again.
 */
export async function recordPageDone(db: Client, orgId: string, reportId: string, done: number): Promise<void> {
  await db.query(
    `UPDATE sales_reports SET pages_done = GREATEST(pages_done, $3), current_step = $4, updated_at = now()
      WHERE org_id = $1 AND report_id = $2 AND status = 'running'`,
    [orgId, reportId, done, `read-page-${done}`],
  );
}

/**
 * Saves the finished report: running -> awaiting_approval. The run's next step
 * is the wait for approval, so that is the step get_report_status shows. A second call finds
 * the report no longer running and changes nothing.
 */
export async function saveReport(db: Client, orgId: string, reportId: string, report: SalesReport): Promise<void> {
  await db.query(
    `UPDATE sales_reports
        SET report = $3, status = 'awaiting_approval', current_step = 'wait-for-approval', pages_done = $4, updated_at = now()
      WHERE org_id = $1 AND report_id = $2 AND status = 'running'`,
    [orgId, reportId, JSON.stringify(report), report.pages],
  );
}

/** running -> awaiting_confirmation: its starter has to confirm the size first. Asking again changes nothing. */
export async function askToConfirm(db: Client, orgId: string, reportId: string, orders: number): Promise<void> {
  await db.query(
    `UPDATE sales_reports SET status = 'awaiting_confirmation', orders_total = $3, current_step = 'wait-for-confirmation', updated_at = now()
      WHERE org_id = $1 AND report_id = $2 AND status = 'running'`,
    [orgId, reportId, orders],
  );
}

/** awaiting_confirmation -> running: the starter said yes. A second call changes nothing. */
export async function resumeReport(db: Client, orgId: string, reportId: string): Promise<void> {
  await db.query(
    `UPDATE sales_reports SET status = 'running', updated_at = now()
      WHERE org_id = $1 AND report_id = $2 AND status = 'awaiting_confirmation'`,
    [orgId, reportId],
  );
}

/**
 * Cancels a report that isn't built yet, and says whether it did. A report
 * already built or stopped keeps its ending. Once it is cancelled no step of
 * its run can change it: each one's WHERE asks for an earlier status.
 */
export async function cancelReport(db: Client, orgId: string, reportId: string, reason: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE sales_reports SET status = 'cancelled', error = $3, updated_at = now()
      WHERE org_id = $1 AND report_id = $2 AND status IN ('queued', 'running', 'awaiting_confirmation')`,
    [orgId, reportId, reason],
  );
  return rowCount === 1;
}

/** Stops a report that someone lost the right to. A report already stopped or finished keeps its first ending. */
export async function refuseReport(db: Client, orgId: string, reportId: string, reason: string): Promise<void> {
  await db.query(
    `UPDATE sales_reports SET status = 'refused', error = $3, updated_at = now()
      WHERE org_id = $1 AND report_id = $2 AND status IN ('queued', 'running', 'awaiting_approval')`,
    [orgId, reportId, reason],
  );
}

/** Records that a step kept failing. Only a report that hasn't ended can fail. */
export async function failReport(db: Client, orgId: string, reportId: string, reason: string): Promise<void> {
  await db.query(
    `UPDATE sales_reports SET status = 'failed', error = $3, updated_at = now()
      WHERE org_id = $1 AND report_id = $2 AND status IN ('queued', 'running', 'awaiting_confirmation', 'awaiting_approval')`,
    [orgId, reportId, reason],
  );
}

/** awaiting_approval -> published, recording who approved it. A second call changes nothing. */
export async function publishReport(db: Client, orgId: string, reportId: string, approverUserId: string): Promise<void> {
  await db.query(
    `UPDATE sales_reports
        SET status = 'published', approved_by = $3, published_at = now(), current_step = 'publish', updated_at = now()
      WHERE org_id = $1 AND report_id = $2 AND status = 'awaiting_approval'`,
    [orgId, reportId, approverUserId],
  );
}

/** awaiting_approval -> expired: nobody approved it in time. A second call changes nothing. */
export async function expireReport(db: Client, orgId: string, reportId: string, reason: string): Promise<void> {
  await db.query(
    `UPDATE sales_reports SET status = 'expired', error = $3, current_step = 'expire', updated_at = now()
      WHERE org_id = $1 AND report_id = $2 AND status = 'awaiting_approval'`,
    [orgId, reportId, reason],
  );
}

// --- For the tools (start_sales_report, get_report_status) ----------------

/** The report this user already has in progress for these years. */
export async function findOpenReport(db: Client, orgId: string, userId: string, year: number, throughYear = year): Promise<ReportRow | undefined> {
  const { rows } = await db.query<ReportRow>(
    `SELECT * FROM sales_reports
      WHERE org_id = $1 AND started_by = $2 AND year = $3 AND COALESCE(through_year, year) = $4
        AND status IN ('queued', 'running', 'awaiting_confirmation')
      ORDER BY created_at DESC LIMIT 1`,
    [orgId, userId, year, throughYear],
  );
  return rows[0];
}

/**
 * Starts a report for this user and these years, or finds the one already being
 * worked on. The advisory lock (per company and user) makes two calls at once
 * take turns, so the second finds the first one's report instead of adding
 * another. The lock ends with the transaction.
 */
export async function startOrFindReport(
  db: Client,
  orgId: string,
  userId: string,
  year: number,
  throughYear = year,
): Promise<{ row: ReportRow; isNew: boolean }> {
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 13))", [`${orgId}:${userId}`]);
  const open = await findOpenReport(db, orgId, userId, year, throughYear);
  if (open) return { row: open, isNew: false };
  const { rows } = await db.query<ReportRow>(
    "INSERT INTO sales_reports (org_id, report_id, started_by, year, through_year) VALUES ($1, gen_random_uuid(), $2, $3, NULLIF($4::int, $3::int)) RETURNING *",
    [orgId, userId, year, throughYear],
  );
  return { row: rows[0], isNew: true };
}

/**
 * A report this user may see: one they started, or, for an admin, any of the
 * company's (admins approve reports). With no ID, their most recent one.
 * Someone else's report and a report that doesn't exist look the same: undefined.
 */
export async function findVisibleReport(
  db: Client,
  orgId: string,
  userId: string,
  isAdmin: boolean,
  reportId: string | null,
): Promise<ReportRow | undefined> {
  const { rows } = await db.query<ReportRow>(
    `SELECT * FROM sales_reports
      WHERE org_id = $1 AND (started_by = $2 OR $3::boolean)
        AND ($4::uuid IS NULL OR report_id = $4::uuid)
        AND ($4::uuid IS NOT NULL OR started_by = $2)
      ORDER BY created_at DESC LIMIT 1`,
    [orgId, userId, isAdmin, reportId],
  );
  return rows[0];
}

/** A report this user started, for its task. Anyone else's looks like one that doesn't exist: undefined. */
export async function findOwnReport(db: Client, orgId: string, userId: string, reportId: string): Promise<ReportRow | undefined> {
  const { rows } = await db.query<ReportRow>(
    "SELECT * FROM sales_reports WHERE org_id = $1 AND started_by = $2 AND report_id = $3",
    [orgId, userId, reportId],
  );
  return rows[0];
}
