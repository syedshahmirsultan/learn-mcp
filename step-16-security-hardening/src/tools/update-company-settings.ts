import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import { confirmationInput, confirmFirst } from "../confirm";
import { CompanySettings, CURRENCIES, describeTarget, savedSettings, SettingsIncompleteError, updateSettings, type SettingsChange } from "../company/settings";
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
        "Send only the fields to change. The first time (when get_company_settings shows none), currency, fiscalYearStartMonth and salesThreshold are all required. " +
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
          .describe("Optional. Orders at or above this total, in the company's currency, count as large. This is about ONE order; for a month's sales use monthlyTarget."),
        monthlyTarget: z
          .number({ error: "monthlyTarget must be a number, such as 500000, or null for no target." })
          .min(0.01, { error: "monthlyTarget must be more than 0. Send null to remove the target." })
          .max(100_000_000_000, { error: "monthlyTarget can be at most 100,000,000,000." })
          .multipleOf(0.01, { error: "monthlyTarget can have at most two decimal places." })
          .nullable()
          .optional()
          .describe(
            "Optional. The company's sales target for each calendar month, in its currency. When an order takes a month to this amount, the event sales.threshold_reached is sent, once. A month that is already past it sends nothing. null removes the target.",
          ),
        ...confirmationInput,
      }),
      outputSchema: z.object({ settings: CompanySettings }),
      // It overwrites the current values (destructive), and sending the same
      // values twice leaves the same result (idempotent).
      ...needsScope("company:admin"),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    guardWrite(ctx, "update_company_settings", "get_company_settings", async (args, call) => {
      const forbidden = requiresRole(ctx, "admin");
      if (forbidden) return toolError(forbidden);
      const { confirmation_token: _token, ...change } = args;
      if (Object.values(change).every((v) => v === undefined)) {
        return toolError("Nothing to change: send at least one of currency, fiscalYearStartMonth, salesThreshold or monthlyTarget.");
      }
      const current = await savedSettings(ctx);
      if (!current && (change.currency === undefined || change.fiscalYearStartMonth === undefined || change.salesThreshold === undefined)) {
        return toolError(new SettingsIncompleteError().message); // before asking the user to confirm it
      }
      const changes = describeChanges(current, change);
      // The same settings again change nothing.
      if (changes.length > 0) {
        const message = ["Change your company's settings, for everyone in it:", ...changes].join("\n");
        const stop = await confirmFirst(ctx, call, { tool: "update_company_settings", args, message, word: "change" });
        if (stop) return stop;
      }
      try {
        const settings = await updateSettings(ctx, change);
        return {
          content: [
            {
              type: "text" as const,
              text: `Saved. Currency ${settings.currency}, financial year starts in month ${settings.fiscalYearStartMonth}, large orders from ${settings.salesThreshold} ${settings.currency}, ${describeTarget(settings)}.`,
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

const LABELS = { currency: "Currency", fiscalYearStartMonth: "Financial year starts in month", salesThreshold: "Large order from", monthlyTarget: "Monthly sales target" } as const;

/** One line for each setting that would really change. */
function describeChanges(current: CompanySettings | null, change: SettingsChange): string[] {
  return (Object.keys(LABELS) as (keyof typeof LABELS)[])
    .filter((key) => change[key] !== undefined && change[key] !== (current?.[key] ?? null))
    .map((key) => `- ${LABELS[key]}: ${current?.[key] ?? "none"} becomes ${change[key] ?? "none"}`);
}
