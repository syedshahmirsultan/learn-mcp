import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import { forTenant } from "../db/tenant";
import { Dashboard, OVERVIEW, PARTS, readDashboard } from "../inventory/dashboard";
import { money, num, productName, table } from "../inventory/format";
import type { TenantContext } from "../tenant";
import { marked, UNTRUSTED } from "../untrusted";
import { widgetUri } from "../widgets/resources";
import { guard } from "./errors";
import { UntrustedNote } from "./inputs";

/** Read-only: several figures on one screen. The model picks the parts from a fixed list and can't send a figure. */
export function registerShowDashboard(server: McpServer, ctx: TenantContext): void {
  registerAppTool(
    server,
    "show_dashboard",
    {
      title: "Show the stockroom dashboard",
      description:
        "SEE HOW THE STOCKROOM IS DOING: key figures on one screen, with no product picked out: stock value, low items, products not counted lately, open and late orders, and what is used most. " +
        "Pick this when the user asks for the state of things or for a figure: 'how is the stockroom doing?', 'how much money is in our stock?', 'what sells fastest?', 'what should we count today?', 'give me this morning's overview'. " +
        "Leave show out for the overview. For a narrower question ask only for the parts that answer it, such as stock_value, count_list, or most_used with days. Call it once per question, not once per part. " +
        "Not for WHICH products are low or how much there is of one (use show_stock), for buying (use open_reorder_form), or for finding an order (use list_purchase_orders). " +
        "It knows costs, not selling prices, so it can't show sales, profit or a forecast: say so if the user asks. " +
        "In apps that show screens the user sees all of this: add one or two sentences about what needs attention, and don't repeat every number.",
      inputSchema: z.strictObject({
        show: z
          .array(z.enum(PARTS, { error: `Each part must be one of ${PARTS.join(", ")}.` }))
          .min(1, { error: "show needs at least one part. Leave it out for the overview." })
          .max(PARTS.length)
          .refine((parts) => new Set(parts).size === parts.length, { error: "show has the same part twice. Send each part once." })
          .default(OVERVIEW)
          .describe("The parts to show. Left out: the overview. low_list, count_list (what to count next) and open_order_list add short tables of up to 10 rows."),
        days: z
          .union([z.literal(7), z.literal(30), z.literal(90)], { error: "days must be 7, 30 or 90." })
          .default(30)
          .describe("Only for most_used: how many days to look back, 7, 30 or 90. Default 30."),
      }),
      outputSchema: Dashboard.extend({ untrusted_text: UntrustedNote }),
      ...needsScope("inventory:read"),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: widgetUri("dashboard") } },
    },
    guard("show_dashboard", async ({ show, days }) => {
      const d = await forTenant(ctx, (db) => readDashboard(db, ctx.orgId, show, days), { readOnly: true });
      return { content: [{ type: "text" as const, text: marked(asText(d)) }], structuredContent: { untrusted_text: UNTRUSTED, ...d } };
    }),
  );
}

/** The same screen in words, for the model and for apps without screens. */
function asText(d: Dashboard): string {
  const blocks = ["The stockroom now:"];
  if (d.cards.length) blocks.push(d.cards.map((c) => `- ${c.title}: ${c.format === "money" ? money(c.value, d.currency) : num(c.value)}${c.note ? ` (${c.note})` : ""}`).join("\n"));
  if (d.most_used) blocks.push(`Used most in the last ${d.days} days (issued, damaged or found missing at a count)\n\n${table(d.most_used.map((p) => ({ product: productName(p), quantity: p.quantity, unit: p.unit })))}`);
  if (d.low_list) blocks.push(`Low items, ${d.low_list.products.length} of ${d.low_list.total}\n\n${table(d.low_list.products.map((p) => ({ product: productName(p), on_hand: p.on_hand, unit: p.unit, reorder_point: p.reorder_point, on_order: p.on_order, supplier: p.supplier })))}`);
  if (d.count_list) blocks.push(`To count, ${d.count_list.products.length} of ${d.count_list.total} that nobody counted in 7 days. Save what the user counts with record_stock_counts.\n\n${table(d.count_list.products.map((p) => ({ product_id: p.product_id, product: productName(p), on_hand_by_records: p.on_hand, unit: p.unit, last_counted: p.last_counted?.slice(0, 10) ?? "never" })))}`);
  if (d.open_order_list) blocks.push(`Open orders, ${d.open_order_list.orders.length} of ${d.open_order_list.total}\n\n${table(d.open_order_list.orders.map((o) => ({ order: o.order_number, supplier: o.supplier, expected_on: o.expected_on, late: o.late, total: o.total })))}`);
  return blocks.join("\n\n");
}
