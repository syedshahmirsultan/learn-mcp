import type { Client } from "pg";
import { InventoryError, isDuplicate, missing, noSuch } from "./common";

/** Adding and changing products, up to 50 at once: a whole page of a paper register. */

export interface ProductInput {
  product_id?: number;
  name?: string;
  size?: string;
  category?: string;
  unit?: string;
  reorder_point?: number;
  code?: string;
  active?: boolean;
  supplier_id?: number;
  unit_cost?: number;
  pack_size?: number;
  make_preferred?: boolean;
}

interface Saved {
  product_id: number;
  name: string;
  size: string;
  category: string | null;
  unit: string;
  reorder_point: number | null;
  code: string | null;
  active: boolean;
}
interface Link {
  supplier_id: number;
  product_id: number;
  unit_cost: number | null;
  pack_size: number;
  preferred: boolean;
}

/** What one line of the input would do. */
export interface PlannedProduct {
  /** From 0, as in the input. */
  index: number;
  existing: Saved | null;
  next: Omit<Saved, "product_id">;
  link: Omit<Link, "product_id"> | null;
  /** Only what would overwrite something, in words. Empty for a new product or an unchanged one. */
  overwrites: { what: string; from: string; to: string }[];
  /** Is there anything to save? */
  changed: boolean;
}

const keyOf = (name: string, size: string) => JSON.stringify([name.toLowerCase(), size.toLowerCase()]);
const show = (v: string | number | boolean | null) => (v === null || v === "" ? "none" : v === true ? "yes" : v === false ? "no" : String(v));
const FIELDS = { name: "name", size: "size", category: "category", unit: "unit", reorder_point: "reorder point", code: "code", active: "active" } as const;

/**
 * Compares the input with what is saved, and changes nothing. A line is for the
 * product with its product_id, or else with its name and size, or else a new one.
 * saveProducts runs the same plan again, with the rows locked.
 */
export async function planProducts(db: Client, orgId: string, lines: ProductInput[], lock: "" | "FOR UPDATE OF p" = ""): Promise<PlannedProduct[]> {
  const ids = lines.flatMap((l) => l.product_id ?? []);
  const names = lines.filter((l) => l.product_id === undefined).map((l) => ({ name: l.name ?? "", size: l.size ?? "" }));
  const { rows: saved } = await db.query<Saved>(
    `SELECT p.product_id::float8 AS product_id, p.name, p.size, c.name AS category, p.unit, p.reorder_point::float8 AS reorder_point, p.code, p.active
       FROM products p LEFT JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
      WHERE p.org_id = $1
        AND (p.product_id = ANY($2::bigint[])
             OR (lower(p.name), lower(p.size)) IN (SELECT lower(x.name), lower(x.size) FROM jsonb_to_recordset($3::jsonb) AS x(name text, size text)))
      ORDER BY p.product_id ${lock}`,
    [orgId, ids, JSON.stringify(names)],
  );
  const byId = new Map(saved.map((p) => [p.product_id, p]));
  const byName = new Map(saved.map((p) => [keyOf(p.name, p.size), p]));
  const unknown = missing(ids, byId.keys());
  if (unknown.length) throw noSuch("product", unknown);

  const supplierIds = lines.flatMap((l) => l.supplier_id ?? []);
  const { rows: suppliers } = await db.query<{ id: number }>("SELECT supplier_id::float8 AS id FROM suppliers WHERE org_id = $1 AND supplier_id = ANY($2::bigint[])", [orgId, supplierIds]);
  const unknownSuppliers = missing(supplierIds, suppliers.map((s) => s.id));
  if (unknownSuppliers.length) throw noSuch("supplier", unknownSuppliers);
  const { rows: links } = await db.query<Link>(
    `SELECT supplier_id::float8 AS supplier_id, product_id::float8 AS product_id, unit_cost::float8 AS unit_cost, pack_size, preferred
       FROM supplier_products WHERE org_id = $1 AND product_id = ANY($2::bigint[])`,
    [orgId, saved.map((p) => p.product_id)],
  );

  const used = new Set<string | number>();
  return lines.map((line, index) => {
    const at = `products[${index}]`;
    const existing = line.product_id === undefined ? (byName.get(keyOf(line.name ?? "", line.size ?? "")) ?? null) : byId.get(line.product_id)!;
    if (!existing && (!line.name || !line.unit)) {
      throw new InventoryError(`${at} is not a product of your company yet, so it needs a name and a unit (such as piece, packet or kg). To change a product, send its product_id. Nothing was changed.`);
    }
    const same = existing ? existing.product_id : keyOf(line.name!, line.size ?? "");
    if (used.has(same)) throw new InventoryError(`${at} is the same product as an earlier line. Send each product once. Nothing was changed.`);
    used.add(same);

    const was = existing ?? { name: line.name!, size: "", category: null, unit: line.unit!, reorder_point: null, code: null, active: true };
    const next = {
      // Found by its name: the spelling that is saved stays.
      name: line.product_id === undefined ? was.name : (line.name ?? was.name),
      size: line.product_id === undefined && existing ? was.size : (line.size ?? was.size),
      category: line.category?.toLowerCase() === was.category?.toLowerCase() ? was.category : (line.category ?? was.category),
      unit: line.unit ?? was.unit,
      reorder_point: line.reorder_point ?? was.reorder_point,
      code: line.code ?? was.code,
      active: line.active ?? was.active,
    };
    const overwrites: PlannedProduct["overwrites"] = [];
    let changed = !existing;
    if (existing) {
      for (const f of Object.keys(FIELDS) as (keyof typeof FIELDS)[]) {
        if (next[f] === existing[f]) continue;
        changed = true;
        overwrites.push({ what: FIELDS[f], from: show(existing[f]), to: show(next[f]) });
      }
    }

    let link: PlannedProduct["link"] = null;
    if (line.supplier_id !== undefined) {
      const mine = existing ? links.filter((l) => l.product_id === existing.product_id) : [];
      const old = mine.find((l) => l.supplier_id === line.supplier_id);
      const preferredNow = mine.find((l) => l.preferred);
      link = {
        supplier_id: line.supplier_id,
        unit_cost: line.unit_cost ?? old?.unit_cost ?? null,
        pack_size: line.pack_size ?? old?.pack_size ?? 1,
        // The first supplier of a product is the preferred one.
        preferred: old?.preferred || line.make_preferred === true || !preferredNow,
      };
      if (old && old.unit_cost !== link.unit_cost) overwrites.push({ what: `cost from supplier ${line.supplier_id}`, from: show(old.unit_cost), to: show(link.unit_cost) });
      if (old && old.pack_size !== link.pack_size) overwrites.push({ what: `pack size from supplier ${line.supplier_id}`, from: show(old.pack_size), to: show(link.pack_size) });
      if (link.preferred && preferredNow && preferredNow.supplier_id !== line.supplier_id) {
        overwrites.push({ what: "preferred supplier", from: `supplier ${preferredNow.supplier_id}`, to: `supplier ${line.supplier_id}` });
      }
      if (!old || old.unit_cost !== link.unit_cost || old.pack_size !== link.pack_size || old.preferred !== link.preferred) changed = true;
    }
    return { index, existing, next, link, overwrites, changed };
  });
}

