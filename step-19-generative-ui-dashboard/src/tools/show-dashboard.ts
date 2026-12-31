import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import { getSettings } from "../company/settings";
import type { TenantContext } from "../tenant";
import { forTenant } from "../db/tenant";
import { todayUtc } from "../sales/create-order";
import { METRIC_NAMES, ORDER_LISTS, readDashboard, type DashboardPart } from "../sales/dashboard";
import { markdownTable, NO_DATA_HINT } from "../sales/format";
import { COMPARE_NAMES, comparedWith, describeRange, namedPeriod, PERIOD_NAMES, periodOf } from "../sales/periods";
import { GROUPING_NAMES } from "../sales/totals";
import { guard, toolError } from "./errors";
import { orderDay, UntrustedNote } from "./inputs";
import { marked, UNTRUSTED } from "../untrusted";
import { PART_CHOICE } from "../widgets/library";
import { widgetUri } from "../widgets/resources";

const limitOf = (max: number, fallback: number) =>
  z
    .number()
    .int()
    .min(1)
    .max(max)
    .optional()
    .describe(`How many rows, 1 to ${max}. Default ${fallback}.`);

const MOST = { kpi: 4, chart: 2, table: 1 } as const;
const ALLOWED =
  `Each part must be one of: {"kind":"kpi","metric":"${METRIC_NAMES.join("|")}"}, ` +
  `{"kind":"chart","by":"${GROUPING_NAMES.join("|")}","limit":1 to 10,"last_12_months":true (only by month)} or ` +
  `{"kind":"table","of":"${ORDER_LISTS.join("|")}","limit":1 to 20}. Numbers, text, HTML and colours can't be given: the server fills those in.`;

const Part = z.union(
  [
    z.strictObject({ kind: z.literal("kpi"), metric: z.enum(METRIC_NAMES).describe("large_orders and target_progress use the company's own settings.") }).describe(PART_CHOICE.kpi),
    z
      .strictObject({
        kind: z.literal("chart"),
        by: z.enum(GROUPING_NAMES).describe("month = a trend; product or customer = a ranking by revenue."),
        limit: limitOf(10, 5).describe("For product and customer: how many, 1 to 10. Default 5."),
        last_12_months: z.boolean().optional().describe("Only by month: show the 12 months up to the end of the period, to put one month or quarter in its trend."),
      })
      .describe(PART_CHOICE.chart),
    z.strictObject({ kind: z.literal("table"), of: z.enum(ORDER_LISTS), limit: limitOf(20, 10) }).describe(PART_CHOICE.table),
  ],
  { error: ALLOWED },
);

const Parts = z
  .array(Part, { error: "parts must be a list of 1 to 6 parts." })
  .min(1, { error: "Ask for at least one part." })
  .max(6, { error: "At most 6 parts fit on one screen. Keep the ones that answer the question." })
  .superRefine((parts, ctx) => {
    for (const [kind, most] of Object.entries(MOST)) {
      if (parts.filter((p) => p.kind === kind).length > most) ctx.addIssue({ code: "custom", message: `At most ${most} ${kind} part${most === 1 ? "" : "s"} fit on one screen.` });
    }
    const names = parts.map((p) => (p.kind === "kpi" ? p.metric : p.kind === "chart" ? `chart by ${p.by}` : "table"));
    const twice = names.find((name, i) => names.indexOf(name) !== i);
    if (twice) ctx.addIssue({ code: "custom", message: `${twice} is asked for twice. Each part goes on the screen once.` });
  });

