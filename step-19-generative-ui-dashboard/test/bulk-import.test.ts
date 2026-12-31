import { env } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CsvError, fileHash, MAX_BYTES, MAX_ROWS, parseOrdersCsv } from "../src/imports/csv";
import type { OrderImportMessage } from "../src/imports/queue";
import { accessTokenFor, signUpTestUser, type TestUser } from "./auth";
import { withOwnerDb } from "./owner-db";
import { callConfirmed, rpc } from "./rpc";

// bulk_import_orders: checks the CSV, records the import, and puts the rows on
// the queue. The queue is replaced by a recorder here, so each test sees
// exactly what was sent. Saving the orders is the consumer's job, not the tool's.

const HEADER = "order_date,customer_email,product,quantity,unit_price";
const row = (n: number) => `2025-11-03,ayesha@khanstationers.pk,"Tea, green ${n}",3,680`;
const file = (rows: number, from = 0) => [HEADER, ...Array.from({ length: rows }, (_, i) => row(from + i))].join("\n");
// Every test needs a file no other test has used: the same file is imported once.
let next = 0;
const newFile = (rows: number) => file(rows, (next += 1000));

describe("parseOrdersCsv", () => {
  const problem = (csv: string) => {
    try {
      parseOrdersCsv(csv);
    } catch (err) {
      if (err instanceof CsvError) return err.message;
      throw err;
    }
    throw new Error("the CSV was accepted");
  };

  it("reads quoted values, any column order and case, and numbers rows as a spreadsheet does", () => {
    const csv = '﻿Product,QUANTITY,customer_email,order_date\r\n"Tape, 2"" wide",3, a@b.pk ,2025-11-03\r\n\r\n,,,\r\n"Two\nlines",1,c@d.pk,2025-11-04';
    expect(parseOrdersCsv(csv)).toEqual([
      { row: 2, product: 'Tape, 2" wide', quantity: "3", customer_email: "a@b.pk", order_date: "2025-11-03" },
      // Rows 3 and 4 are blank: skipped, but counted.
      { row: 5, product: "Two\nlines", quantity: "1", customer_email: "c@d.pk", order_date: "2025-11-04" },
    ]);
  });

  it("marks a row with the wrong number of values, and keeps the others", () => {
    const rows = parseOrdersCsv(`${HEADER}\n2025-11-03,a@b.pk,Tea, green,3,680\n${row(1)}`);
    expect(rows[0]).toMatchObject({ row: 2, product: "", problem: expect.stringContaining("6 values but the header has 5") });
    expect(rows[1].problem).toBeUndefined();
  });

  it("refuses a file it can't import, and says what to fix", () => {
    expect(problem("  \n")).toContain("is empty");
    expect(problem(HEADER)).toContain("no rows");
    expect(problem("order_date,product\n2025-11-03,Tea")).toContain("missing: customer_email, quantity");
    expect(problem(`${HEADER},company\n${row(1)},other`)).toContain('not allowed: "company"');
    expect(problem(`${HEADER},quantity\n${row(1)},3`)).toContain('repeated: "quantity"');
    expect(problem(HEADER.replaceAll(",", ";"))).toContain("separated by commas");
    expect(problem(`${HEADER}\n2025-11-03,a@b.pk,"Tea,3,680`)).toContain("row 2");
    expect(problem(`${HEADER}\n2025-11-03,a@b.pk,"Tea" green,3,680`)).toContain("double quotes");
    expect(problem(`${HEADER}\n2025-11-03,a@b.pk,Tea\u0000,3,680`)).toContain("control characters");
  });

  it("accepts exactly the limits, and nothing above them", () => {
    expect(parseOrdersCsv(file(MAX_ROWS))).toHaveLength(MAX_ROWS);
    expect(problem(file(MAX_ROWS + 1))).toContain(`${MAX_ROWS + 1} rows; the limit is ${MAX_ROWS}`);
    // Bytes, not characters: each of these letters is two bytes.
    const wide = `${HEADER}\n2025-11-03,a@b.pk,${"é".repeat(MAX_BYTES / 2)},3,680`;
    expect(wide.length).toBeLessThan(MAX_BYTES);
    expect(problem(wide)).toContain("bytes; the limit is 50,000");
  });

  it("gives the same file the same fingerprint, whatever its line endings", async () => {
    const csv = file(3);
    expect(await fileHash(csv)).toMatch(/^[0-9a-f]{64}$/);
    expect(await fileHash(`﻿${csv.replaceAll("\n", "\r\n")}\r\n`)).toBe(await fileHash(csv));
    expect(await fileHash(csv.replace("680", "681"))).not.toBe(await fileHash(csv));
  });
});

