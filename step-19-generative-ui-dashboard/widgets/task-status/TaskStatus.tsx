import { useEffect, useRef, useState } from "react";
import { Chart, KpiCard, KpiRow, Part, Report, type Stage } from "../parts";
import { count, resultText } from "../shared/format";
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
  report: SalesReport | null;
}
interface SalesReport {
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
type Opening = { report_id: string; report?: SalesReport | null } & Partial<Status>;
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
  const [report, setReport] = useState<SalesReport | null>(null);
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

  if (error || toolError) {
    return <Part kind="report" error={error ? `Couldn't connect to the chat: ${error.message}` : toolError} />;
  }

  if (report && (!status || status.status === "awaiting_approval" || status.status === "published")) {
    return (
      <Report
        title={`Sales report ${yearsText(report.year, report.through_year)}`}
        badge={status ? (status.status === "published" ? "Published" : "Waiting for approval") : undefined}
        foot={
          <>
            {status?.status === "awaiting_approval" && (
              <p className="w-muted report-foot">
                <span>A company admin has to approve this report before it is published.</span>
                {again}
              </p>
            )}
            {problem && <p className="w-error">{problem}</p>}
          </>
        }
      >
        <Finished report={report} />
      </Report>
    );
  }

  const shownYears = status ? yearsText(status.year, status.through_year) : input?.year ? yearsText(input.year, input.through_year) : "";
  return (
    <Report
      title={`Sales report ${shownYears}`}
      stages={status?.error || reportMissing ? undefined : stagesOf(status)}
      foot={
        <>
          {problem && <p className="w-error">{problem}</p>}
          {gaveUp && !complete && (
            <p className="w-muted report-foot">
              <span>This stopped updating by itself.</span>
              {again}
            </p>
          )}
        </>
      }
    >
      {status?.error ? (
        <p className={status.status === "cancelled" ? "w-muted" : "w-error"}>
          {status.status === "cancelled" ? "Cancelled. " : "Stopped. "}
          {status.error}
        </p>
      ) : reportMissing ? (
        !gaveUp && <p className="w-muted">The report is ready. Loading it…</p>
      ) : (
        status?.status === "awaiting_confirmation" && (
          <p className="report-note">This report covers more than one year. Answer the question your app shows to build it or cancel it. Without an answer it is cancelled after 24 hours.</p>
        )
      )}
    </Report>
  );
}

const isStatus = (r: Opening): r is Status => r.status !== undefined && r.finished !== undefined;

const yearsText = (from: number, to?: number) => (to && to > from ? `${from} to ${to}` : String(from));

/** Where the run is: which stage, and how many pages of orders it has read. */
function stagesOf(status: Status | null): { list: Stage[]; current: number } {
  const total = status?.pages_total ?? null;
  const done = status?.pages_done ?? 0;
  const asking = status?.status === "awaiting_confirmation";
  return {
    current: total === null ? 0 : done < total ? 1 : 2,
    list: [
      { name: "Count the orders" },
      {
        name: "Read the orders",
        detail: asking ? "waiting for your answer" : total ? `${count.format(done)} of ${count.format(total)} pages` : "",
        progress: total && !asking ? { done, total, label: "Pages of orders read" } : undefined,
      },
      { name: "Add them up and save the report" },
    ],
  };
}

function Finished({ report }: { report: SalesReport }) {
  if (report.orders === 0) return <p className="w-muted">There were no orders in this period.</p>;
  return (
    <>
      <KpiRow>
        <KpiCard title="Revenue" value={report.revenue} format="money" />
        <KpiCard title="Orders" value={report.orders} />
        <KpiCard title="Units" value={report.units} />
      </KpiRow>
      <Chart
        type="trend"
        title="Revenue by month"
        bars={report.months.map((m) => ({ label: m.month, value: m.revenue, detail: `${count.format(m.orders)} orders` }))}
      />
      <Chart
        type="ranking"
        title="Top products"
        bars={report.top_products.map((p) => ({ label: p.product, value: p.revenue, detail: `${count.format(p.units)} units · ${p.category}` }))}
      />
      <Chart
        type="ranking"
        title="Top customers"
        bars={report.top_customers.map((c) => ({ label: c.customer, value: c.revenue, detail: `${count.format(c.orders)} orders · ${c.city}` }))}
      />
    </>
  );
}
