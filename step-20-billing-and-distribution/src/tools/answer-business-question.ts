import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import type { TenantContext } from "../tenant";
import { forTenant } from "../db/tenant";
import { hasOrders } from "../sales/has-data";
import { markdownTable, NO_DATA_HINT } from "../sales/format";
import { answerQuestion, QUESTION_NAMES, QUESTIONS, type Question } from "../sales/questions";
import { guard } from "./errors";
import { UntrustedNote } from "./inputs";
import { marked, UNTRUSTED } from "../untrusted";
import { widgetUri } from "../widgets/resources";

const Cell = z.union([z.string(), z.number(), z.null()]);
const AnswerOutput = z.object({
  untrusted_text: UntrustedNote,
  question: z.enum(QUESTION_NAMES),
  title: z.string(),
  year: z.number().int().nullable().describe("The year answered, or null for all years."),
  rows: z.array(z.record(z.string(), Cell)).describe("The answer, one object per row. Money is in the company's currency."),
});

const menu = QUESTION_NAMES.map((name) => `${name} (${QUESTIONS[name].about})`).join("; ");

/**
 * Read-only: answers one of seven named business questions with fixed,
 * parameterized SQL (src/sales/questions.ts). The model never sends SQL.
 */
export function registerAnswerBusinessQuestion(server: McpServer, ctx: TenantContext): void {
  registerAppTool(
    server,
    "answer_business_question",
    {
      title: "Answer a sales question",
      description:
        `Answer a business question about the user's company's sales from the normalized sales database. Pick the question that fits the user's request: ${menu}. ` +
        "In clients that show apps the user sees the answer as a table: say what it means and don't repeat every row. For sales by month, best-selling products or top customers, use get_sales_summary instead, which draws a chart; for several figures or a period such as last quarter, show_dashboard; to see individual orders, list_orders. It only answers these seven questions with fixed queries and never runs SQL you write; if the user asks something else, pick the closest question and say what it covers, or explain that it can't be answered yet.",
      inputSchema: z.strictObject({
        question: z.enum(QUESTION_NAMES).describe("Which question to answer."),
        year: z
          .number({ error: "year must be a whole number such as 2025, or left out for all years." })
          .int({ error: "year must be a whole number such as 2025." })
          .min(2000, { error: "year must be 2000 or later." })
          .max(2100, { error: "year must be 2100 or earlier." })
          .optional()
          .describe("Optional. Only count orders from this calendar year, such as 2025. Leave it out for all years. Ignored by inactive_customers."),
        limit: z
          .number({ error: "limit must be a whole number from 1 to 50." })
          .int({ error: "limit must be a whole number from 1 to 50." })
          .min(1, { error: "limit must be at least 1." })
          .max(50, { error: "limit can be at most 50." })
          .default(10)
          .describe("For ranked questions (inactive_customers, slow_products): how many rows to return. Default 10."),
      }),
      outputSchema: AnswerOutput,
      ...needsScope("sales:read"),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: widgetUri("answer-table") } },
    },
    guard("answer_business_question", async ({ question, year, limit }) => {
      const q: Question = QUESTIONS[question];
      const { rows, hasData } = await forTenant(
        ctx,
        async (db) => ({
          rows: await answerQuestion(db, ctx.orgId, question, year ?? null, limit),
          hasData: await hasOrders(db, ctx.orgId),
        }),
        { readOnly: true },
      );
      const usedYear = q.inputs.includes("year") ? (year ?? null) : null;
      const heading = `${q.title}${usedYear ? ` (${usedYear})` : q.inputs.includes("year") ? " (all years)" : ""}`;
      const text = hasData ? `${heading}\n\n${markdownTable(rows)}` : `${heading}\n\n${NO_DATA_HINT}`;
      return {
        content: [{ type: "text" as const, text: marked(text) }],
        structuredContent: { untrusted_text: UNTRUSTED, question, title: q.title, year: usedYear, rows },
      };
    }),
  );
}
