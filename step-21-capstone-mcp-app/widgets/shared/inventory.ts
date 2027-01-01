import { count } from "./format";
import type { Column } from "../parts";

// What the stock and purchasing tools return (src/inventory), as far as a widget uses it.

export interface StockRow {
  product_id: number;
  name: string;
  size: string;
  unit: string;
  on_hand: number;
  last_counted: string | null;
  on_order: number;
  reorder_point: number | null;
  low: boolean;
  supplier: string | null;
}
export interface OrderSummary {
  order_number: string;
  state: string;
  late: boolean;
  supplier: string;
  expected_on: string | null;
  total: number;
}

export const productName = (p: { name: string; size: string }): string => (p.size ? `${p.name}, ${p.size}` : p.name);
/** The plurals we are sure of. Any other unit stays as the company wrote it: it may not be English. */
const PLURALS: Record<string, string> = {
  piece: "pieces", packet: "packets", pack: "packs", bottle: "bottles", box: "boxes", carton: "cartons", bag: "bags", ream: "reams", roll: "rolls", can: "cans", jar: "jars", pair: "pairs",
};
export const quantity = (n: number, unit: string): string => `${count.format(n)} ${n === 1 ? unit : (PLURALS[unit] ?? unit)}`;

/** A day without a time (YYYY-MM-DD), shown as that day everywhere in the world. */
const dayFormat = new Intl.DateTimeFormat(undefined, { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
export const day = (date: string): string => dayFormat.format(new Date(`${date}T00:00:00Z`));

/** How long ago somebody counted: the age matters more than the date. */
export function countedAgo(at: string | null): string {
  if (at === null) return "Never";
  const days = Math.floor((Date.now() - Date.parse(at)) / 86_400_000);
  return days <= 0 ? "Today" : days === 1 ? "Yesterday" : `${days} days ago`;
}

export const STOCK_COLUMNS: Column<StockRow>[] = [
  { header: "Product", cell: productName },
  { header: "On hand", cell: (p) => quantity(p.on_hand, p.unit), number: true },
  { header: "Counted", cell: (p) => countedAgo(p.last_counted), nowrap: true },
  { header: "Reorder at", cell: (p) => (p.reorder_point === null ? "Not set" : count.format(p.reorder_point)), number: true, hide: "phone" },
  { header: "On order", cell: (p) => (p.on_order ? count.format(p.on_order) : ""), number: true, hide: "narrow" },
  { header: "Supplier", cell: (p) => p.supplier ?? "", hide: "narrow" },
  // A word, not a colour alone.
  { header: "Status", cell: (p) => (p.low ? "▼ Low" : p.reorder_point === null ? "" : "OK"), nowrap: true },
];

const STATES: Record<string, string> = { draft: "Draft", placed: "Placed", partly_received: "Partly received", received: "Received", cancelled: "Cancelled" };
export const stateName = (o: { state: string; late: boolean }): string => (STATES[o.state] ?? o.state) + (o.late ? ", late" : "");
