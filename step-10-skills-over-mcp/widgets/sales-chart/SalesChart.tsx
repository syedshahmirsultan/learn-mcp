import { useWidget } from "../shared/use-widget";
import { compact, count, money } from "../shared/format";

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
 * A bar chart of get_sales_summary's rows, drawn as plain SVG (no chart
 * library, so the widget stays small). Months read left to right as a trend;
 * products and customers are a ranking, so they lie on their side with room
 * for long names. Colours come from the host's theme.
 */
export function SalesChart() {
  const { result, toolError, error } = useWidget<unknown, Summary>("SalesChart");

  if (error) return <p className="w-error">Couldn't connect to the chat: {error.message}</p>;
  if (toolError) return <p className="w-error">{toolError}</p>;
  if (!result) return <p className="w-muted">Loading sales…</p>;
  if (result.rows.length === 0) return <p className="w-muted">No sales in this date range.</p>;

  const bars = result.rows.map((row) => ({
    label: String(row[result.groupBy] ?? "—"),
    revenue: Number(row.revenue ?? 0),
    detail:
      result.groupBy === "product"
        ? `${count.format(Number(row.units ?? 0))} units · ${row.category ?? ""}`
        : result.groupBy === "customer"
          ? `${count.format(Number(row.orders ?? 0))} orders · ${row.city ?? ""}`
          : `${count.format(Number(row.orders ?? 0))} orders`,
  }));
  const max = Math.max(...bars.map((b) => b.revenue), 1);
  const period = result.from || result.to ? `${result.from ?? "start"} to ${result.to ?? "latest"}` : "all dates";

  return (
    <div className="chart">
      <p className="chart-title">
        Revenue by {result.groupBy}, {period}
      </p>
      <p className="w-muted chart-sub">
        {count.format(result.total.orders)} orders, revenue {money.format(result.total.revenue)}
        {bars.length < result.groups ? ` · top ${bars.length} of ${result.groups}` : ""}
      </p>
      {result.groupBy === "month" ? <Columns bars={bars} max={max} /> : <Rows bars={bars} max={max} />}
    </div>
  );
}

interface Bar {
  label: string;
  revenue: number;
  detail: string;
}

/** Months: vertical columns in calendar order. */
function Columns({ bars, max }: { bars: Bar[]; max: number }) {
  const W = 640, H = 220, top = 18, bottom = 34;
  const slot = W / bars.length;
  const width = Math.max(4, slot * 0.7);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Revenue by month" className="chart-svg">
      <line x1={0} x2={W} y1={H - bottom} y2={H - bottom} className="axis" />
      {bars.map((b, i) => {
        const h = ((H - top - bottom) * b.revenue) / max;
        const x = i * slot + (slot - width) / 2;
        return (
          <g key={b.label}>
            <title>{`${b.label}: ${money.format(b.revenue)} (${b.detail})`}</title>
            <rect x={x} y={H - bottom - h} width={width} height={h} rx={3} className="bar" />
            {bars.length <= 16 && (
              <text x={x + width / 2} y={H - bottom - h - 4} className="value" textAnchor="middle">
                {compact.format(b.revenue)}
              </text>
            )}
            <text x={x + width / 2} y={H - bottom + 16} className="label" textAnchor="middle">
              {bars.length > 16 && i % 2 ? "" : b.label.slice(2)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

/** Products and customers: a ranking, highest first, as horizontal bars. */
function Rows({ bars, max }: { bars: Bar[]; max: number }) {
  return (
    <ol className="rank">
      {bars.map((b) => (
        <li key={b.label} title={b.detail}>
          <span className="rank-label">{b.label}</span>
          <span className="rank-track">
            <span className="rank-bar" style={{ width: `${Math.max(1, (100 * b.revenue) / max)}%` }} />
          </span>
          <span className="rank-value">{money.format(b.revenue)}</span>
        </li>
      ))}
    </ol>
  );
}
