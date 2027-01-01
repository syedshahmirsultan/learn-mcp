import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import { confirmationInput, confirmFirst } from "../confirm";
import { forTenant } from "../db/tenant";
import { DAYS, findSupplier, saveSupplier, Supplier, supplierChanges } from "../inventory/suppliers";
import { requiresRole, type TenantContext } from "../tenant";
import { marked, oneLine, UNTRUSTED } from "../untrusted";
import { guardWrite, toolError } from "./errors";
import { lineOf, supplierId, UntrustedNote } from "./inputs";

const SaveSupplierOutput = z.object({ untrusted_text: UntrustedNote, supplier: Supplier, added: z.boolean().describe("True for a new supplier, false for one that was there.") });

/**
 * Managers only. A new supplier is added at once. Overwriting a saved one is
 * confirmed first: a changed phone number would send the owner's next order,
 * and maybe their money, to somebody else.
 */
export function registerSaveSupplier(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "save_supplier",
    {
      title: "Save a supplier",
      description:
        "Add a supplier, or change one. Only managers of the company may do this; for anyone else it returns a 403 Forbidden error. " +
        "To add one, send its name and what the user told you. To change one, send supplier_id (from list_suppliers) and only the fields that change. " +
        "A name that is saved already changes that supplier instead of adding a second. active: false keeps it in old orders, but no new order can go to it.",
      inputSchema: z.strictObject({
        supplier_id: supplierId.optional().describe("The supplier to change, from list_suppliers. Leave out to add one."),
        name: lineOf("name", 1, 120).optional().describe("Needed for a new supplier."),
        phone: z
          .string({ error: "phone must be text." })
          .trim()
          .regex(/^[+]?[0-9][0-9 ()-]{2,38}$/, { error: "phone must be a phone number: digits, spaces, dashes and brackets, 3 to 40 characters, such as +92 300 0000000." })
          .optional(),
        visit_day: z.enum(DAYS).optional().describe("Optional. The weekday they usually come."),
        lead_days: z.number({ error: "lead_days must be a whole number." }).int({ error: "lead_days must be a whole number." }).min(0, { error: "lead_days can't be negative." }).max(365, { error: "lead_days can be at most 365." }).optional().describe("Optional. Days from the order to the delivery: 1 means the next day."),
        notes: lineOf("notes", 1, 500).optional().describe("Optional. Their terms, or anything to remember. Replaces the old notes."),
        active: z.boolean().optional().describe("Optional. false when the company doesn't buy from them any more."),
        ...confirmationInput,
      }),
      outputSchema: SaveSupplierOutput,
      ...needsScope("purchasing:manage"),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    guardWrite(ctx, "save_supplier", "list_suppliers", async (args, call) => {
      const forbidden = requiresRole(ctx, "manager");
      if (forbidden) return toolError(forbidden);
      const { confirmation_token: _token, ...input } = args;
      const current = await forTenant(ctx, (db) => findSupplier(db, ctx.orgId, input), { readOnly: true });
      const changes = current ? supplierChanges(current, input) : [];
      if (current && changes.length > 0) {
        const shown = (v: string | number | boolean | null) => (v === null ? "none" : v === true ? "yes" : v === false ? "no" : oneLine(String(v), 500));
        const message = [`Change the supplier ${oneLine(current.name)} (supplier_id ${current.supplier_id}):`, ...changes.map((c) => `- ${c.field.replaceAll("_", " ")}: ${shown(c.from)} becomes ${shown(c.to)}`)].join("\n");
        const stop = await confirmFirst(ctx, call, { tool: "save_supplier", args, message, word: "change" });
        if (stop) return stop;
      }
      const { supplier, added } = await forTenant(ctx, (db) => saveSupplier(db, ctx.orgId, input));
      const said = added ? "Added" : changes.length ? "Changed" : "Nothing to change for";
      return { content: [{ type: "text" as const, text: marked(`${said} ${oneLine(supplier.name)}, supplier_id ${supplier.supplier_id}.`) }], structuredContent: { untrusted_text: UNTRUSTED, supplier, added } };
    }),
  );
}
