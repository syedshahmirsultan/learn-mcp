import type { Client } from "pg";
import { z } from "zod";
import { fromCursor, InventoryError, isDuplicate, noSuch, toCursor } from "./common";

export const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;
export type Day = (typeof DAYS)[number];

export const Supplier = z.object({
  supplier_id: z.number().int(),
  name: z.string(),
  phone: z.string().nullable(),
  visit_day: z.enum(DAYS).nullable().describe("The day they usually come."),
  lead_days: z.number().int().nullable().describe("Days from the order to the delivery."),
  notes: z.string().nullable(),
  active: z.boolean(),
  products: z.number().int().describe("How many of the company's products they sell."),
});
export type Supplier = z.infer<typeof Supplier>;

const SELECT = `
  SELECT s.supplier_id::float8 AS supplier_id, s.name, s.phone, s.visit_day, s.lead_days, s.notes, s.active,
         (SELECT count(*)::int FROM supplier_products sp WHERE sp.org_id = $1 AND sp.supplier_id = s.supplier_id) AS products
    FROM suppliers s`;
const parse = (r: { visit_day: number | null }): Supplier => Supplier.parse({ ...r, visit_day: r.visit_day === null ? null : DAYS[r.visit_day - 1] });

/** One page of suppliers by name. */
export async function readSuppliers(db: Client, orgId: string, filter: { search?: string; includeInactive?: boolean }, limit: number, cursor?: string) {
  const after = fromCursor(cursor, z.tuple([z.string(), z.number()]));
  const where = "s.org_id = $1 AND (s.active OR $2) AND ($3::text IS NULL OR strpos(lower(s.name), lower($3)) > 0)";
  const params = [orgId, filter.includeInactive ?? false, filter.search ?? null];
  const { rows: [{ matching }] } = await db.query<{ matching: number }>(`SELECT count(*)::int AS matching FROM suppliers s WHERE ${where}`, params);
  const { rows } = await db.query(
    `${SELECT} WHERE ${where} AND ($4::text IS NULL OR (lower(s.name), s.supplier_id) > ($4, $5::float8)) ORDER BY lower(s.name), s.supplier_id LIMIT $6`,
    [...params, after?.[0] ?? null, after?.[1] ?? null, limit + 1],
  );
  const suppliers = rows.slice(0, limit).map(parse);
  const last = suppliers.at(-1);
  const place = rows.length > limit && last ? (await db.query<{ n: string }>("SELECT lower($1::text) AS n", [last.name])).rows[0].n : null;
  return { suppliers, matching, nextCursor: place === null ? null : toCursor([place, last!.supplier_id]) };
}

export interface SupplierInput {
  supplier_id?: number;
  name?: string;
  phone?: string;
  visit_day?: Day;
  lead_days?: number;
  notes?: string;
  active?: boolean;
}
const FIELDS = ["name", "phone", "visit_day", "lead_days", "notes", "active"] as const;

/** The supplier this input is about: by ID, otherwise by name. Null: it is a new one. */
export async function findSupplier(db: Client, orgId: string, input: SupplierInput, lock: "" | "FOR UPDATE OF s" = ""): Promise<Supplier | null> {
  const { rows } = await db.query(`${SELECT} WHERE s.org_id = $1 AND ${input.supplier_id === undefined ? "lower(s.name) = lower($2)" : "s.supplier_id = $2::bigint"} ${lock}`, [
    orgId,
    input.supplier_id ?? input.name ?? "",
  ]);
  if (rows[0]) return parse(rows[0]);
  if (input.supplier_id !== undefined) throw noSuch("supplier", [input.supplier_id]);
  if (!input.name) throw new InventoryError("Send supplier_id to change a supplier, or name to add one. Nothing was changed.");
  return null;
}

/** The fields that would really change, with the old value. */
export const supplierChanges = (current: Supplier, input: SupplierInput): { field: (typeof FIELDS)[number]; from: string | number | boolean | null; to: string | number | boolean }[] =>
  // Found by its name: the spelling that is saved stays.
  FIELDS.filter((f) => !(f === "name" && input.supplier_id === undefined) && input[f] !== undefined && input[f] !== current[f]).map((field) => ({ field, from: current[field], to: input[field]! }));

/** Adds a supplier or changes the given fields of one. Managers only: the TOOL checks the role. */
export async function saveSupplier(db: Client, orgId: string, input: SupplierInput): Promise<{ supplier: Supplier; added: boolean }> {
  const current = await findSupplier(db, orgId, input, "FOR UPDATE OF s");
  const next = { ...(current ?? { phone: null, visit_day: null, lead_days: null, notes: null, active: true }), ...withoutUndefined(input), ...(current && input.supplier_id === undefined && { name: current.name }) };
  const values = [orgId, next.name, next.phone, next.visit_day ? DAYS.indexOf(next.visit_day) + 1 : null, next.lead_days, next.notes, next.active];
  try {
    const { rows } = current
      ? await db.query<{ id: number }>(
          `UPDATE suppliers SET name = $2, phone = $3, visit_day = $4, lead_days = $5, notes = $6, active = $7, updated_at = now()
            WHERE org_id = $1 AND supplier_id = $8 RETURNING supplier_id::float8 AS id`,
          [...values, current.supplier_id],
        )
      : await db.query<{ id: number }>(
          `INSERT INTO suppliers (org_id, name, phone, visit_day, lead_days, notes, active) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING supplier_id::float8 AS id`,
          values,
        );
    return { supplier: (await findSupplier(db, orgId, { supplier_id: rows[0].id }))!, added: !current };
  } catch (err) {
    if (isDuplicate(err)) throw new InventoryError("Another supplier of your company already has that name. Nothing was changed. Use list_suppliers with include_inactive to find it.");
    throw err;
  }
}

const withoutUndefined = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as { [K in keyof T]: Exclude<T[K], undefined> };
