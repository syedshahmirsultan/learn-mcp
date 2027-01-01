import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import { forTenant } from "../db/tenant";
import { num, productName } from "../inventory/format";
import { MOVEMENT_KINDS, recordMovement } from "../inventory/stock";
import type { TenantContext } from "../tenant";
import { marked, UNTRUSTED } from "../untrusted";
import { guardWrite } from "./errors";
import { lineOf, productId, quantityOf, UntrustedNote } from "./inputs";

const RecordStockMovementOutput = z.object({
  untrusted_text: UntrustedNote,
  product_id: z.number().int(),
  name: z.string(),
  size: z.string(),
  unit: z.string(),
  before: z.number(),
  on_hand: z.number().describe("After this change."),
});

/** Anyone in the company: one change to one product. It only adds a row, and a mistake is put right with a count. */
export function registerRecordStockMovement(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "record_stock_movement",
    {
      title: "Record a stock movement",
      description:
        "Record that some of ONE product came in (received), went out (issued) or was spoiled (damaged). " +
        "Only when the user says that it happened. Don't use it for a purchase order's delivery (receive_delivery) or when somebody counted what is on the shelf (record_stock_counts). " +
        "Each call adds another movement, so never repeat one to be sure: check with list_stock_movements.",
      inputSchema: z.strictObject({
        product_id: productId,
        kind: z.enum(MOVEMENT_KINDS, { error: "kind must be received, issued or damaged." }).describe("received adds to the stock. issued (sold or used) and damaged take away from it."),
        quantity: quantityOf("quantity", 0.001).describe("How much, in the product's own unit. Always positive: kind says which way."),
        note: lineOf("note", 1, 200).optional().describe("Optional. Why, in a few words."),
      }),
      outputSchema: RecordStockMovementOutput,
      ...needsScope("inventory:write"),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    guardWrite(ctx, "record_stock_movement", "list_stock_movements", async (args) => {
      const { product_id, name, size, unit, before, on_hand } = await forTenant(ctx, (db) => recordMovement(db, ctx.orgId, ctx.userId, args));
      const text = `Recorded: ${num(args.quantity)} ${args.kind} for ${productName({ name, size })}. On hand: ${num(before)} before, ${num(on_hand)} ${unit} now.`;
      return { content: [{ type: "text" as const, text: marked(text) }], structuredContent: { untrusted_text: UNTRUSTED, product_id, name, size, unit, before, on_hand } };
    }),
  );
}
