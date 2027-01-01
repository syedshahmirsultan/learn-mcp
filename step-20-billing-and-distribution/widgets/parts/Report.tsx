import type { ReactNode } from "react";
import { count } from "../shared/format";
import { Part, type PartProps } from "./Part";

export interface Stage {
  name: string;
  detail?: string;
  /** Known progress inside this stage. Leave it out rather than guess. */
  progress?: { done: number; total: number; label: string };
}
export interface ReportProps extends PartProps {
  /** While it is being built: its real stages, and which one it is on. */
  stages?: { list: Stage[]; current: number };
  /** The finished report, usually other parts. */
  children?: ReactNode;
  /** Under everything: a reason, a hint or a button. */
  foot?: ReactNode;
}

/** Work that takes time: how far it is, then its result. */
export function Report({ stages, children, foot, ...props }: ReportProps) {
  return (
    <Part kind="report" {...props}>
      {stages && <Stages {...stages} />}
      {children}
      {foot}
    </Part>
  );
}

/** The run's real stages, not a guess at a percentage: how long is left isn't known. */
function Stages({ list, current }: { list: Stage[]; current: number }) {
  return (
    <ol className="stages" aria-live="polite">
      {list.map((s, i) => (
        <li key={s.name} className={i < current ? "done" : i === current ? "now" : "later"} aria-current={i === current ? "step" : undefined}>
          <span className="dot" aria-hidden="true">
            {i < current ? "✓" : ""}
          </span>
          <span>
            {s.name}
            {s.detail && <span className="w-muted"> · {s.detail}</span>}
            {s.progress && i === current && (
              <span className="track" role="progressbar" aria-label={s.progress.label} aria-valuemin={0} aria-valuemax={s.progress.total} aria-valuenow={s.progress.done} aria-valuetext={`${count.format(s.progress.done)} of ${count.format(s.progress.total)}`}>
                <span style={{ width: `${(100 * s.progress.done) / Math.max(1, s.progress.total)}%` }} />
              </span>
            )}
          </span>
        </li>
      ))}
    </ol>
  );
}
