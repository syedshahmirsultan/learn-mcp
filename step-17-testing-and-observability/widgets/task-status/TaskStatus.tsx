import { useEffect, useRef, useState } from "react";
import { Columns, Rows } from "../shared/bars";
import { count, money, resultText } from "../shared/format";
import { useWidget } from "../shared/use-widget";

// What get_report_status returns (src/tools/get-report-status.ts). Kept by
// hand: widgets never import server code.
interface Status {
  report_id: string;
  year: number;
  through_year: number;
  status: "queued" | "running" | "awaiting_confirmation" | "awaiting_approval" | "published" | "refused" | "expired" | "failed" | "cancelled";
  finished: boolean;
  pages_done: number;
  pages_total: number | null;
  error: string | null;
  summary: object | null;
  report: Report | null;
}
interface Report {
  year: number;
  through_year?: number;
  orders: number;
  units: number;
  revenue: number;
  months: { month: string; orders: number; units: number; revenue: number }[];
  top_products: { product: string; category: string; units: number; revenue: number }[];
  top_customers: { customer: string; city: string; orders: number; revenue: number }[];
}
// The result the widget opens with. Four kinds, depending on the tool and the host:
// a status (get_report_status), a report ID (start_sales_report, or
// generate_sales_report without Tasks), or the finished task's report.
type Opening = { report_id: string; report?: Report | null } & Partial<Status>;
interface Input {
  report_id?: string;
  year?: number;
  through_year?: number;
}

/** The same pace the task asks its clients to keep (pollIntervalMs), and slower while only a person can move it on. */
const POLL_MS = 5_000;
const WAITING_FOR_USER_MS = 30_000;
/** Then the widget stops asking by itself and shows a button: a forgotten chat must not call the server for ever. */
const MAX_POLLS = 120;
const MAX_FAILURES = 3;

/**
 * A sales report's task: its stages while it is built, then the report.
 *
 * WHERE PROGRESS COMES FROM: a widget can call the server's TOOLS through the
 * host, but not tasks/get, which is between the host and the server. So it
 * asks get_report_status, which reads the same row as the task does. The call
 * runs as the signed-in user, who can only see reports they are allowed to.
 *
 * WHICH REPORT: the ID in the tool's result. A host that waits for a task may
 * open the widget before there is a result; then the widget looks for the
 * user's newest report, and takes it only if it is for the same years and
 * still being built, so an older finished report is never shown by mistake.
 */
