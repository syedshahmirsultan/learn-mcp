import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { registerWhoAmI } from "./tools/whoami";
import { registerListCompanyMembers } from "./tools/list-company-members";
import { registerInviteMember } from "./tools/invite-member";
import { registerRemoveMember } from "./tools/remove-member";
import { registerGetCompanySettings } from "./tools/get-company-settings";
import { registerUpdateCompanySettings } from "./tools/update-company-settings";
import { registerGetMyPlan } from "./tools/get-my-plan";
import { registerUpgradePlan } from "./tools/upgrade-plan";
import { registerShowDashboard } from "./tools/show-dashboard";
import { registerOpenReorderForm } from "./tools/open-reorder-form";
import { registerShowStock } from "./tools/show-stock";
import { registerListStockMovements } from "./tools/list-stock-movements";
import { registerListSuppliers } from "./tools/list-suppliers";
import { registerListPurchaseOrders } from "./tools/list-purchase-orders";
import { registerShowPurchaseOrder } from "./tools/show-purchase-order";
import { registerRecordStockMovement } from "./tools/record-stock-movement";
import { registerRecordStockCounts } from "./tools/record-stock-counts";
import { registerSaveDraftOrder } from "./tools/save-draft-order";
import { registerReceiveDelivery } from "./tools/receive-delivery";
import { registerPlacePurchaseOrder } from "./tools/place-purchase-order";
import { registerCancelPurchaseOrder } from "./tools/cancel-purchase-order";
import { registerSaveProducts } from "./tools/save-products";
import { registerSaveSupplier } from "./tools/save-supplier";
import { WIDGETS, widgetDescription } from "./widgets/library";
import { registerEarlierWidgets, registerWidget } from "./widgets/resources";
import { logToolCalls } from "./observe/tool-calls";
import { auditTools } from "./audit";
import { countToolCalls } from "./billing/usage";
import { announceScopes } from "./auth/require-scope";
import { createSkills } from "./skills";
import type { TenantContext } from "./tenant";

/**
 * Builds a brand-new MCP server for ONE request, from ONE verified caller.
 *
 * `ctx` (company, user, current role and plan) is built once per request by
 * the tenant module (src/tenant), from the verified access token and the
 * membership table. Handlers read it from here, never from tool arguments, so
 * the model can't act as someone else or ask about another company.
 *
 * The handler in index.ts calls this factory on every request, so each
 * request gets its own McpServer with its own tools. Nothing here may be
 * stored in module scope: anything that must outlive a request belongs in a
 * store, never in a Worker's memory. Business data lives in Neon Postgres
 * (through Hyperdrive), every row owned by a company (org_id); sign-in,
 * companies and roles live in D1 (AUTH_DB).
 */
export function createServer(ctx: TenantContext): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-21",
    title: "Stockroom Inventory",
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

  // Who you are and the company you work in. Reading is for everyone except
  // the list of people; each manager's tool checks ctx.role, read from D1 on
  // this request. No tool reads env: what it needs from there is passed in.
  registerWhoAmI(server, ctx);
  registerGetCompanySettings(server, ctx);
  registerUpdateCompanySettings(server, ctx);
  registerListCompanyMembers(server, env.AUTH_DB, ctx);
  registerInviteMember(server, ctx);
  registerRemoveMember(server, ctx);
  // The stock, the suppliers and the orders: seeing them is for everyone.
  registerShowStock(server, ctx);
  registerListStockMovements(server, ctx);
  registerListSuppliers(server, ctx);
  registerListPurchaseOrders(server, ctx);
  registerShowPurchaseOrder(server, ctx);
  registerShowDashboard(server, ctx);
  registerOpenReorderForm(server, ctx);
  // Day-to-day work, for staff as well. Each adds to a history or writes a draft.
  registerRecordStockMovement(server, ctx);
  registerRecordStockCounts(server, ctx);
  registerSaveDraftOrder(server, ctx);
  registerReceiveDelivery(server, ctx);
  // Managers only, and confirmed when something saved is changed or cannot be undone.
  registerPlacePurchaseOrder(server, ctx);
  registerCancelPurchaseOrder(server, ctx);
  registerSaveProducts(server, ctx);
  registerSaveSupplier(server, ctx);
  // The company's plan. Neither uses up a call. upgrade_plan (managers only)
  // only opens Stripe's page: the plan changes when Stripe's webhook says so.
  registerGetMyPlan(server, ctx);
  registerUpgradePlan(server, ctx, env.AUTH_DB);

  // Widgets (MCP Apps): ui:// resources a host renders in a sandboxed iframe
  // when a tool that points at them returns. Built by npm run build:widgets.
  // What each one says to the model is in src/widgets/library.ts.
  for (const [name, widget] of Object.entries(WIDGETS)) registerWidget(server, name, widget.title, widgetDescription(widget));
  registerEarlierWidgets(server);

  // Skills (Skills over MCP): the weekly routine, which the model loads on
  // demand (src/skills). Attached before the handler connects the server.
  createSkills().attach(server);

  return server;
}
