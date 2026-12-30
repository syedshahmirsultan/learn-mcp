import { useWidget } from "../shared/use-widget";
import { Chart, Part } from "../parts";
import { count, money } from "../shared/format";

// What get_sales_summary returns as structuredContent (src/tools/get-sales-summary.ts).
type Cell = string | number | null;
interface Summary {
  groupBy: "month" | "product" | "customer";
  from: string | null;
  to: string | null;
  total: { orders: number; revenue: number };
  groups: number;
  rows: Record<string, Cell>[];
}

/**
 * get_sales_summary's rows as one Chart (widgets/parts): months as a trend,
 * products and customers as a ranking.
 */
export function SalesChart() {
  const { result, toolError, error } = useWidget<unknown, Summary>("SalesChart");

  if (error || toolError || !result) {
    return <Part kind="chart" error={error ? `Couldn't connect to the chat: ${error.message}` : toolError} loading="Loading sales…" />;
  }
  if (result.rows.length === 0) return <Part kind="chart" empty="No sales in this date range." />;

  const bars = result.rows.map((row) => ({
    label: String(row[result.groupBy] ?? "—"),
    value: Number(row.revenue ?? 0),
    detail:
      result.groupBy === "product"
        ? `${count.format(Number(row.units ?? 0))} units · ${row.category ?? ""}`
        : result.groupBy === "customer"
          ? `${count.format(Number(row.orders ?? 0))} orders · ${row.city ?? ""}`
          : `${count.format(Number(row.orders ?? 0))} orders`,
  }));

  return (
    <Chart
      type={result.groupBy === "month" ? "trend" : "ranking"}
      title={`Revenue by ${result.groupBy}`}
      period={result.from || result.to ? `${result.from ?? "start"} to ${result.to ?? "latest"}` : "all dates"}
      note={`${count.format(result.total.orders)} orders, revenue ${money.format(result.total.revenue)}${bars.length < result.groups ? ` · top ${bars.length} of ${result.groups}` : ""}`}
      bars={bars}
    />
  );
}
