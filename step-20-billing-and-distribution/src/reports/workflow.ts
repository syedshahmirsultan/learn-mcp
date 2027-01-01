import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig, type WorkflowStepEvent } from "cloudflare:workers";
import type { Client } from "pg";
import { roleInCompany } from "../auth/create-auth";
import { giveBack, planDropped } from "../billing/usage";
import { forService, forTenant, lookupPlacement } from "../db/tenant";
import { inSpan } from "../observe/spans";
import type { TenantEnvelope } from "../tenant/context";
import { asService } from "../tenant/service";
import { recordAudit } from "../audit";
import { describeError, errorText } from "../redact";
import { ApprovalEvent, APPROVAL_EVENT, combine, ReportParams, SIZE_ANSWER_EVENT, SizeAnswer, TOO_MANY_ORDERS, type Page, type PageTotals } from "./report";
import {
  askToConfirm,
  cancelReport,
  ensureReport,
  expireReport,
  failReport,
  markRunning,
  planPages,
  publishReport,
  readPage,
  recordPageDone,
  refuseReport,
  resumeReport,
  saveReport,
  setPagesTotal,
} from "./store";

/**
 * THE generate_sales_report WORKFLOW: a year of a company's orders, read from
 * Neon in pages, added up by month, product and customer, and saved to the
 * sales_reports table (migration 0017) for the user who started it.
 *
 * WHY A WORKFLOW: a year of orders is too much for one tool call, and the job
 * has an order (plan, read every page, add up, save) and a status the model
 * can check. Cloudflare saves each step's result the moment it finishes. If
 * the Worker crashes or is redeployed mid-run, run() starts again from the
 * top, and every finished step hands back its saved result instead of running
 * again, so the job carries on from where it was.
 *
 * TWO RULES make that safe:
 * - Everything that matters comes back from a step. Code between steps may
 *   run more than once and loses its variables when the instance sleeps.
 * - Every step is IDEMPOTENT: it may run twice (a retry after its result was
 *   lost, or a replay), and the second run must change nothing more. Each
 *   step below says why it is.
 *
 * TENANCY: the params carry the step 7 tenant envelope (company, user,
 * request), taken from the verified token of the call that started the
 * report, never from tool input. Every query goes through forTenant and the
 * tenant router, so a company on a dedicated database is read there.
 *
 * AUTHORITY AT RUN TIME: a run can last days, and the starter may be removed
 * at any moment of it. So every step that reads the company's sales or changes
 * the report first asks the membership table whether the starter is still a
 * member (asStarter), and publishing also asks whether the approver is still an
 * admin. The same checks ask whether the company still has the plan the report was
 * started on, or a bigger one (planDropped). If a right or the plan is gone, the
 * report is refused, with the reason, and nothing more is read. Two endings have no person behind them, a report that
 * expired and one that broke: those run as the report-closer service, whose
 * Postgres role can end a report but can't read a sale or publish.
 *
 * CONFIRMATION: a report over more than one year first waits, in the same way
 * as for the approval below, for the person who started it to confirm its size
 * (step 14: the task is input_required, and tasks/update sends the answer).
 * When the answer arrives, the run checks again that it came from the starter
 * and that they are still a member. Anything but a valid yes cancels it, and
 * gives its years back to the company's plan.
 *
 * CANCELLING: tasks/cancel marks the row cancelled, then terminates this
 * instance, so run() may stop for good between any two lines.
 *
 * APPROVAL: after save-report the run WAITS (step.waitForEvent) for a
 * company admin to approve the report with approve_report, for up to
 * APPROVAL_TIMEOUT. While it waits, the instance's status is "waiting": it is
 * not running anywhere, uses no CPU, costs nothing, and doesn't count against
 * the account's limit on instances running at once. Its finished steps stay
 * saved, so a redeploy, or a Worker restart, changes nothing. When the event
 * arrives (even one sent a moment before the wait began: it is held for the
 * run), Cloudflare wakes the instance, replays run() from the saved steps up
 * to the wait, and carries on with publish. If no event comes in time, the
 * wait throws, and the expire step records that nobody approved it.
 */

/** Steps that touch Neon or D1: 3 retries after the first try (10 s, 20 s, 40 s apart), 1 minute per try. */
const DATABASE_STEP: WorkflowStepConfig = {
  retries: { limit: 3, delay: "10 seconds", backoff: "exponential" },
  timeout: "1 minute",
};

/**
 * At most this many pages, so one report stays far inside the free plan's
 * 1,024 steps per instance (pages * 500 orders = 100,000 orders a year).
 */
export const MAX_PAGES = 200;

