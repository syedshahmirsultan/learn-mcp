import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { registerWhoAmI } from "./tools/whoami";
import { registerListCompanyMembers } from "./tools/list-company-members";
import { registerDescribeSchema } from "./tools/describe-schema";
import { registerAnswerBusinessQuestion } from "./tools/answer-business-question";
import { registerCompareDesigns } from "./tools/compare-designs";
import { registerListOrders } from "./tools/list-orders";
import { registerGetSalesSummary } from "./tools/get-sales-summary";
import { registerShowDashboard } from "./tools/show-dashboard";
import { registerListRecentEvents } from "./tools/list-recent-events";
import { registerCreateOrder } from "./tools/create-order";
import { registerOpenOrderForm } from "./tools/open-order-form";
import { registerBulkImportOrders } from "./tools/bulk-import-orders";
import { registerGetImportStatus } from "./tools/get-import-status";
import { registerStartSalesReport } from "./tools/start-sales-report";
import { registerGenerateSalesReport } from "./tools/generate-sales-report";
import { showOneReportTool } from "./tools/one-report-tool";
import { registerGetReportStatus } from "./tools/get-report-status";
import { registerApproveReport } from "./tools/approve-report";
import { registerAddToDraft } from "./tools/add-to-draft";
import { registerViewDraft } from "./tools/view-draft";
import { registerClearDraft } from "./tools/clear-draft";
import { registerSubmitDraft } from "./tools/submit-draft";
import { registerGetMyPlan } from "./tools/get-my-plan";
import { registerUpgradePlan } from "./tools/upgrade-plan";
import { registerListMyCompanies } from "./tools/list-my-companies";
import { registerGetCompanySettings } from "./tools/get-company-settings";
import { registerUpdateCompanySettings } from "./tools/update-company-settings";
import { registerUpdateCompanyPlaybook } from "./tools/update-company-playbook";
import { registerInviteMember } from "./tools/invite-member";
import { registerRemoveMember } from "./tools/remove-member";
import { registerSearchSalesPolicy } from "./tools/search-sales-policy";
import { registerFindProducts } from "./tools/find-products";
import { registerAddPolicyDocument } from "./tools/add-policy-document";
import { registerSchemaResource } from "./resources/schema";
import { WIDGETS, widgetDescription } from "./widgets/library";
import { registerEarlierWidgets, registerWidget } from "./widgets/resources";
import { registerReviewSales } from "./prompts/review-sales";
import { createSkills } from "./skills";
import { attachTasks } from "./tasks";
import { attachEvents } from "./events";
import { embedderFromEnv } from "./embeddings/embed";
import { logToolCalls } from "./observe/tool-calls";
import { auditTools } from "./audit";
import { countToolCalls } from "./billing/usage";
import { announceScopes } from "./auth/require-scope";
import type { TenantContext } from "./tenant";

/**
 * Builds a brand-new MCP server for ONE request, from ONE verified caller.
 *
 * `ctx` (company, user, current role and tier) is built once per request by
 * the tenant module (src/tenant), from the verified access token and the
 * membership table. Handlers read it from here,
 * never from tool arguments, so the model can't act as someone else or ask
 * about another company.
 *
 * The handler in index.ts calls this factory on every request, so each
 * request gets its own McpServer with its own tools, resources and prompts.
 * Nothing here may be stored in module scope: anything that must outlive a
 * request belongs in a store, never in a Worker's memory. Sales data lives in
 * Neon Postgres (through Hyperdrive), every row owned by a company (org_id);
 * sign-in, companies and roles live in D1 (AUTH_DB).
 */
