import { amount, compact } from "../shared/format";
import { Part, type PartProps } from "./Part";

export interface Bar {
  label: string;
  value: number;
  /** How to write the value, such as "18.5 kg". Without it, as an amount. */
  text?: string;
  /** Said when the user points at the bar, such as "12 movements". */
  detail: string;
}
export interface ChartProps extends PartProps {
  /** trend: months from left to right (labels are YYYY-MM). ranking: the highest first, lying down, with room for long names. */
  type: "trend" | "ranking";
  bars: Bar[];
}

/** Bars, drawn as plain SVG and HTML: no chart library, so a widget stays small. */
export function Chart({ type, bars, ...props }: ChartProps) {
  const max = Math.max(...bars.map((b) => b.value), 1);
  const Bars = type === "trend" ? Trend : Ranking;
  return (
    <Part kind="chart" {...props} empty={props.empty ?? (bars.length === 0 ? "Nothing to show for these dates." : null)}>
      <Bars bars={bars} max={max} title={props.title} currency={props.currency} />
    </Part>
  );
}

interface BarsProps {
  bars: Bar[];
  max: number;
  title?: string;
  currency?: string | null;
}

function Trend({ bars, max, title, currency }: BarsProps) {
  const W = 640, H = 220, top = 18, bottom = 34;
  const slot = W / bars.length;
  const width = Math.min(64, Math.max(4, slot * 0.7));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title ?? "Revenue by month"} className="chart-svg">
      <line x1={0} x2={W} y1={H - bottom} y2={H - bottom} className="axis" />
      {bars.map((b, i) => {
        const h = ((H - top - bottom) * b.value) / max;
        const x = i * slot + (slot - width) / 2;
        return (
          <g key={b.label}>
            <title>{`${b.label}: ${amount(b.value, currency)} (${b.detail})`}</title>
            <rect x={x} y={H - bottom - h} width={width} height={h} rx={3} className="bar" />
            {bars.length <= 16 && (
              <text x={x + width / 2} y={H - bottom - h - 4} className="value" textAnchor="middle">
                {compact.format(b.value)}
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

function Ranking({ bars, max, currency }: BarsProps) {
  return (
    <ol className="rank">
      {/* Two customers can have the same name, so the place in the list is part of the key. */}
      {bars.map((b, i) => (
        <li key={`${i} ${b.label}`} title={`${b.label} · ${b.detail}`}>
          <span className="rank-label">{b.label}</span>
          <span className="rank-track">
            <span className="rank-bar" style={{ width: `${b.value > 0 ? Math.max(1, (100 * b.value) / max) : 0}%` }} />
          </span>
          <span className="rank-value">{b.text ?? amount(b.value, currency)}</span>
        </li>
      ))}
    </ol>
  );
}
