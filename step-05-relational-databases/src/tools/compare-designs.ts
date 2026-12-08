import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Caller } from "../auth/caller";
import { withReadOnlyDb } from "../db/client";
import { COMPARISON_NAMES, COMPARISONS } from "../sales/compare";
import { markdownTable, NO_DATA_HINT } from "../sales/format";
import { guard } from "./errors";

const Rows = z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()])));
const CompareOutput = z.object({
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
export function registerCompareDesigns(server: McpServer, caller: Caller): void {
  server.registerTool(
    "compare_designs",
    {
      title: "Compare flat and normalized designs",
      description:
        `Ask one question of both the original flat spreadsheet (staging.flat_sales) and the normalized tables, and show where they disagree and why. Questions: ${menu}. ` +
        "Use it when the user asks why the database was normalized, why the old spreadsheet gave wrong or conflicting answers (for example a customer with two cities), or what update, insert or delete anomalies are. For ordinary sales numbers, use answer_business_question instead.",
      inputSchema: z.object({
        question: z.enum(COMPARISON_NAMES).describe("Which question to ask of both designs."),
      }),
      outputSchema: CompareOutput,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    guard("compare_designs", async ({ question }) => {
      const c = COMPARISONS[question];
      const { result, hasData } = await withReadOnlyDb(async (db) => {
        const any = await db.query<{ has: boolean }>(
          "SELECT EXISTS (SELECT 1 FROM staging.flat_sales WHERE org_id = $1) AS has",
          [caller.orgId],
        );
        return { result: await c.run(db, caller.orgId), hasData: any.rows[0].has };
      });
      const text = hasData
        ? [
            c.title,
            `\nDifferences:\n${markdownTable(result.differences)}`,
            `\nWhat this shows:\n${result.anomalies.map((a) => `- ${a}`).join("\n")}`,
          ].join("\n")
        : `${c.title}\n\n${NO_DATA_HINT}`;
      return {
        content: [{ type: "text" as const, text }],
        structuredContent: { question, title: c.title, ...result },
      };
    }),
  );
}
