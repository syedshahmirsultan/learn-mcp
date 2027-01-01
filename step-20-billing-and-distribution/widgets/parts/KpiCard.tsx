import type { ReactNode } from "react";
import { amount, count, percent } from "../shared/format";
import { hasMessage, Message, type PartProps } from "./Part";

export interface KpiCardProps extends PartProps {
  title: string;
  value?: number;
  /** How to write the value. Money gets the currency, if there is one. */
  format?: "money" | "count" | "percent";
  /** The change against an earlier period. percent is null when that period had nothing to compare with. */
  change?: { percent: number | null; against: string };
  /** A bar under the value, 0 to 1 and more: how much of a target is reached. */
  progress?: number;
}

/**
 * One figure, and how it changed. The change is written in words with an arrow,
 * never by colour alone, and isn't called good or bad: that depends on the figure.
 */
export function KpiCard({ value, format = "count", change, progress, ...props }: KpiCardProps) {
  const { title, period, currency, note } = props;
  return (
    <div className="kpi" role="group" aria-label={title}>
      <p className="kpi-title">{title}</p>
      {hasMessage(props) || value === undefined ? (
        <Message {...props} empty={props.empty ?? "No figure for this period."} />
      ) : (
        <>
          <p className="kpi-value">
            {format === "money" ? amount(value, currency) : format === "percent" ? percent.format(value) : count.format(value)}
          </p>
          {progress !== undefined && (
            <span className="track" role="progressbar" aria-label={title} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.round(100 * progress))}>
              <span style={{ width: `${Math.min(100, Math.max(0, 100 * progress))}%` }} />
            </span>
          )}
          {change && <p className="w-muted kpi-foot">{changeText(change)}</p>}
          {note && <p className="w-muted kpi-foot">{note}</p>}
          {period && <p className="w-muted kpi-foot">{period}</p>}
        </>
      )}
    </div>
  );
}

function changeText({ percent: by, against }: { percent: number | null; against: string }): string {
  if (by === null) return `Nothing to compare with in ${against}`;
  // Rounded first, so that a change too small to show isn't called a rise or a fall.
  const shown = Math.round(by * 1000) / 1000;
  if (shown === 0) return `No change from ${against}`;
  return `${shown > 0 ? "▲ up" : "▼ down"} ${percent.format(Math.abs(shown))} from ${against}`;
}

/** Cards side by side. They wrap onto a new line in a narrow chat. */
export const KpiRow = ({ children }: { children: ReactNode }) => <div className="kpi-row">{children}</div>;
