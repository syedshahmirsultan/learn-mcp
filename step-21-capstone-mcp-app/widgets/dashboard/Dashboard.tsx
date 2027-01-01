import { Chart, KpiCard, KpiRow, Part, Table } from "../parts";
import { amount, count } from "../shared/format";
import { ORDER_COLUMNS, salesBars, type Grouping, type Order, type SalesRow } from "../shared/sales";
import { useWidget } from "../shared/use-widget";

// What show_dashboard returns (src/tools/show-dashboard.ts).
interface Range {
  from: string;
  to: string;
  label: string;
}
interface Kpi {
  kind: "kpi";
  metric: string;
  title: string;
  format: "money" | "count" | "percent";
  value: number | null;
  previous: number | null;
  change: number | null;
  message: string | null;
}
interface ChartData {
  kind: "chart";
  by: Grouping;
  from: string;
  to: string;
  groups: number;
  rows: SalesRow[];
  message: string | null;
}
interface TableData {
  kind: "table";
  of: "orders" | "large_orders";
  orders: Order[];
  matching: { orders: number; revenue: number };
  message: string | null;
}
export interface DashboardResult {
  period: Range & { so_far: boolean };
  compared_with: Range | null;
  currency: string | null;
  notes: string[];
  parts: (Kpi | ChartData | TableData)[];
}

/**
 * One screen with several figures. The model chose the parts and the server
 * filled them in; this only decides where they go: cards, then charts, then the
 * table, so a screen looks the same in whatever order the model asked.
 */
export function Dashboard() {
  const { result, toolError, error } = useWidget<unknown, DashboardResult>("Dashboard");
  if (error || toolError || !result) {
    return <Part kind="dashboard" error={error ? `Couldn't connect to the chat: ${error.message}` : toolError} loading="Loading the dashboard…" />;
  }
  const { period, compared_with, currency, notes, parts } = result;
  const only = <K extends DashboardResult["parts"][number]["kind"]>(kind: K) => parts.filter((p): p is Extract<DashboardResult["parts"][number], { kind: K }> => p.kind === kind);
  const cards = only("kpi");

  return (
    <Part kind="dashboard" title="Sales" period={period.label}>
      {notes.map((note) => (
        <p key={note} className="w-muted">
          {note}
        </p>
      ))}
      {cards.length > 0 && (
        <KpiRow>
          {cards.map((k) => (
            <KpiCard
              key={k.metric}
              title={period.so_far ? `${k.title}, so far` : k.title}
              value={k.value ?? undefined}
              empty={k.value === null ? k.message : null}
              format={k.format}
              currency={currency}
              progress={k.metric === "target_progress" && k.value !== null ? k.value : undefined}
              change={k.previous !== null && compared_with ? { percent: k.change, against: compared_with.label } : undefined}
              note={k.message}
            />
          ))}
        </KpiRow>
      )}
      {only("chart").map((c) => (
        <Chart
          key={c.by}
          type={c.by === "month" ? "trend" : "ranking"}
          title={`Revenue by ${c.by}`}
          note={c.by === "month" ? undefined : c.rows.length < c.groups ? `top ${c.rows.length} of ${c.groups}` : undefined}
          currency={currency}
          bars={salesBars(c.by, c.rows)}
          empty={c.message}
        />
      ))}
      {only("table").map((t) => (
        <Table
          key={t.of}
          title={t.of === "orders" ? "Orders" : "Large orders"}
          note={`${count.format(t.matching.orders)} in all, ${amount(t.matching.revenue, currency)} · showing ${count.format(t.orders.length)}, newest first`}
          columns={ORDER_COLUMNS}
          rows={t.orders}
          rowKey={(o) => o.order_no}
          empty={t.message}
        />
      ))}
    </Part>
  );
}
