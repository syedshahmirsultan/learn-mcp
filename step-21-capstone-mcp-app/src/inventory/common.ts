import { z } from "zod";

/**
 * What the query modules in this folder share.
 *
 * EVERY QUERY FUNCTION HERE takes (db, orgId, ...): an open transaction for one
 * company, from forTenant, and that company's ID from the verified token. It
 * never opens a connection or chooses a company itself (ARCHITECTURE.md, rule
 * 4), and it filters by org_id in its own SQL as well, although row-level
 * security does so too. test/query-check.test.ts checks each one.
 */

/**
 * Something the caller can put right: an unknown product, a draft that was
 * placed already. Its message goes to the model as it is, so it says what to do
 * next, and holds no text from the company's records. Thrown inside a
 * transaction, it undoes everything in it.
 */
export class InventoryError extends Error {}

/** The same words for "doesn't exist" and "belongs to another company". */
export const noSuch = (what: "product" | "supplier", ids: number[]): InventoryError =>
  new InventoryError(`Your company has no ${what} ${ids.join(", ")}. Use ${what === "product" ? "show_stock" : "list_suppliers"} to find the right ${what}_id. Nothing was changed.`);

/** Order numbers as people say them: PO-1001. */
export const orderName = (n: number): string => `PO-${n}`;
export const orderNumber = (name: string): number => Number(name.slice(3));
export const noSuchOrder = (n: number): InventoryError =>
  new InventoryError(`Your company has no purchase order ${orderName(n)}. Use list_purchase_orders to see its orders. Nothing was changed.`);

/** A page's place in a sorted list. It grants nothing: the company still comes from the token. */
export const toCursor = (place: (string | number)[]): string => {
  const bytes = new TextEncoder().encode(JSON.stringify(place));
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
};

export function fromCursor<T>(cursor: string | undefined, shape: z.ZodType<T>): T | null {
  if (cursor === undefined) return null;
  try {
    const bytes = Uint8Array.from(atob(cursor.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
    return shape.parse(JSON.parse(new TextDecoder().decode(bytes)));
  } catch {
    throw new InventoryError("That cursor can't be used here. Send nextCursor back exactly as this tool returned it, with the same filters, or leave cursor out to start from the beginning.");
  }
}

/** Ids that are in `wanted` and not in `found`. */
export const missing = (wanted: number[], found: Iterable<number>): number[] => {
  const have = new Set(found);
  return [...new Set(wanted)].filter((id) => !have.has(id));
};

/** Did Postgres refuse a second row with the same unique key? */
export const isDuplicate = (err: unknown): boolean => (err as { code?: unknown } | null)?.code === "23505";

/** Today in the company's own time zone (UTC until it has settings). $1 is always the company. */
export const TODAY = "(now() AT TIME ZONE coalesce((SELECT time_zone FROM company_settings WHERE org_id = $1), 'UTC'))::date";
/** The company's currency, or null before it has settings. */
export const CURRENCY = "(SELECT currency FROM company_settings WHERE org_id = $1)";
