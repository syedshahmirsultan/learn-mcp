import type { ReactNode } from "react";
import { Part, type PartProps } from "./Part";

export interface Column<Row> {
  header: string;
  cell: (row: Row) => string;
  /** Numbers line up on the right. */
  number?: boolean;
  /** Never broken over two lines: dates, order numbers. */
  nowrap?: boolean;
  /** Takes the width that is left, and shortens its text. At most one column. */
  fill?: boolean;
  /** Left out first when there is little room: below 640 px (narrow) or 460 px (phone). */
  hide?: "narrow" | "phone";
}
export interface TableProps<Row> extends PartProps {
  columns: Column<Row>[];
  rows: Row[];
  rowKey: (row: Row, index: number) => string;
  /** More rows to get: the button's action. Left out when these are all. */
  onMore?: () => void;
  loadingMore?: boolean;
  /** Why the last "Load more" failed. The rows stay. */
  moreError?: string | null;
}

/** Rows to read or look up. A long table scrolls inside itself. */
export function Table<Row>({ columns, rows, rowKey, onMore, loadingMore, moreError, ...props }: TableProps<Row>) {
  const className = (c: Column<Row>) => [c.number && "num", c.nowrap && "nowrap", c.fill && "fill", c.hide && `hide-${c.hide}`].filter(Boolean).join(" ") || undefined;
  const heading = (c: Column<Row>) => [c.number && "num", c.hide && `hide-${c.hide}`].filter(Boolean).join(" ") || undefined;
  return (
    <Part kind="table" {...props} empty={props.empty ?? (rows.length === 0 ? "Nothing to show." : null)}>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              {columns.map((c) => (
                <th key={c.header} scope="col" className={heading(c)}>
                  {c.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={rowKey(row, i)}>
                {columns.map((c) => (
                  <td key={c.header} className={className(c)} title={c.number || c.nowrap ? undefined : c.cell(row)}>
                    {c.number || c.nowrap || c.fill ? c.cell(row) : <span className="cell">{c.cell(row)}</span>}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {moreError && <p className="w-error">{moreError}</p>}
      {onMore && <More onClick={onMore} loading={loadingMore}>Load more</More>}
    </Part>
  );
}

const More = ({ onClick, loading, children }: { onClick: () => void; loading?: boolean; children: ReactNode }) => (
  <button type="button" onClick={onClick} disabled={loading}>
    {loading ? "Loading…" : children}
  </button>
);
