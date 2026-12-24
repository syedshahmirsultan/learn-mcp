import type { Client } from "pg";

/** What get_import_status reports. Small on purpose: an import can have 500 failed rows. */
export interface ImportProgress {
  import_id: string;
  started_at: string;
  status: "running" | "finished" | "refused";
  finished: boolean;
  refused_reason: string | null;
  total_rows: number;
  rows_done: number;
  rows_failed: number;
  rows_waiting: number;
  failures: { reason: string; count: number; rows: number[] }[];
  other_failures: number;
}

const MAX_REASONS = 10;
const MAX_ROW_NUMBERS = 5;
const MAX_REASON_LENGTH = 200;

/**
 * One import's progress, counted from import_rows. Only an import this user
 * started in this company: importId null means their most recent one.
 */
export async function importProgress(db: Client, orgId: string, userId: string, importId: string | null): Promise<ImportProgress | null> {
  // One statement, so the counts and the status are from the same moment.
  const { rows } = await db.query<{
    import_id: string;
    created_at: Date;
    total_rows: number;
    status: string;
    refused_reason: string | null;
    done: number;
    failed: number;
  }>(
    `SELECT i.import_id, i.created_at, i.total_rows, i.status, i.refused_reason,
            count(r.order_id)::int AS done, count(r.reason)::int AS failed
       FROM (SELECT * FROM imports
              WHERE org_id = $1 AND created_by = $2 AND ($3::uuid IS NULL OR import_id = $3)
              ORDER BY created_at DESC LIMIT 1) i
       LEFT JOIN import_rows r ON r.org_id = i.org_id AND r.import_id = i.import_id
      GROUP BY i.import_id, i.created_at, i.total_rows, i.status, i.refused_reason`,
    [orgId, userId, importId],
  );
  const found = rows[0];
  if (!found) return null;

  // Grouped in SQL, so 500 failed rows never leave the database one by one.
  const groups =
    found.failed === 0
      ? []
      : (
          await db.query<{ reason: string; count: number; rows: number[] }>(
            `SELECT left(reason, ${MAX_REASON_LENGTH}) AS reason, count(*)::int AS count,
                    (array_agg(row_number ORDER BY row_number))[1:${MAX_ROW_NUMBERS}] AS rows
               FROM import_rows
              WHERE org_id = $1 AND import_id = $2 AND reason IS NOT NULL
              GROUP BY 1 ORDER BY count(*) DESC, min(row_number) LIMIT ${MAX_REASONS}`,
            [orgId, found.import_id],
          )
        ).rows;

  const waiting = found.total_rows - found.done - found.failed;
  const status = found.status === "refused" ? "refused" : waiting <= 0 ? "finished" : "running";
  return {
    import_id: found.import_id,
    started_at: found.created_at.toISOString(),
    status,
    finished: status !== "running",
    refused_reason: found.refused_reason,
    total_rows: found.total_rows,
    rows_done: found.done,
    rows_failed: found.failed,
    rows_waiting: Math.max(0, waiting),
    failures: groups,
    other_failures: Math.max(0, found.failed - groups.reduce((sum, g) => sum + g.count, 0)),
  };
}
