import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import { lookAhead, PlanLimitError, giveBack, takeUsage } from "../billing/usage";
import { confirmationInput, confirmFirst } from "../confirm";
import { forTenant } from "../db/tenant";
import { CsvError, fileHash, MAX_BYTES, MAX_ROWS, parseOrdersCsv, type CsvRow } from "../imports/csv";
import { IMPORT_ROLE, sendRows, type ImportQueue } from "../imports/queue";
import { findImportOfFile, markQueued, startImport } from "../imports/store";
import { requiresRole, type TenantContext } from "../tenant";
import { guardWrite, logFailure, toolError } from "./errors";

const Output = z.object({
  import_id: z.string().describe("The import's ID. get_import_status takes it."),
  total_rows: z.number().int().describe("Rows handed over for importing. Not a count of orders saved."),
  already_started: z.boolean().describe("true when this exact file was imported before: this is that import, and nothing was sent again."),
});

/**
 * Admin-only: starts a bulk import of past orders.
 *
 * 1. Check the file: size, header, quoting (src/imports/csv.ts).
 * 2. Record the import in Neon, for the caller's company, and count its rows
 *    against the plan, under the import's own ID, so a retry never counts twice.
 * 3. Put the rows on the queue, 50 to a message, and mark the import queued.
 * 4. Answer with the import ID. The orders are saved later, by the Worker's
 *    queue consumer.
 *
 * The import is recorded BEFORE anything is sent, so the consumer can always
 * find the import a message belongs to. If sending fails in between, the
 * import stays "sending", and calling again with the same file sends the rows
 * again for the SAME import.
 *
 * Admins only, because an import can set the prices of past orders, which
 * create_order never allows.
 */