export function createServer(ctx: TenantContext): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-21",
    version: "1.0.0",
  });

  // Before the first tool: every call of one registered below is logged and
  // traced (src/observe), is checked against the company's plan and counted
  // (src/billing/usage.ts), and is in the audit log. In this order, so a call
  // over the plan's limit is logged but never touches the database again.
  logToolCalls(server, ctx);
  countToolCalls(server, ctx);
  auditTools(server, ctx);
  announceScopes(server);
  // Each app sees the one report tool that fits it, with or without Tasks.
  showOneReportTool(server);

  // Built here and passed in, so no tool imports the Worker's env: a tool that
  // could read env could also reach a database binding and skip the tenant router.
  const embedder = embedderFromEnv(env);

  // Tools: the model decides when to call these. All read-only except create_order, bulk_import_orders, the draft tools and the admin tools below.
  registerWhoAmI(server, ctx);
  registerListCompanyMembers(server, env.AUTH_DB, ctx);
  registerDescribeSchema(server, ctx);
  registerAnswerBusinessQuestion(server, ctx);
  registerCompareDesigns(server, ctx);
  registerListOrders(server, ctx);
  registerGetSalesSummary(server, ctx);
  // Several figures on one screen, from parts the model chooses.
  registerShowDashboard(server, ctx);

  // Search by meaning (pgvector): the company's policy rules and products.
  // The question is embedded with bge-m3 and compared only with this
  // company's rows of the same model, inside its own transaction.
  registerSearchSalesPolicy(server, ctx, embedder);
  registerFindProducts(server, ctx, embedder);

  // Writes: records an order and its events, in a single transaction. The
  // queue is only told that there is something to publish.
  registerCreateOrder(server, ctx, env.EVENT_DELIVERIES);
  // The MCP Events extension: events/list, poll, subscribe and unsubscribe.
  attachEvents(server, ctx, env.EVENT_DELIVERIES);
  // The same events as a plain tool, for apps without the extension.
  registerListRecentEvents(server, ctx);
  // Admin-only: past orders from a CSV. It only puts the rows on the queue; the
  // Worker's queue consumer saves the orders later. Like the embedder, the
  // queue is passed in, so the tool never sees the Worker's env.
  registerBulkImportOrders(server, ctx, env.ORDER_IMPORTS);
  registerGetImportStatus(server, ctx);
  // A yearly sales report, built in the background by the generate_sales_report
  // Workflow (src/reports). Like the queue, the Workflow binding is passed in.
  // generate_sales_report answers with an MCP task where the client supports
  // Tasks; the tasks/ methods follow it. start_sales_report and
  // get_report_status do the same job for every other client. Each client is
  // shown only the one that fits it (src/tools/one-report-tool.ts).
  registerGenerateSalesReport(server, ctx, env.SALES_REPORT);
  attachTasks(server, ctx, env.SALES_REPORT);
  registerStartSalesReport(server, ctx, env.SALES_REPORT);
  registerGetReportStatus(server, ctx, env.SALES_REPORT);
  // Admin-only: sends the approval event the waiting run publishes on.
  registerApproveReport(server, ctx, env.SALES_REPORT);
  // Read-only: shows the order form widget; the WIDGET calls create_order when the user submits.
  registerOpenOrderForm(server, ctx);
  // An order built over several calls. The draft lives in the user's own
  // UserState Durable Object (src/state); submit_draft saves it to Neon.
  registerAddToDraft(server, ctx);
  registerViewDraft(server, ctx);
  registerClearDraft(server, ctx);
  registerSubmitDraft(server, ctx, env.EVENT_DELIVERIES);

  // The company: which companies you're in, its settings, its members.
  // Reading is for everyone; changing settings and members is admin-only
  // (each tool checks ctx.role, read from D1 on this request).
  registerListMyCompanies(server, ctx);
  registerGetCompanySettings(server, ctx);
  registerUpdateCompanySettings(server, ctx);
  // Admin-only: the company sales playbook, served back as the company-playbook skill.
  registerUpdateCompanyPlaybook(server, ctx);
  registerInviteMember(server, ctx);
  registerRemoveMember(server, ctx);
  // The company's plan. Neither uses up a call. upgrade_plan (admin-only) only
  // opens Stripe's page: the plan changes when Stripe's webhook says so.
  registerGetMyPlan(server, ctx);
  registerUpgradePlan(server, ctx, env.AUTH_DB);
  // Admin-only: add or replace a policy document for search_sales_policy.
  registerAddPolicyDocument(server, ctx, embedder);

  // Resources: the host application (or the user) decides what to read.
  registerSchemaResource(server, ctx);

  // Widgets (MCP Apps): ui:// resources a host renders in a sandboxed iframe
  // when a tool that points at them returns. Built by npm run build:widgets.
  // What each one says to the model is in src/widgets/library.ts.
  for (const [name, widget] of Object.entries(WIDGETS)) registerWidget(server, name, widget.title, widgetDescription(widget));
  registerEarlierWidgets(server);

  // Prompts: the user picks these, for example as a slash command.
  registerReviewSales(server, ctx);

  // Skills (Skills over MCP): know-how the model loads on demand, such as
  // monthly-sales-review. The extension answers skills/list and skills/get
  // and serves the skill files; src/skills decides which skills this caller
  // may see, and caches every result as private. Attached before the
  // handler connects the server.
  createSkills(ctx).attach(server);

  return server;
}