const RangeOutput = z.object({ from: z.string(), to: z.string(), label: z.string().describe("The dates in words.") });
const Cell = z.union([z.string(), z.number(), z.null()]);
const Message = z.string().nullable().describe("What to say with this part, or why it is empty.");
const DashboardOutput = z.object({
  untrusted_text: UntrustedNote,
  period: RangeOutput.extend({ so_far: z.boolean().describe("true: the period is still running, so its figures will grow. Say so.") }),
  compared_with: RangeOutput.nullable().describe("The earlier dates that change is measured against. For a running period, the same number of days."),
  currency: z.string().nullable().describe("The company's currency, or null if it isn't set. Never guess one."),
  notes: z.array(z.string()).describe("What the user should know about this screen, such as why it is empty."),
  parts: z.array(
    z.union([
      z.object({
        kind: z.literal("kpi"),
        metric: z.enum(METRIC_NAMES),
        title: z.string(),
        format: z.enum(["money", "count", "percent"]),
        value: z.number().nullable().describe("A percent is a fraction: 0.62 is 62%."),
        previous: z.number().nullable(),
        change: z.number().nullable().describe("Against compared_with, as a fraction. null: nothing to compare with."),
        message: Message,
      }),
      z.object({
        kind: z.literal("chart"),
        by: z.enum(GROUPING_NAMES),
        from: z.string(),
        to: z.string(),
        groups: z.number().int().describe("How many there are in all, not just the rows shown."),
        rows: z.array(z.record(z.string(), Cell)),
        message: Message,
      }),
      z.object({
        kind: z.literal("table"),
        of: z.enum(ORDER_LISTS),
        orders: z.array(
          z.object({
            order_no: z.string(),
            order_date: z.string(),
            customer: z.string(),
            city: z.string(),
            products: z.string(),
            lines: z.number().int(),
            units: z.number().int(),
            total: z.number(),
          }),
        ),
        matching: z.object({ orders: z.number().int(), revenue: z.number() }).describe("All that match, not just the rows shown."),
        message: Message,
      }),
    ]),
  ),
});

/**
 * Read-only: one screen with several figures, for one period.
 *
 * The model chooses the period and the parts, from fixed lists. It can't send
 * a number, SQL, HTML or a company: the server turns the period into dates
 * (src/sales/periods.ts) and reads every value in ONE read-only transaction
 * (src/sales/dashboard.ts), so the figures on a screen always agree.
 */
