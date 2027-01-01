import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import { CompanySettings, getSettings, inWords } from "../company/settings";
import type { TenantContext } from "../tenant";
import { guard } from "./errors";

const GetCompanySettingsOutput = z.object({
  settings: CompanySettings.nullable().describe("The company's settings, or null if a manager hasn't set them yet."),
});

/** Anyone in the company may read its settings. */
export function registerGetCompanySettings(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "get_company_settings",
    {
      title: "Get company settings",
      description:
        "Show the user's company settings: the currency for costs and order totals, and the time zone its days are counted in. " +
        "Use these when presenting money or dates. If they aren't set yet, say so; don't assume a currency.",
      inputSchema: z.strictObject({}),
      outputSchema: GetCompanySettingsOutput,
      ...needsScope("inventory:read"),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    guard("get_company_settings", async () => {
      const settings = await getSettings(ctx);
      const text = settings
        ? `The company's settings: ${inWords(settings)}.`
        : "This company has no settings yet. A manager of the company can set them with update_company_settings.";
      return { content: [{ type: "text" as const, text }], structuredContent: { settings } };
    }),
  );
}
