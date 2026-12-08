import type { Client } from "pg";

/**
 * compare_designs: the same question asked of the flat spreadsheet
 * (staging.flat_sales) and of the normalized tables, side by side, so the
 * model can show WHY normalization matters. Fixed SQL only; $1 is always the
 * caller's company.
 */

type Row = Record<string, string | number | null>;

export interface Comparison {
  question: string;
  title: string;
  flat: Row[];
  normalized: Row[];
  differences: Row[];
  anomalies: string[];
}

interface Comparer {
  title: string;
  about: string;
  run: (db: Client, orgId: string) => Promise<Omit<Comparison, "question" | "title">>;
}

export const COMPARISONS = {
  customer_cities: {
    title: "Which city is each customer in?",
    about: "each customer's city in both designs; the flat table can give one customer several cities (update anomaly)",
    async run(db, orgId) {
      const flat = await db.query<Row>(
        `SELECT customer_email AS email, min(customer_name) AS customer,
                string_agg(DISTINCT customer_city, ', ' ORDER BY customer_city) AS cities,
                count(DISTINCT customer_city)::int AS city_count
           FROM staging.flat_sales WHERE org_id = $1
          GROUP BY customer_email ORDER BY customer`,
        [orgId],
      );
      const normalized = await db.query<Row>(
        `SELECT email, name AS customer, city FROM customers WHERE org_id = $1 ORDER BY name`,
        [orgId],
      );
      const cityOf = new Map(normalized.rows.map((r) => [r.email, r.city]));
      const differences = flat.rows
        .filter((r) => Number(r.city_count) > 1)
        .map((r) => ({ customer: r.customer, flat_cities: r.cities, normalized_city: cityOf.get(r.email) ?? null }));
      return {
        flat: flat.rows,
        normalized: normalized.rows,
        differences,
        anomalies: differences.length
          ? [
              `Update anomaly: in the flat table ${differences.length} customer(s) have more than one city, because the city is copied onto every order line and only some copies were changed. The customers table stores each city once, so there is exactly one answer.`,
            ]
          : ["No customer has conflicting cities in the flat table right now, but nothing in its design prevents it."],
      };
    },
  },
  product_revenue: {
    title: "Revenue per product",
    about:
      "revenue per product computed from each design; the flat table's multi-product cells can't be summed with plain SQL, so its totals come out short (1NF)",
    async run(db, orgId) {
      // The straightforward flat query: cast the text columns and SUM. A cell
      // holding a list ('1250.00, 960.00') can't be cast to a number, so it
      // has to be left out; that is what 1NF prevents.
      const flat = await db.query<Row>(
        `SELECT product_name AS product, sum(unit_price::numeric * quantity::int)::float8 AS revenue
           FROM staging.flat_sales
          WHERE org_id = $1 AND product_name NOT LIKE '%,%'
          GROUP BY product_name ORDER BY product_name`,
        [orgId],
      );
      const skipped = await db.query<{ rows: number; products: string | null }>(
        `SELECT count(*)::int AS rows, string_agg(product_name, ' | ') AS products
           FROM staging.flat_sales WHERE org_id = $1 AND product_name LIKE '%,%'`,
        [orgId],
      );
      const normalized = await db.query<Row>(
        `SELECT p.name AS product, coalesce(sum(i.quantity * i.unit_price), 0)::float8 AS revenue
           FROM products p
           LEFT JOIN order_items i ON i.org_id = p.org_id AND i.product_id = p.product_id
          WHERE p.org_id = $1
          GROUP BY p.product_id, p.name ORDER BY p.name`,
        [orgId],
      );
      const flatRevenue = new Map(flat.rows.map((r) => [r.product, Number(r.revenue)]));
      const differences = normalized.rows
        .map((r) => {
          const f = flatRevenue.get(r.product) ?? 0;
          return { product: r.product, flat_revenue: f, normalized_revenue: Number(r.revenue), missing_from_flat: Math.round((Number(r.revenue) - f) * 100) / 100 };
        })
        .filter((d) => d.missing_from_flat !== 0);
      const missing = differences.reduce((sum, d) => sum + d.missing_from_flat, 0);
      const { rows: listRows } = skipped.rows[0];
      return {
        flat: flat.rows,
        normalized: normalized.rows,
        differences,
        anomalies: listRows
          ? [
              `1NF violation: ${listRows} flat row(s) hold several products in one cell, so their prices and quantities are text lists that SUM can't read. Leaving them out undercounts ${differences.length} product(s) by ${missing.toFixed(2)} in total.`,
              "In the normalized design every order line is its own order_items row with a numeric price and quantity, so the totals are complete.",
            ]
          : ["The flat table has no multi-product cells right now, so both designs agree."],
      };
    },
  },
  customer_count: {
    title: "How many customers do we have?",
    about:
      "customer counts from each design; counting flat rows by name, by email or by full record gives different answers, the customers table gives one",
    async run(db, orgId) {
      const flat = await db.query<Row>(
        `SELECT count(DISTINCT customer_name)::int AS by_name,
                count(DISTINCT customer_email)::int AS by_email,
                count(DISTINCT (customer_name, customer_email, customer_city))::int AS by_name_email_and_city
           FROM staging.flat_sales WHERE org_id = $1`,
        [orgId],
      );
      const normalized = await db.query<Row>(`SELECT count(*)::int AS customers FROM customers WHERE org_id = $1`, [orgId]);
      const f = flat.rows[0];
      const n = Number(normalized.rows[0].customers);
      const differences = Object.entries(f)
        .filter(([, v]) => Number(v) !== n)
        .map(([way, v]) => ({ flat_count_method: way, flat_count: v, normalized_count: n }));
      return {
        flat: flat.rows,
        normalized: normalized.rows,
        differences,
        anomalies: differences.length
          ? [
              "The flat table has no customer key, so 'a customer' depends on which columns you count: the same person with two cities looks like two customers.",
              "The customers table has one row per customer, with UNIQUE (org_id, email), so the count is unambiguous.",
            ]
          : ["All counting methods agree right now, but only the customers table guarantees it."],
      };
    },
  },
} satisfies Record<string, Comparer>;

export type ComparisonName = keyof typeof COMPARISONS;
export const COMPARISON_NAMES = Object.keys(COMPARISONS) as [ComparisonName, ...ComparisonName[]];