export function registerBulkImportOrders(server: McpServer, ctx: TenantContext, queue: ImportQueue): void {
  server.registerTool(
    "bulk_import_orders",
    {
      title: "Import orders from CSV",
      description:
        "Start importing PAST orders from CSV text into the user's company, in the background. Only company admins may do this; for anyone else it returns a 403 Forbidden error. " +
        "Each CSV row becomes one order with one product. It returns an import ID straight away, BEFORE the orders are saved: tell the user the import has started, not that it is done, and use get_import_status to see how it went. " +
        "Rows with mistakes (an unknown customer or product, a bad date) fail on their own and don't stop the others. " +
        `At most ${MAX_ROWS} rows and ${MAX_BYTES / 1000} KB per call; split a bigger file. ` +
        "Only call this when the user has given the CSV and clearly asked to import it. Pass their text exactly as given: never invent, correct or leave out rows. " +
        "Rows count towards the imported rows of the company's plan, also the ones that fail. " +
        "The same file is never imported twice, so if a call fails it is safe to call again with the same text. For one new order, use create_order.",
      inputSchema: z.strictObject({
        csv: z
          .string({ error: "csv must be the CSV file's text." })
          .min(1, { error: "csv can't be empty." })
          // A first, cheap limit. The exact one, in bytes, is in parseOrdersCsv.
          .max(MAX_BYTES, { error: `csv can be at most ${MAX_BYTES} characters. Split the file into smaller ones, each with the header row.` })
          .describe(
            "The CSV text, starting with a header row. Columns, in any order: order_date (YYYY-MM-DD), customer_email, product (exact name), quantity, and optionally unit_price (the price paid; the current list price if empty). " +
              'Example: order_date,customer_email,product,quantity,unit_price\\n2025-11-03,ayesha@khanstationers.pk,"Green Tea (100 bags)",3,680',
          ),
        ...confirmationInput,
      }),
      outputSchema: Output,
      // It writes (not read-only), but only ADDS orders (not destructive).
      // The same file again changes nothing more (idempotent). It touches only
      // this server's own queue and database (not open-world).
      ...needsScope("company:admin"),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    guardWrite(ctx, "bulk_import_orders", "get_import_status", async (args, call) => {
      const { csv } = args;
      const forbidden = requiresRole(ctx, IMPORT_ROLE);
      if (forbidden) return toolError(forbidden);

      let rows: CsvRow[];
      try {
        rows = parseOrdersCsv(csv);
      } catch (err) {
        if (err instanceof CsvError) return toolError(`${err.message} Nothing was imported.`);
        throw err;
      }

      const unreachable = (err: unknown) => {
        logFailure("bulk_import_orders", err);
        return toolError(
          "bulk_import_orders could not reach the database just now, so no rows were sent for importing. Wait a moment and call it again with exactly the same CSV: it is safe, the same file is never imported twice. If it keeps failing, tell the user the sales service is unavailable.",
        );
      };
      const hash = await fileHash(csv);
      // A file we already have was counted the first time, so only a new one is checked against the plan.
      let usage = "";
      try {
        if (!(await forTenant(ctx, (db) => findImportOfFile(db, ctx.orgId, hash), { readOnly: true }))) {
          const ahead = await lookAhead(ctx, "importedRows", rows.length);
          if (ahead.refusal !== null) return toolError(ahead.refusal);
          usage = ahead.line;
        }
      } catch (err) {
        return unreachable(err);
      }

      const priced = rows.filter((r) => r.unit_price).length;
      const dates = rows.map((r) => r.order_date).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
      const message = [
        `Import ${count(rows.length)} from this file. Each valid row becomes one order in your company${dates.length ? `, dated ${dates[0]} to ${dates.at(-1)}` : ""}.`,
        `${count(priced)} set${priced === 1 ? "s" : ""} the price paid. The rest use today's list price.`,
        "No tool can change or remove imported orders. A file that was already imported is not imported again.",
        usage,
      ]
        .filter(Boolean)
        .join("\n");
      const stop = await confirmFirst(ctx, call, { tool: "bulk_import_orders", args, message, word: "import" });
      if (stop) return stop;

      let started: Awaited<ReturnType<typeof startImport>>;
      let counted: string | undefined;
      try {
        // Recorded and counted, or neither.
        started = await forTenant(ctx, async (db) => {
          const found = await startImport(db, ctx.orgId, { userId: ctx.userId, fileHash: hash, totalRows: rows.length });
          if (found.record.status === "sending" && found.record.created_by === ctx.userId) {
            const refusal = await takeUsage(ctx, "importedRows", rows.length, found.record.import_id);
            if (refusal) throw new PlanLimitError(refusal);
            if (found.isNew) counted = found.record.import_id;
          }
          return found;
        });
      } catch (err) {
        if (err instanceof PlanLimitError) return toolError(err.message);
        // Counted, but perhaps not saved. If it was saved, the next call counts it again.
        if (counted) await giveBack(ctx, counted);
        return unreachable(err);
      }

      const { record, isNew } = started;
      if (!isNew) {
        if (record.created_by !== ctx.userId) {
          return toolError("A colleague in this company has already started importing exactly this file, so nothing was sent again. Ask the user to check with their colleagues before importing a changed copy.");
        }
        if (record.status === "refused") {
          return toolError(
            "This exact file was imported before and that import was stopped part-way, so nothing was sent again. Some of its orders may already be saved: check with get_import_status, then import a file with only the missing rows.",
          );
        }
        if (record.status === "queued") {
          return result(record.import_id, record.total_rows, true, `This exact file was already imported, as import ${record.import_id} (${count(record.total_rows)}). Nothing was sent again. get_import_status shows how it went.`);
        }
        // "sending": an earlier call was cut off, so send the rows (again).
      }

      try {
        await sendRows(queue, ctx, record.import_id, rows);
      } catch (err) {
        logFailure("bulk_import_orders", err);
        return toolError(
          `Import ${record.import_id} was recorded, but its rows could not all be sent for importing. Wait a moment and call bulk_import_orders again with exactly the same CSV: it continues the same import, and no order is recorded twice. If it keeps failing, tell the user the import service is unavailable.`,
        );
      }

      // The rows are on the queue, so from here on this is a success. If this
      // update fails, the import only looks unsent, and sending again is harmless.
      try {
        await forTenant(ctx, (db) => markQueued(db, ctx.orgId, record.import_id));
      } catch (err) {
        logFailure("bulk_import_orders", err);
      }
      return result(
        record.import_id,
        rows.length,
        false,
        `Started import ${record.import_id}: ${count(rows.length)} handed over for importing in the background. The orders are NOT saved yet, and rows with mistakes will fail. Check with get_import_status in about a minute.`,
      );
    }),
  );
}

const count = (rows: number) => `${rows} row${rows === 1 ? "" : "s"}`;

function result(import_id: string, total_rows: number, already_started: boolean, text: string) {
  return { content: [{ type: "text" as const, text }], structuredContent: { import_id, total_rows, already_started } };
}
