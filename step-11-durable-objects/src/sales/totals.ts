/**
 * Sales totals grouped by month, product or customer: the SQL shared by
 * answer_business_question (monthly_revenue, top_products, best_customers)
 * and get_sales_summary. One definition, so the two tools can never disagree
 * about what "revenue" or "units" means.
 *
 * Each grouping is fixed SQL text. Only the WHERE condition differs between
 * the tools (a year, or a date range), and it too is fixed text with $n
 * parameters; no value from the model ever becomes part of the SQL.
 */

/** Every order with its lines. Joins match org_id too, so a line can only meet its own company's order. */
export const LINES = `
  FROM orders o
  JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id`;

/** The value of one line: the price actually paid, times the quantity. */
const LINE_VALUE = "i.quantity * i.unit_price";

export const GROUPINGS = {
  month: {
    select: `to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month,
             count(DISTINCT o.order_id)::int AS orders,
             sum(${LINE_VALUE})::float8 AS revenue`,
    joins: "",
    groupBy: "1",
    // Months read best in calendar order.
    orderBy: "1",
  },
  product: {
    select: `p.name AS product, c.name AS category,
             sum(i.quantity)::int AS units,
             sum(${LINE_VALUE})::float8 AS revenue`,
    joins: `
      JOIN products p   ON p.org_id = i.org_id AND p.product_id = i.product_id
      JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id`,
    groupBy: "p.product_id, p.name, c.name",
    orderBy: "revenue DESC, product",
  },
  customer: {
    select: `cu.name AS customer, cu.city,
             count(DISTINCT o.order_id)::int AS orders,
             sum(${LINE_VALUE})::float8 AS revenue`,
    joins: `
      JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id`,
    groupBy: "cu.customer_id, cu.name, cu.city",
    orderBy: "revenue DESC, customer",
  },
} as const;

export type Grouping = keyof typeof GROUPINGS;
export const GROUPING_NAMES = Object.keys(GROUPINGS) as [Grouping, ...Grouping[]];

/**
 * SQL for totals by `by`, for the caller's company ($1) and `where` (fixed
 * SQL text using later parameters), optionally limited by the parameter
 * `limit` (e.g. "$3").
 */
export function totalsSql(by: Grouping, where: string, limit?: string): string {
  const g = GROUPINGS[by];
  return `
      SELECT ${g.select}
      ${LINES}${g.joins}
      WHERE o.org_id = $1 AND ${where}
      GROUP BY ${g.groupBy}
      ORDER BY ${g.orderBy}${limit ? `\n      LIMIT ${limit}` : ""}`;
}