export type SavedProduct = { product_id: number; name: string; size: string; result: "added" | "changed" | "unchanged" };

/** Saves all of the lines or none. Managers only: the TOOL checks the role. */
export async function saveProducts(db: Client, orgId: string, lines: ProductInput[]): Promise<SavedProduct[]> {
  const plan = await planProducts(db, orgId, lines, "FOR UPDATE OF p");
  const todo = plan.filter((p) => p.changed);
  try {
    // Categories are made as they are needed.
    await db.query(
      "INSERT INTO categories (org_id, name) SELECT DISTINCT ON (lower(n)) $1, n FROM unnest($2::text[]) AS n ON CONFLICT DO NOTHING",
      [orgId, todo.flatMap((p) => p.next.category ?? [])],
    );
    const ids = new Map(plan.flatMap((p) => (p.existing ? [[p.index, p.existing.product_id] as const] : [])));
    const columns = "x(product_id bigint, name text, size text, category text, unit text, reorder_point numeric, code text, active boolean)";
    const json = (items: PlannedProduct[]) => JSON.stringify(items.map((p) => ({ product_id: p.existing?.product_id, ...p.next })));

    await db.query(
      `UPDATE products p
          SET name = x.name, size = x.size, category_id = c.category_id, unit = x.unit, reorder_point = x.reorder_point, code = x.code, active = x.active, updated_at = now()
         FROM jsonb_to_recordset($2::jsonb) AS ${columns}
         LEFT JOIN categories c ON c.org_id = $1 AND lower(c.name) = lower(x.category)
        WHERE p.org_id = $1 AND p.product_id = x.product_id`,
      [orgId, json(todo.filter((p) => p.existing))],
    );
    const added = todo.filter((p) => !p.existing);
    const { rows } = await db.query<{ id: number; name: string; size: string }>(
      `INSERT INTO products (org_id, name, size, category_id, unit, reorder_point, code, active)
       SELECT $1, x.name, x.size, c.category_id, x.unit, x.reorder_point, x.code, x.active
         FROM jsonb_to_recordset($2::jsonb) AS ${columns}
         LEFT JOIN categories c ON c.org_id = $1 AND lower(c.name) = lower(x.category)
       RETURNING product_id::float8 AS id, name, size`,
      [orgId, json(added)],
    );
    for (const p of added) ids.set(p.index, rows.find((r) => r.name === p.next.name && r.size === p.next.size)!.id);

    const links = todo.flatMap((p) => (p.link ? [{ product_id: ids.get(p.index)!, ...p.link }] : []));
    // First take "preferred" from the old supplier: a product can have one only.
    await db.query(
      `UPDATE supplier_products sp SET preferred = false
         FROM jsonb_to_recordset($2::jsonb) AS x(product_id bigint, supplier_id bigint, preferred boolean)
        WHERE sp.org_id = $1 AND sp.product_id = x.product_id AND x.preferred AND sp.preferred AND sp.supplier_id <> x.supplier_id`,
      [orgId, JSON.stringify(links)],
    );
    await db.query(
      `INSERT INTO supplier_products (org_id, supplier_id, product_id, unit_cost, pack_size, preferred)
       SELECT $1, x.supplier_id, x.product_id, x.unit_cost, x.pack_size, x.preferred
         FROM jsonb_to_recordset($2::jsonb) AS x(supplier_id bigint, product_id bigint, unit_cost numeric, pack_size integer, preferred boolean)
       ON CONFLICT (org_id, supplier_id, product_id) DO UPDATE
         SET unit_cost = EXCLUDED.unit_cost, pack_size = EXCLUDED.pack_size, preferred = EXCLUDED.preferred`,
      [orgId, JSON.stringify(links)],
    );
    return plan.map((p) => ({ product_id: ids.get(p.index)!, name: p.next.name, size: p.next.size, result: !p.existing ? "added" : p.changed ? "changed" : "unchanged" }));
  } catch (err) {
    if (isDuplicate(err)) throw new InventoryError("Another product of your company already has one of these codes, or the same name and size. Nothing was changed. Use show_stock to find it.");
    throw err;
  }
}
