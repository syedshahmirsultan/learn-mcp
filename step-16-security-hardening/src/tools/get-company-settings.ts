import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import { CompanySettings, describeTarget, getSettings } from "../company/settings";
import type { TenantContext } from "../tenant";
import { guard } from "./errors";

const GetCompanySettingsOutput = z.object({
  settings: CompanySettings.nullable().describe("The company's settings, or null if an admin hasn't set them yet."),
});

/** Anyone in the company may read its settings. */
export function registerGetCompanySettings(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "get_company_settings",
    {
      title: "Get company settings",
      description:
        "Show the user's company settings: the currency it reports in, the month its financial year starts, the amount from which one order counts as large, and the monthly sales target, if there is one. " +
        "Use these when presenting money or financial-year figures. If they aren't set yet, say so; don't assume a currency.",
      inputSchema: z.strictObject({}),
      outputSchema: GetCompanySettingsOutput,
      ...needsScope("sales:read"),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    guard("get_company_settings", async () => {
      const { settings } = await getSettings(ctx);
      const text = settings
        ? `Currency ${settings.currency}, financial year starts in month ${settings.fiscalYearStartMonth}, large orders from ${settings.salesThreshold} ${settings.currency}, ${describeTarget(settings)}.`
        : "This company has no settings yet. A company admin can set them with update_company_settings.";
      return { content: [{ type: "text" as const, text }], structuredContent: { settings } };
    }),
  );
}
