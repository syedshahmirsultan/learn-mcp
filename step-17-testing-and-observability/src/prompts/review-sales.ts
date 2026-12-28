import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant";

/**
 * review_sales: a prompt the USER picks (for example as a slash command).
 * It only builds a message; the work happens through the read-only tools.
 */

// Prompt arguments arrive as strings only.
const Year = z
  .string()
  .trim()
  .regex(/^20\d\d$/, { error: "must be a year such as 2025." })
  .optional()
  .describe("Optional. The year to review, such as 2025. Leave it out for all years.");

export function buildReviewSalesText(year?: string): string {
  const period = year ? `for ${year}` : "across all years";
  const yearArg = year ? `, with year ${year}` : "";
  const dates = year ? `, from ${year}-01-01 to ${year}-12-31` : "";
  return [
    `Give me a short review of my company's sales ${period}.`,
    "",
    `1. Call get_sales_summary by month${dates}${year ? "" : ", with limit 50"} to see the trend.`,
    `2. Call it by product and by customer${dates}, then answer_business_question with revenue_by_category${yearArg}.`,
    "3. Call answer_business_question with inactive_customers to find customers to follow up.",
    "4. Write five or six bullet points: the trend, what sells, who buys, and one suggested action. Quote the numbers you were given.",
    "",
    "Only use numbers the tools return. If a tool says there is no sales data, say so and stop.",
  ].join("\n");
}

/**
 * The prompt reads no company data itself: it only builds text, and the tools
 * it names run under the same tenant context. It still takes the context, so
 * every handler is registered the same way and a later prompt that does read
 * data can't be added without one.
 */
export function registerReviewSales(server: McpServer, _ctx: TenantContext): void {
  server.registerPrompt(
    "review_sales",
    {
      title: "Review my sales",
      description: "A short review of your company's sales: trend, top products, best customers and who to follow up.",
      argsSchema: z.object({ year: Year }),
    },
    ({ year }) => ({
      description: year ? `Review sales for ${year}` : "Review sales across all years",
      messages: [{ role: "user", content: { type: "text", text: buildReviewSalesText(year) } }],
    }),
  );
}
