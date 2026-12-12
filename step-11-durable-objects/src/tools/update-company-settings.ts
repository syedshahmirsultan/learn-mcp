import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { CompanySettings, CURRENCIES, SettingsIncompleteError, updateSettings } from "../company/settings";
import { requiresRole, type TenantContext } from "../tenant";
import { guardWrite, toolError } from "./errors";

/**
 * Admin-only: change the company's settings. The role is the caller's role
 * in this company, read from D1 on this request, so a just-demoted admin is
 * refused. The company is the token's; there is no company input.
 */
export function registerUpdateCompanySettings(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "update_company_settings",
    {
      title: "Update company settings",
      description:
        "Change the user's company settings. Only company admins may do this; for anyone else it returns a 403 Forbidden error. " +
        "Send only the fields to change. The first time (when get_company_settings shows none), all three are required. " +
        "Only call this when the user has clearly asked for the new values.",
      inputSchema: z.strictObject({
        currency: z.enum(CURRENCIES).optional().describe(`Optional. The currency the company reports in: one of ${CURRENCIES.join(", ")}.`),
        fiscalYearStartMonth: z
          .number({ error: "fiscalYearStartMonth must be a month number from 1 to 12." })
          .int({ error: "fiscalYearStartMonth must be a whole month number from 1 to 12." })
          .min(1, { error: "fiscalYearStartMonth must be from 1 (January) to 12 (December)." })
          .max(12, { error: "fiscalYearStartMonth must be from 1 (January) to 12 (December)." })
          .optional()
          .describe("Optional. The month the financial year starts: 1 = January, 7 = July."),
        salesThreshold: z
          .number({ error: "salesThreshold must be a number, such as 50000." })
          .min(0, { error: "salesThreshold can't be negative." })
          .max(1_000_000_000, { error: "salesThreshold can be at most 1,000,000,000." })
          .multipleOf(0.01, { error: "salesThreshold can have at most two decimal places." })
          .optional()
          .describe("Optional. Orders at or above this total, in the company's currency, count as large."),
      }),
      outputSchema: z.object({ settings: CompanySettings }),
      // It overwrites the current values (destructive), and sending the same
      // values twice leaves the same result (idempotent).
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    guardWrite(ctx, "update_company_settings", "get_company_settings", async (change) => {
      const forbidden = requiresRole(ctx, "admin");
      if (forbidden) return toolError(forbidden);
      if (Object.values(change).every((v) => v === undefined)) {
        return toolError("Nothing to change: send at least one of currency, fiscalYearStartMonth or salesThreshold.");
      }
      try {
        const settings = await updateSettings(ctx, change);
        return {
          content: [
            {
              type: "text" as const,
              text: `Saved. Currency ${settings.currency}, financial year starts in month ${settings.fiscalYearStartMonth}, large orders from ${settings.salesThreshold} ${settings.currency}.`,
            },
          ],
          structuredContent: { settings },
        };
      } catch (err) {
        if (err instanceof SettingsIncompleteError) return toolError(err.message);
        throw err;
      }
    }),
  );
}