export function TaskStatus() {
  const { app, input, result, toolError, error } = useWidget<Input, Opening>("TaskStatus");
  const [reportId, setReportId] = useState<string | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [polls, setPolls] = useState(0);
  const [failures, setFailures] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  // Did the user see it being built here? Then the model hasn't heard that it's done.
  const sawItBuilding = useRef(false);

  useEffect(() => {
    if (!result) return;
    const sameReport = result.report_id === reportId;
    setReportId(result.report_id);
    setReport(result.report ?? (sameReport ? report : null));
    setStatus(isStatus(result) ? result : sameReport ? status : null);
    setPolls(0);
    setFailures(0);
    setProblem(null);
    if (result.report || result.finished) sawItBuilding.current = false;
    // Only a new result from the host may reset the widget.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result]);

  const years = reportId === null && input?.year !== undefined ? { from: input.year, to: input.through_year ?? input.year } : null;
  const complete = status !== null && status.finished && (report !== null || status.summary === null);
  // Built, but only its summary has arrived: the model asks for a report's status
  // without the report. Nothing is being built any more, so get it now.
  const reportMissing = status !== null && status.finished && status.summary !== null && report === null;
  const gaveUp = failures >= MAX_FAILURES || polls >= MAX_POLLS;
  const polling = app !== null && !error && !toolError && !complete && !gaveUp && (reportId !== null || years !== null);

  async function check(isCurrent: () => boolean = () => true) {
    if (!app) return;
    try {
      const res = await app.callServerTool({
        name: "get_report_status",
        arguments: { ...(reportId ? { report_id: reportId } : {}), include_report: true },
      });
      if (!isCurrent()) return;
      const now = res.structuredContent as Status | undefined;
      if (res.isError || !now) {
        // While looking for a report that has no ID yet, "none so far" is fine.
        if (reportId) {
          setProblem(resultText(res, "The report's status couldn't be read."));
          setFailures((n) => n + 1);
        }
        return;
      }
      if (!reportId) {
        if (!years || now.finished || now.year !== years.from || now.through_year !== years.to) return;
        setReportId(now.report_id);
      }
      setFailures(0);
      setProblem(null);
      setStatus(now);
      if (now.report) setReport(now.report);
      if (!now.finished) {
        sawItBuilding.current = true;
      } else if (sawItBuilding.current) {
        sawItBuilding.current = false;
        // Tell the model quietly (no chat message). Best effort: some hosts don't support it.
        app.updateModelContext({ content: [{ type: "text", text: resultText(res, "The sales report has finished.") }] }).catch(() => {});
      }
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
    const now = (reportId && !status) || (reportMissing && polls === 0);
    const wait = now ? 0 : status?.status === "awaiting_confirmation" ? WAITING_FOR_USER_MS : POLL_MS;
    const timer = setTimeout(
      async () => {
        // Nobody is looking: skip the call, not the schedule.
        if (!document.hidden) await check(() => current);
        if (current) setPolls((n) => n + 1);
      },
      failures > 0 ? POLL_MS : wait,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
    // check() reads only values that restart this effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [polling, polls, reportId, reportMissing, years?.from, years?.to]);

  async function checkAgain() {
    setChecking(true);
    await check();
    setPolls(0);
    setFailures(0);
    setChecking(false);
  }
  const again = (
    <button type="button" onClick={checkAgain} disabled={checking || !app}>
      {checking ? "Checking…" : "Check again"}
    </button>
  );

  if (error) return <p className="w-error">Couldn't connect to the chat: {error.message}</p>;
  if (toolError) return <p className="w-error">{toolError}</p>;

  if (report && (!status || status.status === "awaiting_approval" || status.status === "published")) {
    return (
      <div className="task">
        <p className="task-title">
          Sales report {yearsText(report.year, report.through_year)}
          {status && <span className="badge">{status.status === "published" ? "Published" : "Waiting for approval"}</span>}
        </p>
        <Finished report={report} />
        {status?.status === "awaiting_approval" && (
          <p className="w-muted task-foot">
            <span>A company admin has to approve this report before it is published.</span>
            {again}
          </p>
        )}
        {problem && <p className="w-error">{problem}</p>}
      </div>
    );
  }

  const shownYears = status ? yearsText(status.year, status.through_year) : input?.year ? yearsText(input.year, input.through_year) : "";
  return (
    <div className="task">
      <p className="task-title">Sales report {shownYears}</p>
      {status?.error ? (
        <p className={status.status === "cancelled" ? "w-muted" : "w-error"}>
          {status.status === "cancelled" ? "Cancelled. " : "Stopped. "}
          {status.error}
        </p>
      ) : reportMissing ? (
        !gaveUp && <p className="w-muted">The report is ready. Loading it…</p>
      ) : (
        <Stages status={status} />
      )}
      {problem && <p className="w-error">{problem}</p>}
      {gaveUp && !complete && (
        <p className="w-muted task-foot">
          <span>This stopped updating by itself.</span>
          {again}
        </p>
      )}
    </div>
  );
}

const isStatus = (r: Opening): r is Status => r.status !== undefined && r.finished !== undefined;

const yearsText = (from: number, to?: number) => (to && to > from ? `${from} to ${to}` : String(from));

/**
 * The run's real stages, not a guess at a percentage: how long is left isn't
 * known, but which step it is on, and how many pages it has read, are.
 */
function Stages({ status }: { status: Status | null }) {
  const total = status?.pages_total ?? null;
  const done = status?.pages_done ?? 0;
  const asking = status?.status === "awaiting_confirmation";
  const stage = total === null ? 0 : done < total ? 1 : 2;
  const stages = [
    { name: "Count the orders", detail: "" },
    {
      name: "Read the orders",
      detail: asking ? "waiting for your answer" : total ? `${count.format(done)} of ${count.format(total)} pages` : "",
    },
    { name: "Add them up and save the report", detail: "" },
  ];
  return (
    <>
      <ol className="stages" aria-live="polite">
        {stages.map((s, i) => (
          <li key={s.name} className={i < stage ? "done" : i === stage ? "now" : "later"} aria-current={i === stage ? "step" : undefined}>
            <span className="dot" aria-hidden="true">
              {i < stage ? "✓" : ""}
            </span>
            <span>
              {s.name}
              {s.detail && <span className="w-muted"> · {s.detail}</span>}
              {i === 1 && stage === 1 && !asking && total !== null && (
                <span className="track" role="progressbar" aria-label="Pages of orders read" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
                  <span style={{ width: `${(100 * done) / total}%` }} />
                </span>
              )}
            </span>
          </li>
        ))}
      </ol>
      {asking && (
        <p className="task-note">This report covers more than one year. Answer the question your app shows to build it or cancel it. Without an answer it is cancelled after 24 hours.</p>
      )}
    </>
  );
}

function Finished({ report }: { report: Report }) {
  if (report.orders === 0) return <p className="w-muted">There were no orders in this period.</p>;
  const largest = (rows: { revenue: number }[]) => Math.max(...rows.map((r) => r.revenue), 1);
  return (
    <>
      <dl className="figures">
        <div>
          <dt>Revenue</dt>
          <dd>{money.format(report.revenue)}</dd>
        </div>
        <div>
          <dt>Orders</dt>
          <dd>{count.format(report.orders)}</dd>
        </div>
        <div>
          <dt>Units</dt>
          <dd>{count.format(report.units)}</dd>
        </div>
      </dl>
      <h2>Revenue by month</h2>
      <Columns
        bars={report.months.map((m) => ({ label: m.month, revenue: m.revenue, detail: `${count.format(m.orders)} orders` }))}
        max={largest(report.months)}
      />
      <h2>Top products</h2>
      <Rows
        bars={report.top_products.map((p) => ({ label: p.product, revenue: p.revenue, detail: `${count.format(p.units)} units · ${p.category}` }))}
        max={largest(report.top_products)}
      />
      <h2>Top customers</h2>
      <Rows
        bars={report.top_customers.map((c) => ({ label: c.customer, revenue: c.revenue, detail: `${count.format(c.orders)} orders · ${c.city}` }))}
        max={largest(report.top_customers)}
      />
    </>
  );
}
