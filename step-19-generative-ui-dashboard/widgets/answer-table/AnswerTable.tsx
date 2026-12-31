import { Part, Table, type Column } from "../parts";
import { count, money } from "../shared/format";
import type { SalesRow } from "../shared/sales";
import { useWidget } from "../shared/use-widget";

// What answer_business_question returns (src/tools/answer-business-question.ts).
interface Answer {
  title: string;
  year: number | null;
  rows: SalesRow[];
}

/** The columns that hold money. Every other number is a count, except share_pct. */
const MONEY = new Set(["revenue", "average_order_value", "largest_order", "list_price_now", "lowest_paid", "highest_paid"]);
const SHORT: Record<string, string> = { share_pct: "Share", days_before_latest_order: "Days quiet" };

const header = (key: string) => SHORT[key] ?? key[0].toUpperCase() + key.slice(1).replaceAll("_", " ");
function show(key: string, value: SalesRow[string]): string {
  if (value === null) return key === "last_order" ? "never" : "—";
  if (typeof value === "string") return value;
  return key === "share_pct" ? `${value}%` : MONEY.has(key) ? money.format(value) : count.format(value);
}

/** The answer to one of the fixed business questions. Each has its own columns, so they come from the rows. */
export function AnswerTable() {
  const { result, toolError, error } = useWidget<unknown, Answer>("AnswerTable");
  if (error || toolError || !result) {
    return <Part kind="table" error={error ? `Couldn't connect to the chat: ${error.message}` : toolError} loading="Loading the answer…" />;
  }
  const columns: Column<SalesRow>[] = Object.keys(result.rows[0] ?? {}).map((key) => ({
    header: header(key),
    cell: (row) => show(key, row[key]),
    number: result.rows.some((row) => typeof row[key] === "number"),
    nowrap: key === "last_order",
  }));
  return (
    <Table
      title={result.title}
      period={result.year ? String(result.year) : undefined}
      columns={columns}
      rows={result.rows}
      // Two customers can have the same name.
      rowKey={(_, i) => String(i)}
      empty={result.rows.length ? null : "No results for this question."}
    />
  );
}
