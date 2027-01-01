/**
 * When to pick each part of the widget library (widgets/parts), written for the
 * MODEL. It never sees the widgets' code, only what this server tells it, so
 * this is the one place where the choice is described. Every description of a
 * widget starts with what it shows, and ends with the line of its part.
 *
 * Each line says what the part answers, then which part to take instead.
 */
export const PART_CHOICE = {
  kpi: "KPI card: ONE figure and how it changed. For 'how much', 'how many' and 'how is it going'. To compare several things side by side use a chart.",
  chart: "Chart: COMPARES one figure across months (a trend) or across products or suppliers (a ranking). For a single figure use a KPI card, for separate records a table.",
  table: "Table: SEPARATE RECORDS to read or look up, one per row. For 'which ones' and 'show me the list'. For totals use a KPI card, for a trend or ranking a chart.",
  card: "Card: ONE RECORD with its details and what can be done with it. For several records use a table.",
  form: "Form: something for the USER TO FILL IN or check before it is saved. Never for showing results.",
  report: "Report: work that TAKES TIME, with its progress and then its result. For a quick answer use a KPI card, a chart or a table.",
} as const;

export type PartKind = keyof typeof PART_CHOICE;

interface WidgetText {
  title: string;
  part: PartKind;
  /** What this widget shows, and the tools that show it. */
  shows: string;
}

/** Every widget, by its folder in widgets/. */
export const WIDGETS: Record<string, WidgetText> = {
  "stock-table": { title: "Stock table", part: "table", shows: "Shows products with what is on hand, when each was last counted, and which are low. The user can search it, and ask for a reorder. Comes with show_stock." },
  "reorder-form": { title: "Reorder form", part: "form", shows: "Shows suggested quantities for one supplier, with the phone number. The user changes them and saves a draft order; it can't place one. Comes with open_reorder_form." },
  "order-card": { title: "Purchase order", part: "card", shows: "Shows one purchase order with its lines, total and what has come. The user can record a delivery, and a manager can place or cancel it. Comes with show_purchase_order, save_draft_order, receive_delivery, place_purchase_order and cancel_purchase_order." },
  dashboard: { title: "Stockroom dashboard", part: "kpi", shows: "Shows the state of the stockroom on one screen: stock value, low items, counts that are due, open and late orders, and what is used most. Comes with show_dashboard." },
  "plan-usage": { title: "Plan and usage", part: "kpi", shows: "Shows the company's plan and how much of this month's limit is used. Comes with get_my_plan." },
};

export const widgetDescription = ({ part, shows }: WidgetText): string => `${shows} ${PART_CHOICE[part]}`;
