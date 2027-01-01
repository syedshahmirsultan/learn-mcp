import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import { forTenant } from "../db/tenant";
import { table } from "../inventory/format";
import { readSuppliers, Supplier } from "../inventory/suppliers";
import type { TenantContext } from "../tenant";
import { marked, UNTRUSTED } from "../untrusted";
import { guard } from "./errors";
import { lineOf, NextCursor, paging, UntrustedNote } from "./inputs";

const ListSuppliersOutput = z.object({
  untrusted_text: UntrustedNote,
  suppliers: z.array(Supplier),
  matching: z.number().int().describe("How many suppliers match, on all pages."),
  nextCursor: NextCursor,
});

/** Read-only: who the company buys from. */
export function registerListSuppliers(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "list_suppliers",
    {
      title: "List suppliers",
      description:
        "See the company's suppliers: phone number, the day they usually come, how many days a delivery takes, and notes about their terms. " +
        "Use it to find a phone number or a supplier_id. What a supplier sells is in show_stock (each product names its preferred supplier), and orders are in list_purchase_orders.",
      inputSchema: z.strictObject({
        search: lineOf("search", 1, 80).optional().describe("Optional. Part of a supplier's name, in any case."),
        include_inactive: z.boolean().default(false).describe("True: also suppliers the company doesn't use any more."),
        ...paging,
      }),
      outputSchema: ListSuppliersOutput,
      ...needsScope("inventory:read"),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    guard("list_suppliers", async ({ search, include_inactive, limit, cursor }) => {
      const page = await forTenant(ctx, (db) => readSuppliers(db, ctx.orgId, { search, includeInactive: include_inactive }, limit, cursor), { readOnly: true });
      const text = [
        page.matching === 0
          ? search
            ? "No supplier matches this."
            : "Your company has no suppliers yet. A manager can add them with save_supplier."
          : `${page.matching} ${page.matching === 1 ? "supplier" : "suppliers"}. Showing ${page.suppliers.length}.\n\n${table(page.suppliers)}`,
        ...(page.nextCursor ? ["", `There are more: call list_suppliers again with the same filters and cursor "${page.nextCursor}".`] : []),
      ].join("\n");
      return { content: [{ type: "text" as const, text: marked(text) }], structuredContent: { untrusted_text: UNTRUSTED, ...page } };
    }),
  );
}
