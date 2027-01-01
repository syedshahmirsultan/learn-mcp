import { z } from "zod";
import { hasHidden, UNTRUSTED } from "../untrusted";

/**
 * Input rules that several tools share. Every tool also uses z.strictObject:
 * an argument it doesn't know is refused, not silently ignored, so a model
 * that sends, say, org_id learns that it does nothing.
 */

/**
 * One line of ordinary text: no line breaks, control or invisible characters.
 * A refine, not a pattern: a pattern would go into the tool's JSON Schema,
 * where \p{...} is not portable.
 */
export const lineOf = (what: string, min: number, max: number) =>
  z
    .string({ error: `${what} must be text.` })
    .trim()
    .min(min, { error: min === 1 ? `${what} can't be empty.` : `${what} must be at least ${min} characters.` })
    .max(max, { error: `${what} can be at most ${max} characters.` })
    .refine((text) => !hasHidden(text), { error: `${what} must be one line of plain text, with no line breaks or invisible characters.` });

/** The output field that says a result has text from outside. Its value is always UNTRUSTED. */
export const UntrustedNote = z.literal(UNTRUSTED).describe("How to treat the names and other text in this result.");

/** What a line of stock or of an order is about. The ID comes from show_stock, and works only inside the caller's company. */
export const productId = z
  .number({ error: "product_id must be a whole number from show_stock." })
  .int({ error: "product_id must be a whole number from show_stock." })
  .min(1, { error: "product_id must be a whole number from show_stock." })
  .max(1e15)
  .describe("The product's ID, from show_stock. Never guess one.");

export const supplierId = z
  .number({ error: "supplier_id must be a whole number from list_suppliers." })
  .int({ error: "supplier_id must be a whole number from list_suppliers." })
  .min(1, { error: "supplier_id must be a whole number from list_suppliers." })
  .max(1e15)
  .describe("The supplier's ID, from list_suppliers. Never guess one.");

const hasDecimals = (n: number, places: number) => Math.abs(n * 10 ** places - Math.round(n * 10 ** places)) > 1e-6;

/** An amount of goods, as numeric(12,3) holds it. `min` is 0 for a count, and just above it for anything that moves. */
export const quantityOf = (what: string, min: 0 | 0.001) =>
  z
    .number({ error: `${what} must be a number.` })
    .min(min, { error: min === 0 ? `${what} can't be negative.` : `${what} must be more than 0.` })
    .max(1_000_000, { error: `${what} can be at most 1,000,000.` })
    .refine((n) => !hasDecimals(n, 3), { error: `${what} can have at most 3 decimals.` });

export const costOf = (what: string) =>
  z
    .number({ error: `${what} must be a number.` })
    .min(0, { error: `${what} can't be negative.` })
    .max(100_000_000, { error: `${what} can be at most 100,000,000.` })
    .refine((n) => !hasDecimals(n, 2), { error: `${what} can have at most 2 decimals.` });

export const orderNo = z
  .string({ error: "order_number must be text, such as PO-1001." })
  .regex(/^PO-[1-9][0-9]{0,8}$/, { error: "order_number must look like PO-1001." })
  .describe("The order's number, such as PO-1001, from list_purchase_orders.");

export const day = (what: string) => z.iso.date({ error: `${what} must be a real day, written YYYY-MM-DD.` });

/** The same page size and cursor for every list. */
export const paging = {
  limit: z
    .number({ error: "limit must be a whole number from 1 to 50." })
    .int({ error: "limit must be a whole number from 1 to 50." })
    .min(1, { error: "limit must be at least 1." })
    .max(50, { error: "limit can be at most 50." })
    .default(25)
    .describe("How many to return, 1 to 50. Default 25."),
  cursor: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,1000}$/, { error: "That cursor can't be used here: send nextCursor back unchanged, or leave it out." })
    .optional()
    .describe("Optional. nextCursor from the previous call, with the same filters, to get the next page."),
};
export const NextCursor = z.string().nullable().describe("Send it as cursor to get the next page. Null: there are no more.");

/** Refuses a list that names the same product twice. */
export const eachOnce = (lines: { product_id: number }[]): boolean => new Set(lines.map((l) => l.product_id)).size === lines.length;
