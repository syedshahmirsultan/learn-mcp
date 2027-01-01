/**
 * npm run oracle:rows -- <A's company id> <B's company id>
 *
 * Copies the raw rows of the two oracle companies from staging into
 * verification/rows/, for the owner to work out the oracle's answers in a
 * spreadsheet. It adds nothing up and uses none of the server's code, on
 * purpose: an oracle made by the server would only agree with itself.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const companies = process.argv.slice(2);
const url = process.env.MIGRATION_DATABASE_URL;
if (companies.length !== 2 || companies[0] === companies[1] || !url) {
  console.error("Usage: npm run oracle:rows -- <A's company id> <B's company id> (whoami shows them)");
  process.exit(1);
}

const TABLES: Record<string, string> = {
  settings: "SELECT currency, time_zone FROM company_settings WHERE org_id = $1",
  products: "SELECT p.product_id, p.name, p.size, c.name AS category, p.unit, p.reorder_point, p.active FROM products p LEFT JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id WHERE p.org_id = $1 ORDER BY p.product_id",
  suppliers: "SELECT supplier_id, name, phone, visit_day, lead_days, notes, active FROM suppliers WHERE org_id = $1 ORDER BY supplier_id",
  supplier_products: "SELECT supplier_id, product_id, unit_cost, pack_size, preferred FROM supplier_products WHERE org_id = $1 ORDER BY supplier_id, product_id",
  stock_movements: "SELECT movement_id, product_id, quantity, reason, note, po_number, created_at FROM stock_movements WHERE org_id = $1 ORDER BY movement_id",
  purchase_orders: "SELECT po_number, supplier_id, status, expected_on::text, notes, created_at, placed_at, cancelled_at FROM purchase_orders WHERE org_id = $1 ORDER BY po_number",
  purchase_order_lines: "SELECT po_number, line_no, product_id, quantity, unit_cost FROM purchase_order_lines WHERE org_id = $1 ORDER BY po_number, line_no",
};

const cell = (value: unknown) => {
  const text = value === null ? "" : value instanceof Date ? value.toISOString() : String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "verification", "rows");
const db = new pg.Client({ connectionString: url });
await db.connect();
try {
  for (const [i, orgId] of companies.entries()) {
    const to = join(dir, "AB"[i]!);
    await mkdir(to, { recursive: true });
    for (const [name, sql] of Object.entries(TABLES)) {
      const { rows, fields } = await db.query(sql, [orgId]);
      if (name === "products" && !rows.length) throw new Error(`Company ${orgId} has no products on staging. Check the ID, and load a sample first.`);
      await writeFile(join(to, `${name}.csv`), [fields.map((f) => f.name), ...rows.map((r) => fields.map((f) => cell(r[f.name])))].map((r) => r.join(",")).join("\n") + "\n");
      console.log(`${"AB"[i]}  ${name}: ${rows.length} rows`);
    }
  }
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
}
await db.end();
