import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { accessTokenFor, signUpTestUser, type TestUser } from "./auth";
import { withOwnerDb } from "./owner-db";
import { callTool } from "./rpc";
import { seedDemoInto } from "./sales";

// get_import_status: counts from import_rows, for the caller's own imports only.

describe("get_import_status", { timeout: 180_000 }, () => {
  let ana: TestUser;
  beforeAll(async () => {
    ana = await signUpTestUser("Ana");
    await seedDemoInto(ana.orgId);
  }, 120_000);

  let hash = 0;
  /** An import with `done` rows saved and these rows failed, straight into the tables. */
  async function newImport(who: TestUser, total: number, done: number, reasons: string[], set: { status?: string; refused?: string; ageDays?: number } = {}) {
    return withOwnerDb(async (db) => {
      const { rows } = await db.query(
        `INSERT INTO imports (org_id, created_by, file_hash, total_rows, status, refused_reason, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, now() - make_interval(days => $7)) RETURNING import_id`,
        [who.orgId, who.userId, (++hash).toString(16).padStart(64, "0"), total, set.status ?? "queued", set.refused ?? null, set.ageDays ?? 0],
      );
      const id: string = rows[0].import_id;
      await db.query(
        `INSERT INTO import_rows (org_id, import_id, row_number, order_id)
         SELECT $1, $2, n + 1, (SELECT min(order_id) FROM orders WHERE org_id = $1) FROM generate_series(1, $3::int) AS n`,
        [who.orgId, id, done],
      );
      await db.query(
        `INSERT INTO import_rows (org_id, import_id, row_number, reason)
         SELECT $1, $2, $3::int + 1 + w.n, w.reason FROM unnest($4::text[]) WITH ORDINALITY AS w(reason, n)`,
        [who.orgId, id, done, reasons],
      );
      return id;
    });
  }
  const status = async (who: TestUser, args: object = {}) => (await callTool("get_import_status", args, who.token)).result;

  it("running, with rows waiting", async () => {
    const id = await newImport(ana, 10, 4, ["No product."]);
    const res = await status(ana, { import_id: id });
    expect(res.structuredContent).toMatchObject({ import_id: id, status: "running", finished: false, total_rows: 10, rows_done: 4, rows_failed: 1, rows_waiting: 5 });
    expect(res.structuredContent.failures).toEqual([{ reason: "No product.", count: 1, rows: [6] }]);
    expect(res.content[0].text).toContain("still running");
    expect(res.content[0].text).not.toContain("two days");
  });

  it("finished when every row has a result", async () => {
    const id = await newImport(ana, 3, 3, []);
    const res = await status(ana, { import_id: id });
    expect(res.structuredContent).toMatchObject({ status: "finished", finished: true, rows_done: 3, rows_failed: 0, rows_waiting: 0, failures: [], other_failures: 0 });
  });

  it("refused: finished, with the reason, and the rest never imported", async () => {
    const id = await newImport(ana, 5, 2, [], { status: "refused", refused: "No longer an admin." });
    const res = await status(ana, { import_id: id });
    expect(res.structuredContent).toMatchObject({ status: "refused", finished: true, refused_reason: "No longer an admin.", rows_waiting: 3 });
    expect(res.content[0].text).toContain("No longer an admin. 2 of 5");
  });

  it("stays small with 500 failures: groups them, the most common first", async () => {
    const reasons = Array.from({ length: 500 }, (_, i) => (i < 300 ? 'No product named "Tee".' : `${"Long reason ".repeat(40)}${i}`));
    // The long ones share their first 200 characters, so make some differ early.
    for (let i = 300; i < 330; i++) reasons[i] = `Reason ${i}`;
    const id = await newImport(ana, 500, 0, reasons);
    const res = await status(ana, { import_id: id });
    const s = res.structuredContent;
    expect(s.failures).toHaveLength(10);
    expect(s.failures[0]).toEqual({ reason: 'No product named "Tee".', count: 300, rows: [2, 3, 4, 5, 6] });
    expect(s.failures.reduce((n: number, f: { count: number }) => n + f.count, 0) + s.other_failures).toBe(500);
    expect(res.content[0].text).toContain("and 295 more");
    expect(JSON.stringify(res).length).toBeLessThan(6_000);
  });

  it("without an ID: the user's most recent import", async () => {
    const ben = await signUpTestUser("Ben");
    expect((await status(ben)).content[0].text).toContain("hasn't started any imports");
    await newImport(ben, 1, 0, ["Old"], { ageDays: 5 });
    const newest = await newImport(ben, 1, 0, ["New"]);
    expect((await status(ben)).structuredContent.import_id).toBe(newest);
  });

  it("says so when the waiting rows will never come", async () => {
    const id = await newImport(ana, 2, 1, [], { ageDays: 3 });
    expect((await status(ana, { import_id: id })).content[0].text).toContain("more than two days ago");
  });

  it("a colleague's, another company's and a made-up import all look the same", async () => {
    const person = await signUpTestUser("Colleague");
    await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'admin', ?4)")
      .bind(crypto.randomUUID(), ana.orgId, person.userId, new Date().toISOString())
      .run();
    const colleague = { userId: person.userId, orgId: ana.orgId, token: await accessTokenFor(person.userId, ana.orgId) };
    const id = await newImport(ana, 1, 0, ["Ana's secret"]);
    const answers = [
      await status(colleague, { import_id: id }),
      // The same person signed in to their own company.
      await status(person, { import_id: id }),
      await status(ana, { import_id: crypto.randomUUID() }),
    ];
    for (const a of answers) expect(a).toEqual(answers[2]);
    expect(answers[0].isError).toBe(true);
    expect((await status(colleague)).content[0].text).toContain("hasn't started any imports");
  });
});
