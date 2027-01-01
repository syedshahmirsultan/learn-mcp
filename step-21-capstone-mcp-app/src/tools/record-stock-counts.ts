import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import { forTenant } from "../db/tenant";
import { table } from "../inventory/format";
import { recordCounts } from "../inventory/stock";
import type { TenantContext } from "../tenant";
import { marked, UNTRUSTED } from "../untrusted";
import { guardWrite } from "./errors";
import { eachOnce, lineOf, productId, quantityOf, UntrustedNote } from "./inputs";

const RecordStockCountsOutput = z.object({
  untrusted_text: UntrustedNote,
  counts: z.array(
    z.object({
      product_id: z.number().int(),
      name: z.string(),
      size: z.string(),
      unit: z.string(),
      before: z.number().describe("What the records said."),
      on_hand: z.number().describe("What was counted, and is on hand now."),
      difference: z.number(),
    }),
  ),
});

/** Anyone in the company: what is really on the shelf. Sending the same counts again adds differences of 0, so the stock stays the same. */
export function registerRecordStockCounts(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "record_stock_counts",
    {
      title: "Record stock counts",
      description:
        "Save what somebody COUNTED on the shelf, for up to 50 products at once. It sets each product's stock to the counted figure and keeps the difference in its history. " +
        "This is how the shop keeps its stock right, because it doesn't record every sale. Use it for a first count too, and to put a wrong record right. " +
        "Only figures the user gives you: never fill in one they didn't count. Get each product_id from show_stock.",
      inputSchema: z.strictObject({
        counts: z
          .array(z.strictObject({ product_id: productId, counted: quantityOf("counted", 0).describe("How much is there, in the product's own unit. 0 means that there is none left.") }))
          .min(1, { error: "counts needs at least one product." })
          .max(50, { error: "counts can have at most 50 products. Send the rest in another call." })
          .refine(eachOnce, { error: "counts has the same product_id twice. Send each product once, with its total." }),
        note: lineOf("note", 1, 200).optional().describe("Optional. A note for all of these counts."),
      }),
      outputSchema: RecordStockCountsOutput,
      ...needsScope("inventory:write"),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    guardWrite(ctx, "record_stock_counts", "show_stock", async ({ counts: input, note }) => {
      const counts = (await forTenant(ctx, (db) => recordCounts(db, ctx.orgId, ctx.userId, input, note))).map(({ product_id, name, size, unit, before, on_hand, difference }) => ({ product_id, name, size, unit, before, on_hand, difference }));
      const text = `Saved ${counts.length} ${counts.length === 1 ? "count" : "counts"}.\n\n${table(counts)}\n\nTo see what to buy now, use open_reorder_form.`;
      return { content: [{ type: "text" as const, text: marked(text) }], structuredContent: { untrusted_text: UNTRUSTED, counts } };
    }),
  );
}