export function registerShowDashboard(server: McpServer, ctx: TenantContext): void {
  registerAppTool(
    server,
    "show_dashboard",
    {
      title: "Show a sales dashboard",
      description:
        "SEE SEVERAL FIGURES ON ONE SCREEN: shows the user a dashboard for ONE period, put together from the parts you choose: KPI cards, charts and an orders table. " +
        "Pick this when the answer needs more than one figure or a comparison with an earlier period: 'how did we do last quarter?', 'are we on track for this month's target?', 'any big orders this month, and who from?', 'how is this year going?'. " +
        "Choose only the parts that answer the question, usually 2 to 5. How did we do: revenue, orders and average_order, a chart by month and one by product. On track: target_progress and revenue. Big orders: large_orders, a chart by customer and a table of large_orders. " +
        "Send the period by name and let the server work out the dates: it knows today's date and the company's financial year. Use from and to only for dates the user named, such as November 2026. " +
        "Call it once per question, not once per part. " +
        "Not for one chart alone (use get_sales_summary), finding orders by customer, product or number (use list_orders), or a full yearly report. It shows what has happened and never a forecast: if the user asks for one, say so. " +
        "In clients that show apps the user sees the screen: add one or two sentences of your own reading, say which dates it covers, and don't repeat every number.",
      inputSchema: z.strictObject({
        period: z.enum(PERIOD_NAMES, { error: `period must be one of ${PERIOD_NAMES.join(", ")}. For other dates leave it out and give from and to.` }).optional()
          .describe("The period by name. Quarters and years are the company's financial ones. Give this, or both from and to."),
        from: orderDay("First day, only without period"),
        to: orderDay("Last day, only without period"),
        compare: z.enum(COMPARE_NAMES, { error: `compare must be one of ${COMPARE_NAMES.join(", ")}.` }).default("previous_period")
          .describe("What the cards compare with. Default previous_period: the month, quarter or days just before."),
        parts: Parts.describe("1 to 6 parts: at most 4 kpi, 2 chart and 1 table, each once. The screen shows cards, then charts, then the table."),
      }),
      outputSchema: DashboardOutput,
      ...needsScope("sales:read"),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: widgetUri("dashboard") } },
    },
    guard("show_dashboard", async ({ period: name, from, to, compare, parts: requests }) => {
      if (name ? from || to : !from || !to) return toolError("Give either period, or both from and to, not a mix.");
      if (from && to && from > to) return toolError(`from (${from}) is after to (${to}). Swap them.`);

      const { settings } = await getSettings(ctx);
      const today = todayUtc();
      const period = name ? namedPeriod(name, today, settings?.fiscalYearStartMonth ?? 1) : periodOf({ from: from!, to: to! }, today);
      if (!period) return toolError(`from (${from}) is in the future: today is ${today}. This tool shows past sales and has no forecast.`);

      const compared = comparedWith(period, compare);
      const rules = { largeFrom: settings?.salesThreshold ?? null, monthlyTarget: settings?.monthlyTarget ?? null };
      const { orders, newestOrder, parts } = await forTenant(ctx, (db) => readDashboard(db, ctx.orgId, period, compared, requests, rules), { readOnly: true });

      const label = `${describeRange(period)}${period.soFar ? ", so far" : ""}`;
      const notes: string[] = [];
      if (!newestOrder) notes.push(NO_DATA_HINT);
      else if (orders === 0) notes.push(`No orders in this period (${period.from} to ${period.to}). Your newest order is from ${newestOrder}.`);
      if (!settings) notes.push("This company has no settings yet, so amounts have no currency and the financial year is taken to start in January.");

      const structuredContent = {
        untrusted_text: UNTRUSTED,
        period: { from: period.from, to: period.to, label, so_far: period.soFar },
        compared_with: compared && { ...compared, label: describeRange(compared) },
        currency: settings?.currency ?? null,
        notes,
        parts,
      };
      return { content: [{ type: "text" as const, text: marked(asText(structuredContent)) }], structuredContent };
    }),
  );
}

/** The same screen in words, for the model and for clients without apps. */
function asText({ period, compared_with, currency, notes, parts }: Pick<z.infer<typeof DashboardOutput>, "period" | "compared_with" | "currency" | "notes"> & { parts: DashboardPart[] }): string {
  const number = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
  const amount = (n: number, format: string) => (format === "percent" ? `${number(n * 100)}%` : format === "money" && currency ? `${currency} ${number(n)}` : number(n));
  const blocks = [`Sales dashboard, ${period.label} (${period.from} to ${period.to})${compared_with ? `, compared with ${compared_with.label}` : ""}`, ...notes];
  const cards = parts.flatMap((p) => {
    if (p.kind !== "kpi") return [];
    if (p.value === null) return [`- ${p.title}: ${p.message}`];
    const change = p.previous === null ? "" : p.change === null ? ` (nothing to compare with: ${amount(p.previous, p.format)} before)` : ` (${p.change >= 0 ? "+" : ""}${number(p.change * 100)}% from ${amount(p.previous, p.format)})`;
    return [`- ${p.title}: ${amount(p.value, p.format)}${change}${p.message ? `, ${p.message}` : ""}`];
  });
  if (cards.length) blocks.push(cards.join("\n"));
  for (const p of parts) {
    if (p.kind === "chart") blocks.push(`Revenue by ${p.by}, ${describeRange(p)}${p.rows.length < p.groups ? `, top ${p.rows.length} of ${p.groups}` : ""}\n\n${p.message ?? markdownTable(p.rows)}`);
    if (p.kind === "table") {
      blocks.push(`${p.of === "orders" ? "Orders" : "Large orders"}, ${p.orders.length} of ${p.matching.orders}, newest first\n\n${p.message ?? markdownTable(p.orders.map((o) => ({ ...o })))}`);
    }
  }
  return blocks.join("\n\n");
}