/**
 * How long a built report waits for approval. A week covers a weekend and a
 * busy admin; after that the numbers are stale, and a new report is better.
 * Waiting costs nothing (see APPROVAL above).
 */
export const APPROVAL_TIMEOUT = "7 days";

/** How long the question about the size waits: the user is there, but may have stepped away. */
export const CONFIRMATION_TIMEOUT = "24 hours";

/** What the instance returns when it ends without an error (its status().output). */
export type ReportRunOutput = { reportId: string; status: "published" | "refused" | "expired" | "failed" | "cancelled"; reason?: string };

const STARTER_LEFT = "The person who started this report is no longer a member of the company, so it was stopped.";

/** Thrown between steps once a step has refused the report, with the reason. Never inside one: it would be retried. */
class RefusedError extends Error {}

export class SalesReportWorkflow extends WorkflowEntrypoint<Env, ReportParams> {
  async run(event: WorkflowEvent<ReportParams>, step: WorkflowStep): Promise<ReportRunOutput> {
    // Params are data from whoever created the instance: check them. Parsing
    // gives the same answer on every replay, so it can sit outside a step.
    const parsed = ReportParams.safeParse(event.payload);
    if (!parsed.success) {
      console.error("sales report: params are not the expected shape", { at: parsed.error.issues.map((i) => i.path.join(".")) });
      throw new Error("The report's params are not the expected shape.");
    }
    const { tenant, reportId, year, throughYear = year, pageSize, plan } = parsed.data;
    /** One step on the database. A retried step gets a new span, with the number of the try. */
    const databaseStep = <T extends Rpc.Serializable<T>>(name: string, work: () => Promise<T>): Promise<T> =>
      step.do(name, DATABASE_STEP, ({ attempt }) =>
        inSpan(`workflow step ${name}`, { "app.request_id": tenant.requestId, "app.org_id": tenant.orgId, "app.report_id": reportId, "app.attempt": attempt }, work),
      ) as Promise<T>;
    const inCompany = <T>(fn: (db: Client) => Promise<T>) => inTenant(tenant, fn);
    const roleOf = (userId: string) => roleInCompany(this.env.AUTH_DB, userId, tenant.orgId);

    /** Why the report may not go on right now, or null when it may. */
    const whyRefused = async () => ((await roleOf(tenant.userId)) === null ? STARTER_LEFT : planDropped(tenant.orgId, plan, "report"));

    /**
     * One step done for the starter: checks, right before `work` and in the same
     * transaction, that they are STILL a member and the company still has the
     * plan. If not, the report is refused and the run stops. IDEMPOTENT: the
     * check only reads, and refuseReport doesn't touch a report that has already ended.
     */
    const asStarter = async <T extends Rpc.Serializable<T>>(name: string, work: (db: Client) => Promise<T>): Promise<T> => {
      const done = await databaseStep(name, () =>
        inCompany(async (db): Promise<{ refusal: string } | { refusal: null; value: T }> => {
          const refusal = await whyRefused();
          if (refusal === null) return { refusal, value: await work(db) };
          await refuseReport(db, tenant.orgId, reportId, refusal);
          return { refusal };
        }),
      );
      if (done.refusal !== null) throw new RefusedError(done.refusal);
      return done.value as T;
    };
    /** The two endings with no person behind them. */
    const closer = asService("report-closer", tenant);
    const asCloser = (action: string, fn: (db: Client) => Promise<void>) =>
      safely(() =>
        forService(closer, async (db) => {
          await fn(db);
          await recordAudit(db, tenant.orgId, { by: closer, action, result: "ok" });
        }),
      );

    // The step that is running, for the failure record. Set in the same
    // order on every replay, so it is deterministic.
    let current = "start";
    try {
      // 1. start: is the starter still a member, and is this row theirs?
      //    IDEMPOTENT: the role check only reads; ensureReport adds the row
      //    once (ON CONFLICT DO NOTHING); markRunning moves queued -> running
      //    only, and refuseReport doesn't touch a report already stopped.
      const refusal = await databaseStep("start", () =>
        inCompany(async (db) => {
          const row = await ensureReport(db, tenant.orgId, reportId, tenant.userId, year, throughYear);
          // Not this user's report (or not these years): stop, and leave the row
          // alone. It is someone else's, and this run has no say over it.
          if (row.started_by !== tenant.userId || row.year !== year || (row.through_year ?? row.year) !== throughYear) {
            return "This report belongs to someone else, or to other years, so the run was stopped.";
          }
          const refusal = await whyRefused();
          if (refusal) {
            await refuseReport(db, tenant.orgId, reportId, refusal);
            return refusal;
          }
          await markRunning(db, tenant.orgId, reportId);
          return null;
        }),
      );
      if (refusal) {
        console.warn("sales report refused", { ...tenant, reportId, refusal });
        return { reportId, status: "refused", reason: refusal };
      }

      // 2. plan-pages: where each page of the report's orders starts and ends.
      //    IDEMPOTENT: the same query gives the same ranges (new orders get
      //    higher IDs, after the last page), and setPagesTotal sets a fixed
      //    number. Once it has finished, its SAVED ranges are used, never a
      //    new query.
      current = "plan-pages";
      const pages = await asStarter<Page[] | null>("plan-pages", async (db) => {
        const planned = await planPages(db, tenant.orgId, year, throughYear, pageSize);
        if (planned.length > MAX_PAGES) {
          await failReport(db, tenant.orgId, reportId, `${TOO_MANY_ORDERS} ${MAX_PAGES * pageSize} orders, more than one report can read.`);
          return null;
        }
        await setPagesTotal(db, tenant.orgId, reportId, planned.length);
        return planned;
      });
      if (pages === null) return { reportId, status: "failed", reason: "too many orders" };

      // 2b. More than one year: ask the starter to confirm the size, and wait.
      if (throughYear > year) {
        //   ask-to-confirm. IDEMPOTENT: askToConfirm only changes a report
        //   that is running, and sets the same count from the SAVED pages.
        current = "ask-to-confirm";
        const orders = pages.reduce((sum, p) => sum + p.orders, 0);
        await asStarter("ask-to-confirm", async (db) => {
          await askToConfirm(db, tenant.orgId, reportId, orders);
          return null;
        });

        current = "wait-for-confirmation";
        let answer: WorkflowStepEvent<SizeAnswer> | null = null;
        try {
          answer = await step.waitForEvent<SizeAnswer>("wait-for-confirmation", { type: SIZE_ANSWER_EVENT, timeout: CONFIRMATION_TIMEOUT });
        } catch {
          // Only a timeout lands here: nobody answered.
        }

        //   check-answer: was it the starter who answered, and are they STILL a
        //   member? The answer may come a day later. IDEMPOTENT: the role check
        //   only reads, and both writes only change a report still waiting.
        current = "check-answer";
        const cancelled = await databaseStep("check-answer", () =>
          inCompany(async (db) => {
            const given = SizeAnswer.safeParse(answer?.payload);
            const dropped = await planDropped(tenant.orgId, plan, "report");
            const reason =
              (await roleOf(tenant.userId)) === null
                ? "The person who started this report was removed from the company while it waited for their answer, so it was cancelled."
                : answer === null
                  ? `Nobody confirmed the size of this report within ${CONFIRMATION_TIMEOUT}, so it was cancelled. Start it again if it is still needed.`
                  : !given.success || given.data.orgId !== tenant.orgId || given.data.userId !== tenant.userId
                    ? "The answer did not come from the person who started this report, so it was cancelled."
                    : !given.data.confirmed
                      ? "The user chose not to build this report, so it was cancelled."
                      : dropped;
            if (reason) {
              await cancelReport(db, tenant.orgId, reportId, reason);
              // No order was read for it yet, only counted. IDEMPOTENT: the ID is given back once.
              await giveBack(tenant, reportId);
            } else await resumeReport(db, tenant.orgId, reportId);
            return reason;
          }),
        );
        if (cancelled) {
          console.warn("sales report cancelled", { ...tenant, reportId, reason: cancelled });
          return { reportId, status: "cancelled", reason: cancelled };
        }
      }

      // 3. read-page-1 ... read-page-N: one page's totals each. A failed page
      //    is retried on its own; the pages before it keep their saved totals.
      //    IDEMPOTENT: the range is fixed, so the read gives the same totals;
      //    recordPageDone only ever raises pages_done (GREATEST).
      const totals: PageTotals[] = [];
      for (const [i, page] of pages.entries()) {
        current = `read-page-${i + 1}`;
        totals.push(
          await asStarter<PageTotals>(current, async (db) => {
            const pageTotals = await readPage(db, tenant.orgId, year, throughYear, page);
            await recordPageDone(db, tenant.orgId, reportId, i + 1);
            return pageTotals;
          }),
        );
      }

      // 4. combine: the pages' totals into one report.
      //    IDEMPOTENT: pure arithmetic on the pages' SAVED results, with ties
      //    broken by name, so it gives the same report every time. Its result
      //    is saved too, so save-report never has to add up again.
      current = "combine";
      const report = await step.do("combine", async () => combine(year, totals, throughYear));

      // 5. save-report: the report into sales_reports, ready for approval.
      //    IDEMPOTENT: the UPDATE only matches a report that is still running,
      //    so a second run finds it saved and changes nothing.
      current = "save-report";
      await asStarter("save-report", async (db) => {
        await saveReport(db, tenant.orgId, reportId, report);
        return null;
      });

      // 6. wait-for-approval: sleep until approve_report sends the event, or
      //    APPROVAL_TIMEOUT passes. Not a step.do: nothing runs while it waits
      //    (see APPROVAL at the top). Its result (the event) is saved like a
      //    step's, so a replay gets the same approval back.
      current = "wait-for-approval";
      // The type is only a claim: the payload is checked with Zod in publish.
      let approval: WorkflowStepEvent<ApprovalEvent>;
      try {
        approval = await step.waitForEvent<ApprovalEvent>("wait-for-approval", { type: APPROVAL_EVENT, timeout: APPROVAL_TIMEOUT });
      } catch {
        // Only a timeout lands here. 7. expire: nobody approved it in time.
        // IDEMPOTENT: expireReport only changes a report still awaiting approval.
        current = "expire";
        const reason = `Nobody approved this report within ${APPROVAL_TIMEOUT}, so it was not published. Start a new report for up-to-date numbers.`;
        await databaseStep("expire", () => asCloser("sales-report: expire", (db) => expireReport(db, tenant.orgId, reportId, reason)));
        return { reportId, status: "expired", reason };
      }

      // 7. publish: re-check, right before publishing, that the approver is
      //    STILL an admin of this company and the starter is STILL a member:
      //    the approval may have waited days, and either may have lost the
      //    right since. The event only says who approved; the rights come
      //    from the membership table now.
      //    IDEMPOTENT: the role checks only read; publishReport and
      //    refuseReport only change a report still awaiting approval, so a
      //    second run finds it published (or refused) and changes nothing.
      current = "publish";
      const outcome = await databaseStep("publish", () =>
        inCompany(async (db) => {
          const event = ApprovalEvent.safeParse(approval.payload);
          const approverRole = event.success ? await roleOf(event.data.approverUserId) : null;
          const starterRole = await roleOf(tenant.userId);
          const dropped = await planDropped(tenant.orgId, plan, "report");
          const refusal = !event.success
            ? "The approval could not be read, so the report was not published. Start a new report and approve it again."
            : approverRole !== "admin"
              ? "The person who approved this report is no longer an admin of the company, so it was not published."
              : starterRole === null
                ? "The person who started this report is no longer a member of the company, so it was not published."
                : dropped;
          // In the approver's name: publishing is what they asked for.
          const audit = (result: "ok" | "forbidden") =>
            event.success ? recordAudit(db, tenant.orgId, { by: { userId: event.data.approverUserId, requestId: event.data.requestId }, action: "sales-report: publish", result }) : undefined;
          if (refusal) {
            await refuseReport(db, tenant.orgId, reportId, refusal);
            await audit("forbidden");
            return { refusal };
          }
          await publishReport(db, tenant.orgId, reportId, event.data!.approverUserId);
          await audit("ok");
          return { refusal: null };
        }),
      );
      if (outcome.refusal) {
        console.warn("sales report refused at publish", { ...tenant, reportId, refusal: outcome.refusal });
        return { reportId, status: "refused", reason: outcome.refusal };
      }
      return { reportId, status: "published" };
    } catch (err) {
      if (err instanceof RefusedError) {
        console.warn("sales report refused", { ...tenant, reportId, step: current, refusal: errorText(err) });
        return { reportId, status: "refused", reason: err.message };
      }
      // A step failed every try (or something unexpected broke). Record it on
      // the row, which outlives the instance, then fail the instance too.
      // IDEMPOTENT: failReport only changes a report that hasn't ended yet.
      console.error("sales report failed", { ...tenant, reportId, step: current, error: describeError(err) });
      const reason = `The report stopped at step "${current}" after several tries. Start a new report to try again.`;
      await databaseStep("record-failure", () => asCloser("sales-report: record failure", (db) => failReport(db, tenant.orgId, reportId, reason)));
      throw err;
    }
  }
}

/**
 * One transaction in the company's own database (shared or dedicated, by the
 * step 7 tenant router), with the company set for row-level security. The
 * placement is looked up on every call: there is no request to resolve it
 * once, and a step may run hours after the one before it.
 */
function inTenant<T>({ orgId }: TenantEnvelope, fn: (db: Client) => Promise<T>): Promise<T> {
  return safely(async () => forTenant({ orgId, placement: await lookupPlacement(orgId) }, fn));
}

/**
 * Cloudflare keeps the error a step throws, and shows it in the dashboard. A
 * Postgres error can quote a company's rows, so only what is safe to log
 * leaves the step (src/redact.ts).
 */
async function safely<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    throw new Error(errorText(err));
  }
}
