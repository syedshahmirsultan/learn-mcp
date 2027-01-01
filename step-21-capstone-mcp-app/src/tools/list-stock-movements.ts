import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import { namesOf } from "../company/members";
import { forTenant } from "../db/tenant";
import { num, productName, table } from "../inventory/format";
import { readMovements, REASONS } from "../inventory/stock";
import type { TenantContext } from "../tenant";
import { marked, UNTRUSTED } from "../untrusted";
import { guard } from "./errors";
import { NextCursor, paging, productId, UntrustedNote } from "./inputs";

const ListStockMovementsOutput = z.object({
  untrusted_text: UntrustedNote,
  product: z.object({ product_id: z.number().int(), name: z.string(), size: z.string(), unit: z.string(), on_hand: z.number() }),
  movements: z.array(
    z.object({
      at: z.string().describe("ISO 8601, UTC"),
      quantity: z.number().describe("What was added (positive) or taken away (negative). For a count: the difference it found, which can be 0."),
      reason: z.enum(REASONS),
      note: z.string().nullable(),
      order_number: z.string().nullable().describe("The purchase order a delivery came from."),
      by: z.string().describe("Who recorded it."),
    }),
  ),
  nextCursor: NextCursor,
});

/** Read-only: why one product's stock is what it is. */
export function registerListStockMovements(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "list_stock_movements",
    {
      title: "List stock movements",
      description:
        "See the history of ONE product's stock, newest first: every delivery, issue, damage and count, who recorded it and when. " +
        "Use it when the user asks why a figure is what it is, or whether something was recorded already. Get the product_id from show_stock. " +
        "The changes add up to on_hand. They can't be edited: a mistake is put right with a new count (record_stock_counts).",
      inputSchema: z.strictObject({ product_id: productId, ...paging }),
      outputSchema: ListStockMovementsOutput,
      ...needsScope("inventory:read"),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    guard("list_stock_movements", async ({ product_id, limit, cursor }) => {
      const { product, movements: rows, nextCursor } = await forTenant(ctx, (db) => readMovements(db, ctx.orgId, product_id, limit, cursor), { readOnly: true });
      const names = await namesOf(ctx, rows.map((m) => m.userId));
      const movements = rows.map(({ userId, movement_id: _id, ...m }) => ({ ...m, by: names.get(userId) ?? "someone who isn't in the company now" }));
      const text = [
        `${productName(product)}: ${num(product.on_hand)} ${product.unit} on hand.`,
        "",
        movements.length ? table(movements) : "Nothing has been recorded for it yet.",
        ...(nextCursor ? ["", `There are more: call list_stock_movements again with cursor "${nextCursor}".`] : []),
      ].join("\n");
      return { content: [{ type: "text" as const, text: marked(text) }], structuredContent: { untrusted_text: UNTRUSTED, product: { product_id, ...product }, movements, nextCursor } };
    }),
  );
}
