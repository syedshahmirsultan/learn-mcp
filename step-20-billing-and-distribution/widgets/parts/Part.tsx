import type { ReactNode } from "react";
import "./parts.css";

/**
 * The props every part of the library takes, with the same meaning in each, so
 * the dashboard can treat a card, a chart and a table alike.
 *
 * Text is always handed over as plain strings. React escapes them, so a product
 * called "<script>" is shown as that name and never runs.
 */
export interface PartProps {
  /** What this part shows, such as "Revenue by month". */
  title?: string;
  /** The dates it covers, such as "1 Jul to 30 Sep 2026". */
  period?: string;
  /** The currency money is in, such as "PKR". Without one, plain numbers. */
  currency?: string | null;
  /** A short state beside the title, such as "Waiting for approval". */
  badge?: string;
  /** One quiet line under the title. */
  note?: ReactNode;
  /** Why there is nothing to show yet, or at all. At most one is used: error, then loading, then empty. */
  error?: string | null;
  loading?: string | null;
  empty?: string | null;
}

/** Is there something to say instead of the part's content? */
export const hasMessage = ({ error, loading, empty }: PartProps): boolean => Boolean(error || loading || empty);

/** The message of a part that has no content to show: what went wrong, what it waits for, or that there is nothing. */
export function Message({ error, loading, empty }: PartProps) {
  if (error) return <p className="w-error" role="alert">{error}</p>;
  const text = loading || empty;
  return text ? <p className="w-muted" role="status">{text}</p> : null;
}

/** The frame around a part: its title and dates, then its content or its message. */
export function Part({ kind, children, ...props }: PartProps & { kind: string; children?: ReactNode }) {
  const { title, period, badge, note } = props;
  return (
    <section className={`part part-${kind}`} aria-label={title}>
      {title && (
        <h2 className="part-title">
          {title}
          {period && `, ${period}`}
          {badge && <span className="badge">{badge}</span>}
        </h2>
      )}
      {hasMessage(props) ? (
        <Message {...props} />
      ) : (
        <>
          {note && <p className="w-muted part-note">{note}</p>}
          {children}
        </>
      )}
    </section>
  );
}
