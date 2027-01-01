/**
 * When to pick each part of the widget library (widgets/parts), written for the
 * MODEL. It never sees the widgets' code, only what this server tells it, so
 * this is the one place where the choice is described. Every description of a
 * widget starts with the line of the part it is made of.
 *
 * Each line says what the part answers, then which part to take instead.
 */
export const PART_CHOICE = {
  kpi: "KPI card: ONE figure and how it changed. For 'how much', 'how many' and 'are we on target'. For several months, products or customers side by side use a chart.",
  chart: "Chart: COMPARES one figure across months (a trend) or across products or customers (a ranking). For 'how is it going' and 'what sells best'. For a single figure use a KPI card, for separate orders a table.",
  table: "Table: SEPARATE RECORDS to read or look up, one per row. For 'which orders' and 'show me the orders'. For totals use a KPI card, for a trend or ranking a chart.",
  form: "Form: something for the USER TO FILL IN or check before it is saved. Never for showing results.",
  report: "Report: work that TAKES TIME, with its progress and then its result. For a full yearly report. For a quick answer use a KPI card, a chart or a table.",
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
  dashboard: { title: "Sales dashboard", part: "kpi", shows: "Shows KPI cards, charts and an orders table for one period on one screen. Comes with show_dashboard." },
  "answer-table": { title: "Answer table", part: "table", shows: "Shows the answer to one fixed business question, such as which customers stopped ordering. Comes with answer_business_question." },
  "draft-summary": { title: "Draft order", part: "form", shows: "Shows the user's draft order to check, and calls submit_draft when the user submits it. Comes with view_draft." },
  "import-status": { title: "Import status", part: "report", shows: "Shows how far an import of past orders is, and which rows failed and why. Comes with get_import_status." },
  "plan-usage": { title: "Plan and usage", part: "kpi", shows: "Shows the company's plan and how much of this month's limits is used. Comes with get_my_plan." },
  "orders-table": { title: "Orders table", part: "table", shows: "Shows individual orders (date, customer, products, total) with Load more. Comes with list_orders." },
  "sales-chart": { title: "Sales chart", part: "chart", shows: "Shows revenue by month, product or customer. Comes with get_sales_summary." },
  "order-form": { title: "Order form", part: "form", shows: "Takes a new order (customer, products, quantities) and calls create_order when the user submits it. Comes with open_order_form." },
  "task-status": { title: "Report status", part: "report", shows: "Shows a yearly sales report while it is built, then the finished report. Comes with generate_sales_report, start_sales_report and get_report_status." },
};

export const widgetDescription = ({ part, shows }: WidgetText): string => `${shows} ${PART_CHOICE[part]}`;
