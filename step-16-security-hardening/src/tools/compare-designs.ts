import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import type { TenantContext } from "../tenant";
import { forTenant } from "../db/tenant";
import { hasFlatSales } from "../sales/has-data";
import { COMPARISON_NAMES, COMPARISONS } from "../sales/compare";
import { markdownTable, NO_DATA_HINT } from "../sales/format";
import { guard } from "./errors";
import { UntrustedNote } from "./inputs";
import { marked, UNTRUSTED } from "../untrusted";

const Rows = z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()])));
const CompareOutput = z.object({
  untrusted_text: UntrustedNote,
  question: z.enum(COMPARISON_NAMES),
  title: z.string(),
  flat: Rows.describe("The answer from the flat spreadsheet, staging.flat_sales."),
  normalized: Rows.describe("The answer from the normalized tables."),
  differences: Rows.describe("Where the two designs disagree. Empty when they agree."),
  anomalies: z.array(z.string()).describe("What the differences show about the flat design."),
});

const menu = COMPARISON_NAMES.map((name) => `${name} (${COMPARISONS[name].about})`).join("; ");

/**
 * Read-only: one question asked of the flat spreadsheet and of the
 * normalized tables, with the differences and the anomalies they reveal.
 */
export function registerCompareDesigns(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "compare_designs",
    {
      title: "Compare flat and normalized designs",
      description:
        `Ask one question of both the original flat spreadsheet (staging.flat_sales) and the normalized tables, and show where they disagree and why. Questions: ${menu}. ` +
        "Use it when the user asks why the database was normalized, why the old spreadsheet gave wrong or conflicting answers (for example a customer with two cities), or what update, insert or delete anomalies are. For ordinary sales numbers, use answer_business_question instead.",
      inputSchema: z.strictObject({
        question: z.enum(COMPARISON_NAMES).describe("Which question to ask of both designs."),
      }),
      outputSchema: CompareOutput,
      ...needsScope("sales:read"),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    guard("compare_designs", async ({ question }) => {
      const c = COMPARISONS[question];
      const { result, hasData } = await forTenant(
        ctx,
        async (db) => ({ result: await c.run(db, ctx.orgId), hasData: await hasFlatSales(db, ctx.orgId) }),
        { readOnly: true },
      );
      const text = hasData
        ? [
            c.title,
            `\nDifferences:\n${markdownTable(result.differences)}`,
            `\nWhat this shows:\n${result.anomalies.map((a) => `- ${a}`).join("\n")}`,
          ].join("\n")
        : `${c.title}\n\n${NO_DATA_HINT}`;
      return {
        content: [{ type: "text" as const, text: marked(text) }],
        structuredContent: { untrusted_text: UNTRUSTED, question, title: c.title, ...result },
      };
    }),
  );
}
