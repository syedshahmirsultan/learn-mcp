import { z } from "zod";
import { todayUtc } from "../sales/create-order";
import type { CsvRow } from "./csv";

/** A CSV row whose values make sense. The customer and product still have to be looked up. */
export interface ValidRow {
  row: number;
  orderDate: string;
  customerEmail: string;
  product: string;
  quantity: number;
  /** Text, not a number, so Postgres stores exactly what was typed. null: use the list price. */
  unitPrice: string | null;
}

const MAX_QUANTITY = 10_000; // The same limit create_order has.

/** A value from the file inside a message: quoted, and cut short. */
export const quote = (value: string) => JSON.stringify(value.length > 80 ? `${value.slice(0, 80)}...` : value);

/**
 * Turns a row's text into values, or says everything that is wrong with it, so
 * the user can fix the row in one go.
 *
 * It must be at least as strict as the tables. All good rows of a message are
 * saved in one transaction, so a value that only Postgres refuses would take
 * the other 49 rows down with it.
 */
export function validateRow(r: CsvRow): ValidRow | { row: number; reason: string } {
  if (r.problem) return { row: r.row, reason: r.problem };
  const problems: string[] = [];

  if (!z.iso.date().safeParse(r.order_date).success) {
    problems.push(`order_date ${quote(r.order_date)} is not a date written YYYY-MM-DD.`);
  } else if (r.order_date > todayUtc()) {
    problems.push(`order_date ${r.order_date} is in the future.`);
  } else if (r.order_date < "2000-01-01") {
    problems.push(`order_date ${r.order_date} is before 2000-01-01.`);
  }
  if (!r.customer_email) problems.push("customer_email is empty.");
  if (!r.product) problems.push("product is empty.");

  const quantity = /^\d{1,9}$/.test(r.quantity) ? Number(r.quantity) : 0;
  if (quantity < 1 || quantity > MAX_QUANTITY) {
    problems.push(`quantity ${quote(r.quantity)} is not a whole number from 1 to ${MAX_QUANTITY}.`);
  }
  if (r.unit_price && !/^\d{1,8}(\.\d{1,2})?$/.test(r.unit_price)) {
    problems.push(`unit_price ${quote(r.unit_price)} is not a price such as 680 or 680.50 (no currency sign or thousands comma).`);
  }

  if (problems.length) return { row: r.row, reason: problems.join(" ") };
  return { row: r.row, orderDate: r.order_date, customerEmail: r.customer_email, product: r.product, quantity, unitPrice: r.unit_price || null };
}
