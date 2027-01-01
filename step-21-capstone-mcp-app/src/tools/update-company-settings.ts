import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import { CompanySettings, CURRENCIES, getSettings, inWords, isTimeZone, SettingsIncompleteError, updateSettings, type SettingsChange } from "../company/settings";
import { confirmationInput, confirmFirst } from "../confirm";
import { requiresRole, type TenantContext } from "../tenant";
import { guardWrite, toolError } from "./errors";

/**
 * Managers only: change the company's settings. The role is the caller's role
 * in this company, read from D1 on this request, so a just-demoted manager is
 * refused. The company is the token's; there is no company input.
 */
export function registerUpdateCompanySettings(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "update_company_settings",
    {
      title: "Update company settings",
      description:
        "Change the user's company settings, for everyone in it. Only managers of the company may do this; for anyone else it returns a 403 Forbidden error. " +
        "Send only the fields to change. The first time (when get_company_settings shows none), currency and timeZone are both required. " +
        "Only call this when the user has clearly asked for the new values. Changing the currency doesn't convert any amount that is already saved.",
      inputSchema: z.strictObject({
        currency: z.enum(CURRENCIES).optional().describe(`Optional. The currency for costs and order totals: one of ${CURRENCIES.join(", ")}.`),
        timeZone: z
          .string({ error: "timeZone must be text, such as Asia/Karachi." })
          .max(64, { error: "timeZone can be at most 64 characters." })
          .refine(isTimeZone, { error: "timeZone must be an IANA time zone name, such as Asia/Karachi or Europe/London." })
          .optional()
          .describe("Optional. The company's IANA time zone, such as Asia/Karachi."),
        ...confirmationInput,
      }),
      outputSchema: z.object({ settings: CompanySettings }),
      // It overwrites the current values (destructive), and sending the same
      // values twice leaves the same result (idempotent).
      ...needsScope("company:admin"),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    guardWrite(ctx, "update_company_settings", "get_company_settings", async (args, call) => {
      const forbidden = requiresRole(ctx, "manager");
      if (forbidden) return toolError(forbidden);
      const { confirmation_token: _token, ...change } = args;
      if (change.currency === undefined && change.timeZone === undefined) return toolError("Nothing to change: send currency, timeZone or both.");
      const current = await getSettings(ctx);
      if (!current && (change.currency === undefined || change.timeZone === undefined)) {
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
        const { before, settings } = await updateSettings(ctx, change);
        // The old values, so a mistake can be put right.
        const was = before ? ` Before: ${inWords(before)}.` : "";
        return { content: [{ type: "text" as const, text: `Saved: ${inWords(settings)}.${was}` }], structuredContent: { settings } };
      } catch (err) {
        if (err instanceof SettingsIncompleteError) return toolError(err.message);
        throw err;
      }
    }),
  );
}

const LABELS = { currency: "Currency", timeZone: "Time zone" } as const;

/** One line for each setting that would really change. */
function describeChanges(current: CompanySettings | null, change: SettingsChange): string[] {
  return (["currency", "timeZone"] as const)
    .filter((key) => change[key] !== undefined && change[key] !== current?.[key])
    .map((key) => `- ${LABELS[key]}: ${current?.[key] ?? "none"} becomes ${change[key]}`);
}
