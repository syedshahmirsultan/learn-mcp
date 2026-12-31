import { useEffect, useState } from "react";
import { KpiCard, KpiRow, Part, Report, Table, type Column } from "../parts";
import { count, resultText } from "../shared/format";
import { useWidget } from "../shared/use-widget";

// What get_import_status returns (src/tools/get-import-status.ts).
interface Status {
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

const POLL_MS = 10_000;
/** Then only the button asks: a forgotten chat must not call the server for ever. */
const MAX_POLLS = 30;
const MAX_FAILURES = 3;
const BADGE = { running: "Running", finished: "Finished", refused: "Stopped" };

const COLUMNS: Column<Status["failures"][number]>[] = [
  { header: "Why it failed", cell: (f) => f.reason },
  { header: "Rows", cell: (f) => `${f.rows.join(", ")}${f.count > f.rows.length ? ` and ${count.format(f.count - f.rows.length)} more` : ""}` },
  { header: "Count", cell: (f) => count.format(f.count), number: true, hide: "phone" },
];

/** An import of past orders: how far it is, and which rows failed and why. Asks for news while it runs. */
export function ImportStatus() {
  const { app, result, toolError, error } = useWidget<unknown, Status>("ImportStatus");
  const [status, setStatus] = useState<Status | null>(null);
  const [polls, setPolls] = useState(0);
  const [failures, setFailures] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    if (!result) return;
    setStatus(result);
    setPolls(0);
    setFailures(0);
    setProblem(null);
  }, [result]);

  const gaveUp = polls >= MAX_POLLS || failures >= MAX_FAILURES;
  const polling = app !== null && !error && !toolError && status !== null && !status.finished && !gaveUp;

  async function check(isCurrent: () => boolean = () => true) {
    if (!app || !status) return;
    try {
      // By its ID: the user may have started another import since.
      const res = await app.callServerTool({ name: "get_import_status", arguments: { import_id: status.import_id } });
      if (!isCurrent()) return;
      if (res.isError || !res.structuredContent) throw new Error(resultText(res, "The import's status couldn't be read."));
      setStatus(res.structuredContent as unknown as Status);
      setFailures(0);
      setProblem(null);
    } catch (err) {
      if (!isCurrent()) return;
      setProblem(err instanceof Error ? err.message : String(err));
      setFailures((n) => n + 1);
    }
  }

  // One check at a time: each one schedules the next when it has its answer.
  useEffect(() => {
    if (!polling) return;
    let current = true;
    const timer = setTimeout(async () => {
      // Nobody is looking: skip the call, not the schedule.
      if (!document.hidden) await check(() => current);
      if (current) setPolls((n) => n + 1);
    }, POLL_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
    // check() reads only values that restart this effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [polling, polls, status?.import_id]);

  async function checkAgain() {
    setChecking(true);
    await check();
    setPolls(0);
    setFailures(0);
    setChecking(false);
  }

  if (error || toolError || !status) {
    return <Part kind="report" error={error ? `Couldn't connect to the chat: ${error.message}` : toolError} loading="Loading the import…" />;
  }
  const handled = status.rows_done + status.rows_failed;
  return (
    <Report
      title="Order import"
      badge={BADGE[status.status]}
      stages={
        status.finished
          ? undefined
          : { current: 0, list: [{ name: "Save the rows as orders", detail: `${count.format(handled)} of ${count.format(status.total_rows)}`, progress: { done: handled, total: status.total_rows, label: "Rows handled" } }] }
      }
      foot={
        <>
          {problem && <p className="w-error">{problem}</p>}
          {gaveUp && !status.finished && (
            <p className="w-muted report-foot">
              <span>This stopped updating by itself.</span>
              <button type="button" onClick={checkAgain} disabled={checking || !app}>
                {checking ? "Checking…" : "Check again"}
              </button>
            </p>
          )}
        </>
      }
    >
      {status.refused_reason && <p className="w-error">{status.refused_reason}</p>}
      <KpiRow>
        <KpiCard title="Saved as orders" value={status.rows_done} />
        <KpiCard title="Failed" value={status.rows_failed} />
        {status.rows_waiting > 0 && <KpiCard title={status.finished ? "Not imported" : "Waiting"} value={status.rows_waiting} />}
      </KpiRow>
      {status.failures.length > 0 && (
        <Table
          title="Rows that failed"
          note={status.other_failures ? `${count.format(status.other_failures)} more failed for other reasons.` : undefined}
          columns={COLUMNS}
          rows={status.failures}
          rowKey={(f) => f.reason}
        />
      )}
      {status.finished && status.rows_failed > 0 && <p className="w-muted">To import these, correct them and send a file with only those rows, so nothing is recorded twice.</p>}
    </Report>
  );
}
