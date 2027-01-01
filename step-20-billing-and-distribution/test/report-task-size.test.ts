import { env } from "cloudflare:workers";
import { introspectWorkflow } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SIZE_ANSWER_EVENT } from "../src/reports/report";
import { accessTokenFor, signUpTestUser, type TestUser } from "./auth";
import { withOwnerDb } from "./owner-db";
import { callConfirmed, callTool, rpc } from "./rpc";
import { seedDemoInto } from "./sales";

// A report over more than one year asks its starter to confirm its size
// (input_required, answered with tasks/update), and a report that isn't built
// yet can be cancelled (tasks/cancel).

const YEARS = { year: 2024, through_year: 2025 };
const TASKS = { extensions: { "io.modelcontextprotocol/tasks": {} } };
const TASKS_AND_FORMS = { ...TASKS, elicitation: { form: {} } };
const YES = { "confirm-size": { action: "accept", content: { confirm: true } } };

describe("large reports and cancelling", { timeout: 300_000 }, () => {
  let admin: TestUser;
  let colleague: TestUser; // another admin of the same company
  let outsider: TestUser; // the admin of another company
  beforeAll(async () => {
    [admin, outsider] = await Promise.all([signUpTestUser("Size admin"), signUpTestUser("Size outsider")]);
    await seedDemoInto(admin.orgId);
    colleague = await join("admin");
  }, 120_000);
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    return () => vi.restoreAllMocks();
  });

  /** A new user in admin's company. Each test that starts a report uses its own, so no test finds another's. */
  async function join(role: "admin" | "member" = "member"): Promise<TestUser> {
    const user = await signUpTestUser(`Size ${role}`);
    await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, ?4, ?5)")
      .bind(crypto.randomUUID(), admin.orgId, user.userId, role, Date.now())
      .run();
    return { ...user, orgId: admin.orgId, token: await accessTokenFor(user.userId, admin.orgId) };
  }
  const generate = (who: TestUser, args: object = YEARS, capabilities: object = TASKS_AND_FORMS) =>
    rpc(1, "tools/call", { name: "generate_sales_report", arguments: args }, "generate_sales_report", who.token, capabilities);
  const get = async (who: TestUser, taskId: string) => (await rpc(1, "tasks/get", { taskId }, taskId, who.token, TASKS)).result;
  const answer = (who: TestUser, taskId: string, inputResponses: object) => rpc(1, "tasks/update", { taskId, inputResponses }, taskId, who.token, TASKS);
  const cancel = (who: TestUser, taskId: string) => rpc(1, "tasks/cancel", { taskId }, taskId, who.token, TASKS);
  const rowOf = async (id: string) => (await withOwnerDb((db) => db.query("SELECT * FROM sales_reports WHERE report_id = $1", [id]))).rows[0];
  const ordersIn = async (from: number, to: number) =>
    (await withOwnerDb((db) => db.query("SELECT count(*)::int AS n FROM orders WHERE org_id = $1 AND extract(year FROM order_date) BETWEEN $2 AND $3", [admin.orgId, from, to]))).rows[0].n;

  /** Starts a two-year report and returns once it has asked its question. */
  async function asked(who: TestUser, workflow: Awaited<ReturnType<typeof introspectWorkflow>>) {
    await workflow.modifyAll(async (m) => m.disableRetryDelays());
    const { taskId } = (await generate(who)).result;
    const [run] = await workflow.get();
    await run.waitForStepResult({ name: "ask-to-confirm" });
    return { taskId: taskId as string, run };
  }

  it("asks the starter to confirm the size, then builds both years after a yes", async () => {
    const starter = await join();
    await using workflow = await introspectWorkflow(env.SALES_REPORT);
    const { taskId, run } = await asked(starter, workflow);
    const orders = await ordersIn(2024, 2025);

    const waiting = await get(starter, taskId);
    expect(waiting).toMatchObject({ resultType: "complete", status: "input_required" });
    const question = waiting.inputRequests["confirm-size"];
    expect(question).toMatchObject({ method: "elicitation/create", params: { mode: "form", requestedSchema: { required: ["confirm"] } } });
    expect(question.params.message).toContain("2 years, 2024 to 2025");
    expect(question.params.message).toContain(`${orders} orders`);
    // Nothing has been read yet.
    expect((await rowOf(taskId)).pages_done).toBe(0);

    // An answer to another question, or one that can't be read, changes nothing.
    expect((await answer(starter, taskId, { other: YES["confirm-size"] })).result).toMatchObject({ resultType: "complete" });
    expect((await answer(starter, taskId, { "confirm-size": { action: "accept" } })).error.code).toBe(-32602);
    expect((await get(starter, taskId)).status).toBe("input_required");

    expect((await answer(starter, taskId, YES)).result).toMatchObject({ resultType: "complete" });
    await run.waitForStepResult({ name: "save-report" });
    const done = await get(starter, taskId);
    expect(done.status).toBe("completed");
    const { report } = done.result.structuredContent;
    expect(report).toMatchObject({ year: 2024, through_year: 2025, orders });
    expect(report.months).toHaveLength(24);
    expect([report.months[0].month, report.months[23].month]).toEqual(["2024-01", "2025-12"]);
    // Each year is there: the two years' orders add up to the total.
    expect(report.months.slice(12).reduce((n: number, m: { orders: number }) => n + m.orders, 0)).toBe(await ordersIn(2025, 2025));
  });

  it("cancels it when the answer is no", async () => {
    for (const no of [{ action: "decline" }, { action: "accept", content: { confirm: false } }]) {
      const starter = await join();
      await using workflow = await introspectWorkflow(env.SALES_REPORT);
      const { taskId, run } = await asked(starter, workflow);
      await answer(starter, taskId, { "confirm-size": no });
      await run.waitForStatus("complete");
      expect(await get(starter, taskId), no.action).toMatchObject({ status: "cancelled", statusMessage: expect.stringContaining("chose not to build") });
      expect(await rowOf(taskId)).toMatchObject({ status: "cancelled", report: null, pages_done: 0 });
    }
  });

  it("takes the answer only from the person who started it", async () => {
    const starter = await join();
    await using workflow = await introspectWorkflow(env.SALES_REPORT);
    const { taskId, run } = await asked(starter, workflow);
    // Over MCP: another company's admin and a colleague can't even see the task.
    for (const who of [outsider, colleague]) expect((await answer(who, taskId, YES)).error).toEqual({ code: -32602, message: "Task not found" });
    expect((await get(starter, taskId)).status).toBe("input_required");
    // And if such an answer ever reached the run, the run refuses it itself.
    const instance = await env.SALES_REPORT.get(taskId);
    await instance.sendEvent({ type: SIZE_ANSWER_EVENT, payload: { orgId: admin.orgId, userId: colleague.userId, requestId: "r", confirmed: true } });
    await run.waitForStatus("complete");
    expect(await get(starter, taskId)).toMatchObject({ status: "cancelled", statusMessage: expect.stringContaining("did not come from the person") });
  });

  it("cancels it with a clear reason when the starter was removed while it waited", async () => {
    const starter = await join();
    await using workflow = await introspectWorkflow(env.SALES_REPORT);
    const { taskId, run } = await asked(starter, workflow);
    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?1 AND organizationId = ?2").bind(starter.userId, admin.orgId).run();

    // Their own yes is turned away at the door, with the token they still hold.
    const refused = await answer(starter, taskId, YES).catch((err: unknown) => ({ error: err }));
    expect(refused.error).toBeDefined();
    expect((await rowOf(taskId)).status).toBe("awaiting_confirmation");

    // A yes that got in just before the removal reaches the run after it.
    const instance = await env.SALES_REPORT.get(taskId);
    await instance.sendEvent({ type: SIZE_ANSWER_EVENT, payload: { orgId: admin.orgId, userId: starter.userId, requestId: "r", confirmed: true } });
    await run.waitForStatus("complete");
    expect(await run.getOutput()).toMatchObject({ status: "cancelled" });
    expect(await rowOf(taskId)).toMatchObject({ status: "cancelled", report: null, pages_done: 0, error: expect.stringContaining("removed from the company") });
    // The company's admins can still see why.
    const status = (await callTool("get_report_status", { report_id: taskId }, admin.token)).result;
    expect(status.content[0].text).toContain("removed from the company");
  });

  it("cancels it when nobody answers in time", async () => {
    const starter = await join();
    await using workflow = await introspectWorkflow(env.SALES_REPORT);
    await workflow.modifyAll(async (m) => {
      await m.disableRetryDelays();
      await m.forceEventTimeout({ name: "wait-for-confirmation" });
    });
    const { taskId } = (await generate(starter)).result;
    const [run] = await workflow.get();
    await run.waitForStatus("complete");
    expect(await get(starter, taskId)).toMatchObject({ status: "cancelled", statusMessage: expect.stringContaining("within 24 hours") });
  });

  it("starts nothing for a client that can't show the question, or for years that make no sense", async () => {
    const starter = await join();
    for (const [args, capabilities, says] of [
      [YEARS, {}, "can't show that question"],
      [YEARS, TASKS, "can't show that question"],
      [YEARS, { ...TASKS, elicitation: { url: {} } }, "can't show that question"],
      [{ year: 2025, through_year: 2024 }, TASKS_AND_FORMS, "before year"],
      [{ year: 2020, through_year: 2025 }, TASKS_AND_FORMS, "at most 5 years"],
      [{ year: 2025, through_year: 2099 }, TASKS_AND_FORMS, "can't be after"],
    ] as const) {
      const { result } = await generate(starter, args, capabilities);
      expect(result.isError, says).toBe(true);
      expect(result.content[0].text).toContain(says);
    }
    const { rows } = await withOwnerDb((db) => db.query("SELECT 1 FROM sales_reports WHERE started_by = $1", [starter.userId]));
    expect(rows).toEqual([]);
  });

  it("tasks/cancel terminates the run, only for the person who started it", async () => {
    const starter = await join();
    await using workflow = await introspectWorkflow(env.SALES_REPORT);
    const { taskId, run } = await asked(starter, workflow);
    for (const who of [outsider, colleague]) expect((await cancel(who, taskId)).error).toEqual({ code: -32602, message: "Task not found" });
    expect((await get(starter, taskId)).status).toBe("input_required");

    expect((await cancel(starter, taskId)).result).toMatchObject({ resultType: "complete" });
    await run.waitForStatus("terminated");
    expect(await get(starter, taskId)).toMatchObject({ status: "cancelled", statusMessage: "The user cancelled this report." });
    // Cancelling again is harmless, and a late yes doesn't bring it back.
    expect((await cancel(starter, taskId)).error).toBeUndefined();
    expect((await answer(starter, taskId, YES)).error).toBeUndefined();
    expect((await get(starter, taskId)).status).toBe("cancelled");
  });

  it("leaves a report that is already built alone", async () => {
    const starter = await join();
    await using workflow = await introspectWorkflow(env.SALES_REPORT);
    await workflow.modifyAll(async (m) => m.disableRetryDelays());
    const { taskId } = (await generate(starter, { year: 2025 })).result;
    const [run] = await workflow.get();
    await run.waitForStepResult({ name: "save-report" });
    expect((await cancel(starter, taskId)).error).toBeUndefined();
    expect((await get(starter, taskId)).status).toBe("completed");
    // Its run still waits for the approval, and takes it.
    await callConfirmed("approve_report", { report_id: taskId }, admin.token);
    await run.waitForStatus("complete");
    expect((await rowOf(taskId)).status).toBe("published");
  });
});
