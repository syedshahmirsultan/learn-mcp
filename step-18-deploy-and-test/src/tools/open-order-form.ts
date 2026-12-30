import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import type { TenantContext } from "../tenant";
import { forTenant } from "../db/tenant";
import { orderFormOptions } from "../sales/order-form";
import { CustomerEmail, Line } from "./create-order";
import { guard } from "./errors";
import { UntrustedNote } from "./inputs";
import { marked, oneLine, UNTRUSTED } from "../untrusted";
import { widgetUri } from "../widgets/resources";

const OpenOrderFormOutput = z.object({
  untrusted_text: UntrustedNote,
  customers: z.array(z.object({ name: z.string(), email: z.string(), city: z.string() })),
  products: z.array(z.object({ name: z.string(), category: z.string(), list_price: z.number() })),
  truncated: z.boolean().describe("True when the company has more customers or products than the form lists."),
  prefill: z.object({
    customerEmail: z.string().nullable(),
    items: z.array(z.object({ product: z.string(), quantity: z.number().int() })),
  }),
});

/**
 * Read-only: opens the OrderForm widget (widgets/order-form) with the
 * company's customers and products. It saves NOTHING. The user fills the
 * form and presses "Create order", and the WIDGET then calls create_order
 * through the host (app.callServerTool). create_order itself stays a plain
 * tool, so the model can still record an order directly when the user has
 * given every detail in the chat.
 */
export function registerOpenOrderForm(server: McpServer, ctx: TenantContext): void {
  registerAppTool(
    server,
    "open_order_form",
    {
      title: "Open the order form",
      description:
        "ENTER A NEW ORDER IN A FORM: shows the user an interactive order form to record a new sales order themselves. They pick the customer and products, set quantities, see the total at list prices and press Create order. " +
        "Pick this when the user wants to place, enter, add, start or take an order and hasn't given every detail yet, or asks for a form: 'I need to enter a new order', 'new order for Ayesha', 'open the order form', 'add an order for 5 boxes of green tea'. " +
        "Pass whatever they already said as customerEmail and items, so the form opens filled in. " +
        "This tool saves nothing; the order is only recorded when the user presses Create order in the form, which calls create_order. " +
        "If the user has already given the customer, every product and quantity, and confirmed them, call create_order directly instead. Not for looking at orders (list_orders) or totals (get_sales_summary). " +
        "Clients without apps get the customers and products as text: then ask the user for the details and call create_order.",
      inputSchema: z.strictObject({
        customerEmail: CustomerEmail.optional()
          .describe("Optional. The customer to preselect, by email, if the user named one."),
        items: z
          .array(Line, { error: "items must be a list of { product, quantity }." })
          .max(20, { error: "An order can have at most 20 items." })
          .optional()
          .describe("Optional. Products and quantities the user already mentioned, to fill in the form."),
      }),
      outputSchema: OpenOrderFormOutput,
      // Saves nothing itself, but asks for the write permission now: the app can
      // ask the user for it while the model calls a tool, and not when the
      // form calls create_order later.
      ...needsScope("sales:write"),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: widgetUri("order-form") } },
    },
    guard("open_order_form", async ({ customerEmail, items }) => {
      const options = await forTenant(ctx, (db) => orderFormOptions(db, ctx.orgId), { readOnly: true });
      const prefill = { customerEmail: customerEmail ?? null, items: items ?? [] };
      const text =
        options.products.length === 0
          ? "This company has no products yet, so there's nothing to order."
          : `Opened the order form: ${options.customers.length} customers and ${options.products.length} products to choose from${options.truncated ? " (lists cut short)" : ""}. ` +
            "Nothing is saved until the user presses Create order. " +
            `Products and list prices: ${options.products.map((p) => `${oneLine(p.name)} (${p.list_price})`).join("; ")}.`;
      return { content: [{ type: "text" as const, text: marked(text) }], structuredContent: { untrusted_text: UNTRUSTED, ...options, prefill } };
    }),
  );
}