describe("bulk_import_orders", { timeout: 180_000 }, () => {
  let admin: TestUser;
  let sent: OrderImportMessage[];
  let sendBatch: ReturnType<typeof recordSends>;

  const recordSends = () =>
    vi.spyOn(env.ORDER_IMPORTS, "sendBatch").mockImplementation(async (messages) => {
      sent.push(...[...messages].map((m) => m.body as OrderImportMessage));
      return undefined as never;
    });

  const run = async (csv: string, user = admin) => (await callConfirmed("bulk_import_orders", { csv }, user.token)).result;
  const importsOf = (orgId: string) =>
    withOwnerDb(async (db) => (await db.query("SELECT import_id, created_by, total_rows, status FROM imports WHERE org_id = $1 ORDER BY created_at", [orgId])).rows);

  async function colleague(role: "admin" | "member"): Promise<TestUser> {
    const user = await signUpTestUser("Colleague");
    await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, ?4, ?5)")
      .bind(crypto.randomUUID(), admin.orgId, user.userId, role, new Date().toISOString())
      .run();
    return { userId: user.userId, orgId: admin.orgId, token: await accessTokenFor(user.userId, admin.orgId) };
  }

  beforeAll(async () => {
    admin = await signUpTestUser("Importer");
  });
  beforeEach(() => {
    sent = [];
    sendBatch = recordSends();
  });
  afterEach(() => {
    sendBatch.mockRestore();
  });

  it("says what it does in its annotations: writes, only adds, safe to repeat", async () => {
    const { tools } = (await rpc(1, "tools/list", {}, undefined, admin.token)).result;
    expect(tools.find((t: { name: string }) => t.name === "bulk_import_orders").annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
  });

  it("records the import, sends 120 rows as 50 + 50 + 20 in the tenant envelope, and returns the ID", async () => {
    const result = await run(newFile(120));
    expect(result.isError).toBeFalsy();
    const { import_id, total_rows, already_started } = result.structuredContent;
    expect({ total_rows, already_started }).toEqual({ total_rows: 120, already_started: false });
    expect(result.content[0].text).toContain("NOT saved yet");

    expect(await importsOf(admin.orgId)).toContainEqual({ import_id, created_by: admin.userId, total_rows: 120, status: "queued" });

    expect(sendBatch).toHaveBeenCalledTimes(1);
    expect(sent.map((m) => m.rows.length)).toEqual([50, 50, 20]);
    // Every row once, in order: the first data row is row 2.
    expect(sent.flatMap((m) => m.rows.map((r) => r.row))).toEqual(Array.from({ length: 120 }, (_, i) => i + 2));
    for (const m of sent) {
      expect(m.importId).toBe(import_id);
      // Company and user, and no role: the consumer must look that up again.
      expect(m.tenant).toEqual({ orgId: admin.orgId, userId: admin.userId, requestId: expect.any(String) });
    }
    expect(sent[0].rows[0]).toMatchObject({ order_date: "2025-11-03", customer_email: "ayesha@khanstationers.pk", quantity: "3", unit_price: "680" });
  });

  it("the biggest allowed file stays inside the queue's limits", async () => {
    // Quotes are the worst case: each becomes two characters in the message.
    const start = `${HEADER}\n`;
    const line = (n: number) => `2025-11-03,a${n}@b.pk,"${'""'.repeat(25)}",3,680`;
    let csv = start;
    for (let n = 0; n < MAX_ROWS && csv.length + line(n).length + 1 <= MAX_BYTES; n++) csv += `${line(n)}\n`;
    expect((await run(csv)).isError).toBeFalsy();
    const sizes = sent.map((m) => new TextEncoder().encode(JSON.stringify(m)).length);
    expect(sent.length).toBeLessThanOrEqual(100);
    expect(Math.max(...sizes)).toBeLessThan(128_000);
    expect(sizes.reduce((a, b) => a + b, 0)).toBeLessThan(256_000);
  });

  it("the same file again returns the same import and sends nothing", async () => {
    const csv = newFile(3);
    const first = await run(csv);
    sent = [];
    const again = await run(csv.replaceAll("\n", "\r\n"));
    expect(again.structuredContent).toEqual({ ...first.structuredContent, already_started: true });
    expect(sent).toEqual([]);
  });

  it("the same file twice at the same moment is one import", async () => {
    const csv = newFile(3);
    const [one, two] = await Promise.all([run(csv), run(csv)]);
    expect(one.structuredContent.import_id).toBe(two.structuredContent.import_id);
    // Both may send: the messages name the same import and rows, so it's harmless.
    expect(new Set(sent.map((m) => m.importId))).toEqual(new Set([one.structuredContent.import_id]));
  });

  it("if the queue fails, says so, and the next call continues the SAME import", async () => {
    const csv = newFile(60);
    sendBatch.mockRejectedValueOnce(new Error("Too Many Requests"));
    const failed = await run(csv);
    expect(failed.isError).toBe(true);
    expect(failed.content[0].text).toContain("call bulk_import_orders again with exactly the same CSV");
    const waiting = (await importsOf(admin.orgId)).filter((i) => i.status === "sending");
    expect(waiting).toHaveLength(1);

    const retried = await run(csv);
    expect(retried.structuredContent).toEqual({ import_id: waiting[0].import_id, total_rows: 60, already_started: false });
    expect(sent.map((m) => m.rows.length)).toEqual([50, 10]);
    expect((await importsOf(admin.orgId)).find((i) => i.import_id === waiting[0].import_id).status).toBe("queued");
  });

  it("a bad file records nothing and sends nothing", async () => {
    const before = (await importsOf(admin.orgId)).length;
    for (const csv of ["order_date,product\n2025-11-03,Tea", file(MAX_ROWS + 1), `${HEADER},org_id\n${row(1)},x`]) {
      const result = await run(csv);
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("Nothing was imported");
    }
    // Too long for the schema, and a company as an extra argument.
    expect((await run("x".repeat(MAX_BYTES + 1))).isError).toBe(true);
    expect((await callConfirmed("bulk_import_orders", { csv: newFile(1), org_id: "org_other" }, admin.token)).result.isError).toBe(true);
    expect(sent).toEqual([]);
    expect(await importsOf(admin.orgId)).toHaveLength(before);
  });

  it("refuses a member, and an admin demoted a moment ago", async () => {
    const member = await colleague("member");
    const other = await colleague("admin");
    const csv = newFile(2);
    expect((await run(csv, member)).content[0].text).toMatch(/^403 Forbidden/);
    await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ?1 AND organizationId = ?2").bind(other.userId, admin.orgId).run();
    expect((await run(csv, other)).content[0].text).toMatch(/^403 Forbidden/);
    expect(sent).toEqual([]);
  });

  it("a colleague's copy of the same file is not sent again", async () => {
    const other = await colleague("admin");
    const csv = newFile(2);
    const first = await run(csv);
    sent = [];
    const second = await run(csv, other);
    expect(second.isError).toBe(true);
    expect(second.content[0].text).toContain("colleague");
    expect(JSON.stringify(second)).not.toContain(first.structuredContent.import_id);
    expect(sent).toEqual([]);
  });

  it("another company can import the same file: its own import, and no sign of the first", async () => {
    const other = await signUpTestUser("Other company");
    const csv = newFile(2);
    const mine = await run(csv);
    sent = [];
    const theirs = await run(csv, other);
    expect(theirs.structuredContent.already_started).toBe(false);
    expect(theirs.structuredContent.import_id).not.toBe(mine.structuredContent.import_id);
    expect(sent.map((m) => m.tenant.orgId)).toEqual([other.orgId]);
    expect(await importsOf(other.orgId)).toHaveLength(1);
  });

  it("the connector can't change whose import it is, or delete one", async () => {
    const { rows } = await withOwnerDb((db) =>
      db.query(
        `SELECT has_table_privilege('stockroom_app', 'imports', 'DELETE') AS del,
                array_agg(a.attname::text ORDER BY a.attname) FILTER (WHERE has_column_privilege('stockroom_app', 'imports', a.attname, 'UPDATE')) AS updatable
           FROM pg_attribute a WHERE a.attrelid = 'imports'::regclass AND a.attnum > 0 AND NOT a.attisdropped`,
      ),
    );
    expect(rows).toEqual([{ del: false, updatable: ["refused_reason", "status"] }]);
  });
});
