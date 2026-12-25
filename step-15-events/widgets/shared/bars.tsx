import "./bars.css";
import { compact, money } from "./format";

/** Bar charts drawn as plain SVG and HTML, shared by SalesChart and TaskStatus. */
export interface Bar {
  label: string;
  revenue: number;
  detail: string;
}

/** Months: vertical columns in calendar order. */
export function Columns({ bars, max }: { bars: Bar[]; max: number }) {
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
export function Rows({ bars, max }: { bars: Bar[]; max: number }) {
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
