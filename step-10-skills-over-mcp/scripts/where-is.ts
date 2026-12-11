/**
 * npm run db:where-is:step-10 -- --org <company id>   (db:where-is for the dev branch)
 *
 * Shows where one company's data really lives: its row in the tenants table
 * (the tier the router will use), then, in EVERY tenant database, how many
 * orders, customers and settings rows that company has there, and its newest
 * order. After you create an order in Claude or ChatGPT, run this: the new
 * order must show up in the company's own database and nowhere else.
 *
 * Read-only, as the owner role (which sees every company), from your machine.
 */
import { parseArgs } from "node:util";
import pg from "pg";
import { describeTarget } from "../db/migrate.ts";
import { ALL, SHARED, ownerUrlFor } from "./tenant-databases.ts";

const { values } = parseArgs({ options: { org: { type: "string" } } });
if (!values.org) {
  console.error("Usage: npm run db:where-is:step-10 -- --org <company id>  (the whoami tool shows it)");
  process.exit(1);
}
const org = values.org;

async function withDb<T>(url: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: url });
  c.on("error", () => {});
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end().catch(() => {});
  }
}

const tenant = await withDb(ownerUrlFor(SHARED)!, (c) =>
  c.query("SELECT tier, db_binding, reason FROM tenants WHERE org_id = $1", [org]).then((r) => r.rows[0]),
);
console.log(`Company ${org}: ${tenant ? `${tenant.tier} tier${tenant.db_binding ? ` on ${tenant.db_binding}` : ""} (${tenant.reason ?? "no reason needed"})` : "no tenants row, so shared tier"}`);

const rows = [];
for (const db of ALL) {
  const url = ownerUrlFor(db);
  if (!url) {
    rows.push({ binding: db.binding, database: "(no owner URL in this env file)" });
    continue;
  }
  rows.push(
    await withDb(url, async (c) => {
      const one = async (sql: string) => (await c.query(sql, [org])).rows[0];
      const counts = await one(
        `SELECT (SELECT count(*)::int FROM orders WHERE org_id = $1) AS orders,
                (SELECT count(*)::int FROM customers WHERE org_id = $1) AS customers,
                (SELECT count(*)::int FROM company_settings WHERE org_id = $1) AS settings`,
      );
      const newest = await one(
        "SELECT order_no, to_char(order_date, 'YYYY-MM-DD') AS date FROM orders WHERE org_id = $1 ORDER BY order_id DESC LIMIT 1",
      );
      return { binding: db.binding, database: describeTarget(url), ...counts, newestOrder: newest ? `${newest.order_no} (${newest.date})` : "-" };
    }),
  );
}
console.table(rows);
