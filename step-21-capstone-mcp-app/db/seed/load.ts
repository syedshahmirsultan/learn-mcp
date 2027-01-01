import type { Client } from "pg";
import type { Sample } from "./samples";

/**
 * Puts one sample into one company, in one transaction. It only ever adds to
 * an EMPTY company: a company that already has products or suppliers is refused,
 * so it can't mix made-up rows into somebody's real ones.
 *
 * Runs as the OWNER role, from scripts/seed.ts or a test, never in the Worker.
 * The owner may choose created_at, which the server can't.
 */
export async function loadSample(db: Client, orgId: string, userId: string, sample: Sample): Promise<void> {
  await db.query("BEGIN");
  try {
    await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const { rows } = await db.query("SELECT 1 FROM products WHERE org_id = $1 UNION ALL SELECT 1 FROM suppliers WHERE org_id = $1 LIMIT 1", [orgId]);
    if (rows.length) throw new Error("This company already has products or suppliers. A sample is only for an empty company, so nothing was added.");

    const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);
    const day = (n: number) => daysAgo(-n).toISOString().slice(0, 10);
    const insert = async (sql: string, params: unknown[]) => Number(Object.values((await db.query(sql, params)).rows[0] ?? {})[0]);

    await db.query(
      `INSERT INTO company_settings (org_id, currency, time_zone, updated_by) VALUES ($1, $2, $3, $4) ON CONFLICT (org_id) DO NOTHING`,
      [orgId, sample.settings.currency, sample.settings.timeZone, userId],
    );

    const suppliers: number[] = [];
    for (const s of sample.suppliers) {
      suppliers.push(
        await insert("INSERT INTO suppliers (org_id, name, phone, visit_day, lead_days, notes) VALUES ($1, $2, $3, $4, $5, $6) RETURNING supplier_id", [
          orgId, s.name, s.phone, s.visitDay ?? null, s.leadDays ?? null, s.notes ?? null,
        ]),
      );
    }

    const categories = new Map<string, number>();
    for (const name of new Set(sample.products.map((p) => p.category))) {
      categories.set(name, await insert("INSERT INTO categories (org_id, name) VALUES ($1, $2) RETURNING category_id", [orgId, name]));
    }

    const move = (productId: number, quantity: number, reason: string, at: Date, note: string | null = null, po: number | null = null) =>
      db.query(
        "INSERT INTO stock_movements (org_id, product_id, quantity, reason, note, po_number, created_by, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
        [orgId, productId, quantity, reason, note, po, userId, at],
      );

    const products: number[] = [];
    for (const p of sample.products) {
      const id = await insert(
        "INSERT INTO products (org_id, name, size, category_id, unit, reorder_point, code) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING product_id",
        [orgId, p.name, p.size ?? "", categories.get(p.category), p.unit, p.reorderPoint ?? null, p.code ?? null],
      );
      products.push(id);
      await db.query("INSERT INTO supplier_products (org_id, supplier_id, product_id, unit_cost, pack_size, preferred) VALUES ($1, $2, $3, $4, $5, true)", [
        orgId, suppliers[p.supplier], id, p.cost, p.pack ?? 1,
      ]);
      await move(id, p.count, "count", daysAgo(p.countedDaysAgo));
    }

    for (const m of sample.movements) await move(products[m.product], m.reason === "received" ? m.quantity : -m.quantity, m.reason, daysAgo(m.daysAgo), m.note);

    let number = 1000;
    for (const o of sample.orders) {
      number++;
      const at = daysAgo(o.daysAgo);
      const placed = o.status === "placed";
      const cancelled = o.status === "cancelled";
      await db.query(
        `INSERT INTO purchase_orders (org_id, po_number, supplier_id, status, expected_on, notes, created_by, created_at, placed_by, placed_at, cancelled_by, cancelled_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [orgId, number, suppliers[o.supplier], o.status, o.inDays === undefined ? null : day(o.inDays), o.notes ?? null, userId, at, placed ? userId : null, placed ? at : null, cancelled ? userId : null, cancelled ? at : null],
      );
      for (const [i, l] of o.lines.entries()) {
        await db.query("INSERT INTO purchase_order_lines (org_id, po_number, product_id, line_no, quantity, unit_cost) VALUES ($1, $2, $3, $4, $5, $6)", [
          orgId, number, products[l.product], i + 1, l.quantity, sample.products[l.product].cost,
        ]);
        if (l.received) await move(products[l.product], l.received, "received", daysAgo(Math.max(0, o.daysAgo - 1)), null, number);
      }
    }
    await db.query("INSERT INTO purchase_order_counters (org_id, last_number) VALUES ($1, $2)", [orgId, number]);
    await db.query("COMMIT");
  } catch (err) {
    await db.query("ROLLBACK").catch(() => {});
    throw err;
  }
}
