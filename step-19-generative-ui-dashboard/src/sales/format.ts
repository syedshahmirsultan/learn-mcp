import { inCell } from "../untrusted";

type Cell = string | number | null;

/**
 * Rows as a small markdown table, so the model (and the user) can read them.
 * The values can be text from outside: each stays inside its own cell.
 */
export function markdownTable(rows: Record<string, Cell>[]): string {
  if (rows.length === 0) return "(no rows)";
  const cols = Object.keys(rows[0]);
  const show = (v: Cell) => (v === null ? "" : typeof v === "number" ? v.toLocaleString("en-US") : inCell(v));
  return [
    `| ${cols.join(" | ")} |`,
    `| ${cols.map(() => "---").join(" | ")} |`,
    ...rows.map((r) => `| ${cols.map((c) => show(r[c])).join(" | ")} |`),
  ].join("\n");
}

export const NO_DATA_HINT =
  "Your company has no sales data yet. An admin can copy the demo data into it with `npm run db:seed-my-company -- --org <company id>` (the whoami tool shows the company id). Tell the user this instead of guessing numbers.";
