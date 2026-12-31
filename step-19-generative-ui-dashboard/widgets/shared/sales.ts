import type { Bar, Column } from "../parts";
import { count, money } from "./format";

// What the sales tools return, and how the widgets show it: in one place, so
// that the dashboard, the chart and the table never show it differently.

export type Grouping = "month" | "product" | "customer";
export type SalesRow = Record<string, string | number | null>;

export interface Order {
  order_no: string;
  order_date: string;
  customer: string;
  city: string;
  products: string;
  lines: number;
  units: number;
  total: number;
}

const orders = (row: SalesRow) => `${count.format(Number(row.orders ?? 0))} orders`;
const DETAIL: Record<Grouping, (row: SalesRow) => string> = {
  month: orders,
  product: (row) => `${count.format(Number(row.units ?? 0))} units · ${row.category ?? ""}`,
  customer: (row) => `${orders(row)} · ${row.city ?? ""}`,
};

export const salesBars = (by: Grouping, rows: SalesRow[]): Bar[] =>
  rows.map((row) => ({ label: String(row[by] ?? "—"), value: Number(row.revenue ?? 0), detail: DETAIL[by](row) }));

export const ORDER_COLUMNS: Column<Order>[] = [
  { header: "Date", cell: (o) => o.order_date, nowrap: true },
  { header: "Order", cell: (o) => o.order_no, nowrap: true },
  { header: "Customer", cell: (o) => o.customer },
  { header: "City", cell: (o) => o.city, hide: "narrow" },
  { header: "Products", cell: (o) => o.products, hide: "narrow", fill: true },
  { header: "Units", cell: (o) => count.format(o.units), number: true, hide: "phone" },
  { header: "Total", cell: (o) => money.format(o.total), number: true },
];
