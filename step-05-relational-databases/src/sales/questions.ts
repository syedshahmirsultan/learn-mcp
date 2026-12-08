/**
 * The ten business questions answer_business_question can answer.
 *
 * Each is FIXED SQL that we wrote and reviewed. The model only picks a
 * question by name and may give a year and a limit; those arrive as query
 * parameters ($2, $3), never as SQL text. $1 is always the caller's company,
 * from the verified token, and every table in every query is filtered by it
 * (joins match org_id too), so a question can only ever see one company.
 */

// Only orders in the chosen year, or all years when year is null.
// It compares the date column directly, so the (org_id, order_date) index works.
const inYear = (p: string) =>
  `(${p}::int IS NULL OR (o.order_date >= make_date(${p}::int, 1, 1) AND o.order_date < make_date(${p}::int + 1, 1, 1)))`;

const LINES = `
  FROM orders o
  JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id`;

export interface Question {
  title: string;
  /** Shown to the model in the tool description, so it knows when to pick this one. */
  about: string;
  /** Which optional inputs the query takes, in parameter order after $1 (the company). */
  inputs: ("year" | "limit")[];
  sql: string;
}

export const QUESTIONS = {
  monthly_revenue: {
    title: "Revenue by month",
    about: "orders and revenue for each month",
    inputs: ["year"],
    sql: `
      SELECT to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month,
             count(DISTINCT o.order_id)::int AS orders,
             sum(i.quantity * i.unit_price)::float8 AS revenue
      ${LINES}
      WHERE o.org_id = $1 AND ${inYear("$2")}
      GROUP BY 1 ORDER BY 1`,
  },
  top_products: {
    title: "Top products by revenue",
    about: "best-selling products by revenue, with units sold",
    inputs: ["year", "limit"],
    sql: `
      SELECT p.name AS product, c.name AS category,
             sum(i.quantity)::int AS units,
             sum(i.quantity * i.unit_price)::float8 AS revenue
      ${LINES}
      JOIN products p   ON p.org_id = i.org_id AND p.product_id = i.product_id
      JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
      WHERE o.org_id = $1 AND ${inYear("$2")}
      GROUP BY p.product_id, p.name, c.name
      ORDER BY revenue DESC, product
      LIMIT $3`,
  },
  best_customers: {
    title: "Best customers by revenue",
    about: "customers who spent the most, with their city and number of orders",
    inputs: ["year", "limit"],
    sql: `
      SELECT cu.name AS customer, cu.city,
             count(DISTINCT o.order_id)::int AS orders,
             sum(i.quantity * i.unit_price)::float8 AS revenue
      ${LINES}
      JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
      WHERE o.org_id = $1 AND ${inYear("$2")}
      GROUP BY cu.customer_id, cu.name, cu.city
      ORDER BY revenue DESC, customer
      LIMIT $3`,
  },
  revenue_by_category: {
    title: "Revenue by category",
    about: "revenue and units per product category, with each category's share",
    inputs: ["year"],
    sql: `
      SELECT c.name AS category,
             sum(i.quantity)::int AS units,
             sum(i.quantity * i.unit_price)::float8 AS revenue,
             round(100 * sum(i.quantity * i.unit_price) / sum(sum(i.quantity * i.unit_price)) OVER (), 1)::float8 AS share_pct
      ${LINES}
      JOIN products p   ON p.org_id = i.org_id AND p.product_id = i.product_id
      JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
      WHERE o.org_id = $1 AND ${inYear("$2")}
      GROUP BY c.category_id, c.name
      ORDER BY revenue DESC`,
  },
  revenue_by_city: {
    title: "Revenue by customer city",
    about: "where the money comes from: revenue, customers and orders per city",
    inputs: ["year"],
    sql: `
      SELECT cu.city,
             count(DISTINCT cu.customer_id)::int AS customers,
             count(DISTINCT o.order_id)::int AS orders,
             sum(i.quantity * i.unit_price)::float8 AS revenue
      ${LINES}
      JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
      WHERE o.org_id = $1 AND ${inYear("$2")}
      GROUP BY cu.city
      ORDER BY revenue DESC, cu.city`,
  },
  average_order_value: {
    title: "Average order value",
    about: "number of orders, total revenue, average and largest order",
    inputs: ["year"],
    sql: `
      WITH totals AS (
        SELECT o.order_id, sum(i.quantity * i.unit_price) AS total
        ${LINES}
        WHERE o.org_id = $1 AND ${inYear("$2")}
        GROUP BY o.order_id
      )
      SELECT count(*)::int AS orders,
             coalesce(sum(total), 0)::float8 AS revenue,
             coalesce(round(avg(total), 2), 0)::float8 AS average_order_value,
             coalesce(max(total), 0)::float8 AS largest_order
        FROM totals`,
  },
  repeat_customers: {
    title: "Repeat customers",
    about: "how many customers ordered once versus two or more times",
    inputs: ["year"],
    sql: `
      WITH per_customer AS (
        SELECT o.customer_id, count(*) AS orders
          FROM orders o
         WHERE o.org_id = $1 AND ${inYear("$2")}
         GROUP BY o.customer_id
      )
      SELECT CASE WHEN orders >= 2 THEN 'repeat (2+ orders)' ELSE 'one order' END AS segment,
             count(*)::int AS customers,
             sum(orders)::int AS orders
        FROM per_customer
       GROUP BY 1
       ORDER BY 1 DESC`,
  },
  price_changes: {
    title: "Products whose price changed",
    about: "products sold at more than one price, with today's list price and the prices actually paid",
    inputs: ["year"],
    sql: `
      SELECT p.name AS product,
             p.list_price::float8 AS list_price_now,
             min(i.unit_price)::float8 AS lowest_paid,
             max(i.unit_price)::float8 AS highest_paid,
             count(DISTINCT i.unit_price)::int AS different_prices
      ${LINES}
      JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
      WHERE o.org_id = $1 AND ${inYear("$2")}
      GROUP BY p.product_id, p.name, p.list_price
      HAVING count(DISTINCT i.unit_price) > 1
      ORDER BY p.name`,
  },
  inactive_customers: {
    title: "Customers who stopped ordering",
    about:
      "customers with no order in the 90 days before the company's latest order (or no order at all), longest-quiet first",
    inputs: ["limit"],
    sql: `
      WITH latest AS (SELECT max(order_date) AS day FROM orders WHERE org_id = $1),
           last_orders AS (
             SELECT cu.name, cu.city, max(o.order_date) AS last_order
               FROM customers cu
               LEFT JOIN orders o ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
              WHERE cu.org_id = $1
              GROUP BY cu.customer_id, cu.name, cu.city
           )
      SELECT l.name AS customer, l.city,
             to_char(l.last_order, 'YYYY-MM-DD') AS last_order,
             (latest.day - l.last_order)::int AS days_before_latest_order
        FROM last_orders l, latest
       WHERE l.last_order IS NULL OR l.last_order < latest.day - 90
       ORDER BY l.last_order NULLS FIRST, l.name
       LIMIT $2`,
  },
  slow_products: {
    title: "Slowest-selling products",
    about: "products with the fewest units sold, including products never sold",
    inputs: ["year", "limit"],
    sql: `
      SELECT p.name AS product, c.name AS category,
             coalesce(s.units, 0)::int AS units,
             coalesce(s.revenue, 0)::float8 AS revenue
        FROM products p
        JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
        LEFT JOIN (
          SELECT i.product_id, sum(i.quantity) AS units, sum(i.quantity * i.unit_price) AS revenue
          ${LINES}
          WHERE o.org_id = $1 AND ${inYear("$2")}
          GROUP BY i.product_id
        ) s ON s.product_id = p.product_id
       WHERE p.org_id = $1
       ORDER BY units, product
       LIMIT $3`,
  },
} satisfies Record<string, Question>;

export type QuestionName = keyof typeof QUESTIONS;
export const QUESTION_NAMES = Object.keys(QUESTIONS) as [QuestionName, ...QuestionName[]];
