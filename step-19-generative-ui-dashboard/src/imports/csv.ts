/**
 * Reads the CSV text given to bulk_import_orders.
 *
 * It decides only whether this is a file we can import at all: the size, the
 * header and the quoting. A bad VALUE (an unknown product, a wrong date) does
 * not stop the file: the queue consumer checks each row, so one bad row fails
 * alone, with a reason, and the good ones are still imported.
 */

export const MAX_BYTES = 50_000;
export const MAX_ROWS = 500;

export const REQUIRED_COLUMNS = ["order_date", "customer_email", "product", "quantity"] as const;
export const OPTIONAL_COLUMNS = ["unit_price"] as const;
type Column = (typeof REQUIRED_COLUMNS)[number] | (typeof OPTIONAL_COLUMNS)[number];
const COLUMNS: readonly string[] = [...REQUIRED_COLUMNS, ...OPTIONAL_COLUMNS];

/**
 * One row of the file, its values still plain text, exactly as typed.
 * `row` is the row number a spreadsheet shows (the header is row 1), so
 * "row 7 failed" points the user at the right line.
 */
export interface CsvRow {
  row: number;
  order_date: string;
  customer_email: string;
  product: string;
  quantity: string;
  unit_price?: string;
  /** Set when the row doesn't have one value per column, so its values can't be trusted. */
  problem?: string;
}

/** A problem with the file as a whole. Nothing is imported; the message says what to fix. */
export class CsvError extends Error {}

export function parseOrdersCsv(csv: string): CsvRow[] {
  const bytes = new TextEncoder().encode(csv).length;
  if (bytes > MAX_BYTES) {
    throw new CsvError(`The CSV is ${bytes.toLocaleString("en-US")} bytes; the limit is ${MAX_BYTES.toLocaleString("en-US")}. Split it into smaller files, each with the header row, and import them one by one.`);
  }
  // Besides tabs and line breaks, control characters have no place in a CSV,
  // and Postgres can't store some of them.
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(csv)) {
    throw new CsvError("The CSV contains control characters, so it may not be a text file. Export it again as CSV (UTF-8).");
  }

  const records = splitRecords(csv.replace(/^﻿/, "")); // Excel starts UTF-8 files with this invisible mark.
  const headerAt = records.findIndex((r) => !isBlank(r));
  if (headerAt === -1) throw new CsvError(`The CSV is empty. It needs the header ${COLUMNS.join(",")} and at least one row.`);
  const header = readHeader(records[headerAt]);

  const rows: CsvRow[] = [];
  for (let i = headerAt + 1; i < records.length; i++) {
    const values = records[i];
    if (isBlank(values)) continue; // Skipped, but still counted, so row numbers match the spreadsheet.
    const row: CsvRow = { row: i + 1, order_date: "", customer_email: "", product: "", quantity: "" };
    if (values.length === header.length) {
      header.forEach((column, c) => (row[column] = values[c].trim()));
    } else {
      row.problem = `The row has ${values.length} values but the header has ${header.length} columns. Put a value that contains a comma in double quotes.`;
    }
    rows.push(row);
  }

  if (rows.length === 0) throw new CsvError("The CSV has a header but no rows, so there is nothing to import.");
  if (rows.length > MAX_ROWS) {
    throw new CsvError(`The CSV has ${rows.length} rows; the limit is ${MAX_ROWS}. Split it into smaller files, each with the header row, and import them one by one.`);
  }
  return rows;
}

/** Columns in any order and any case, but every required one, and none we don't know. */
function readHeader(cells: string[]): Column[] {
  const names = cells.map((c) => c.trim().toLowerCase());
  const missing = REQUIRED_COLUMNS.filter((c) => !names.includes(c));
  // Refused, not ignored: someone who adds a "company" or "discount" column
  // expects it to do something. The company is always the signed-in user's.
  const unknown = names.filter((n) => !COLUMNS.includes(n));
  const repeated = names.filter((n, i) => names.indexOf(n) !== i);
  const problems = [
    missing.length && `missing: ${missing.join(", ")}`,
    unknown.length && `not allowed: ${unknown.map((n) => JSON.stringify(n.slice(0, 40))).join(", ")}`,
    repeated.length && `repeated: ${repeated.map((n) => JSON.stringify(n.slice(0, 40))).join(", ")}`,
  ].filter(Boolean);
  if (problems.length) {
    throw new CsvError(
      `The CSV header is wrong (${problems.join("; ")}). The first row must name these columns, separated by commas: ${REQUIRED_COLUMNS.join(", ")}, and optionally ${OPTIONAL_COLUMNS.join(", ")}.`,
    );
  }
  return names as Column[];
}

const isBlank = (record: string[]) => record.every((v) => v.trim() === "");

/**
 * CSV text to records, by the usual rules (RFC 4180): a value in double quotes
 * may contain commas, line breaks and doubled quotes (""). Small enough to
 * read, so no CSV library is needed.
 */
function splitRecords(text: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let value = "";
  let state: "start" | "plain" | "quoted" | "closed" = "start";

  const endValue = () => {
    record.push(value);
    value = "";
    state = "start";
  };
  const endRecord = () => {
    endValue();
    records.push(record);
    record = [];
  };
  const badQuotes = () =>
    new CsvError(`The CSV's double quotes don't match up in row ${records.length + 1}. Put the whole value in quotes, and write a quote inside it twice: "5"" tape".`);

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (state === "quoted") {
      if (ch !== '"') value += ch;
      else if (text[i + 1] === '"') {
        value += '"';
        i++;
      } else state = "closed";
    } else if (ch === ",") {
      endValue();
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      endRecord();
    } else if (ch === '"') {
      if (state !== "start") throw badQuotes();
      state = "quoted";
    } else if (state === "closed") {
      throw badQuotes(); // Text after a closing quote: "Tape" large
    } else {
      value += ch;
      state = "plain";
    }
  }
  if (state === "quoted") throw badQuotes();
  if (value !== "" || record.length > 0 || state === "closed") endRecord();
  return records;
}

/** A fingerprint of the file, so the same file is recognised. Line endings and outer blank space don't count. */
export async function fileHash(csv: string): Promise<string> {
  const text = csv.replace(/^﻿/, "").replace(/\r\n?/g, "\n").trim();
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
