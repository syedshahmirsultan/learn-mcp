import { inCell, oneLine } from "../untrusted";
import type { Order } from "./orders";

/** Numbers and names as text. Names come from the company's records, so each one stays on its line or in its cell (src/untrusted.ts). */

export const num = (n: number): string => n.toLocaleString("en-US", { maximumFractionDigits: 3 });
export const money = (n: number, currency: string | null): string => `${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${currency ? ` ${currency}` : " (no currency set)"}`;
export const productName = (p: { name: string; size: string }): string => oneLine(p.size ? `${p.name}, ${p.size}` : p.name, 170);

type Cell = string | number | boolean | null;
/** Rows as a small markdown table. Anything that isn't a number may be text from outside. */
export function table(rows: Record<string, Cell>[]): string {
  if (rows.length === 0) return "(none)";
  const columns = Object.keys(rows[0]);
  const show = (v: Cell) => (v === null ? "" : typeof v === "number" ? num(v) : typeof v === "boolean" ? (v ? "yes" : "no") : inCell(v));
  return [`| ${columns.join(" | ")} |`, `| ${columns.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${columns.map((c) => show(r[c])).join(" | ")} |`)].join("\n");
}

/** One order, to read in the chat and to confirm. */
export function orderText(o: Order): string {
  const facts = [
    `${o.order_number}: ${o.state.replaceAll("_", " ")}${o.late ? ", LATE" : ""}`,
    `Supplier: ${oneLine(o.supplier)}${o.supplier_phone ? `, phone ${oneLine(o.supplier_phone, 40)}` : ""}`,
    `Expected: ${o.expected_on ?? "no day given"}`,
    ...(o.notes ? [`Notes: ${oneLine(o.notes, 500)}`] : []),
  ];
  const items = o.items.map((i) => ({ product_id: i.product_id, product: productName(i), quantity: i.quantity, unit: i.unit, unit_cost: i.unit_cost, received: i.received, outstanding: i.outstanding }));
  const total = `Total: ${money(o.total, o.currency)}${o.lines_without_cost ? `, without ${o.lines_without_cost} ${o.lines_without_cost === 1 ? "line" : "lines"} whose cost isn't known` : ""}`;
  return `${facts.join("\n")}\n\n${table(items)}\n\n${total}`;
}
