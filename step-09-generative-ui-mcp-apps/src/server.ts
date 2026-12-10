import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { registerWhoAmI } from "./tools/whoami";
import { registerListCompanyMembers } from "./tools/list-company-members";
import { registerDescribeSchema } from "./tools/describe-schema";
import { registerAnswerBusinessQuestion } from "./tools/answer-business-question";
import { registerCompareDesigns } from "./tools/compare-designs";
import { registerListOrders } from "./tools/list-orders";
import { registerGetSalesSummary } from "./tools/get-sales-summary";
import { registerCreateOrder } from "./tools/create-order";
import { registerListMyCompanies } from "./tools/list-my-companies";
import { registerGetCompanySettings } from "./tools/get-company-settings";
import { registerUpdateCompanySettings } from "./tools/update-company-settings";
import { registerInviteMember } from "./tools/invite-member";
import { registerRemoveMember } from "./tools/remove-member";
import { registerSearchSalesPolicy } from "./tools/search-sales-policy";
import { registerFindProducts } from "./tools/find-products";
import { registerAddPolicyDocument } from "./tools/add-policy-document";
import { registerSchemaResource } from "./resources/schema";
import { registerReviewSales } from "./prompts/review-sales";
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
    name: "learn-mcp-step-08",
    version: "0.5.0",
  });

  // Tools: the model decides when to call these. All read-only except create_order and the admin tools below.
  registerWhoAmI(server, ctx);
  registerListCompanyMembers(server, env.AUTH_DB, ctx);
  registerDescribeSchema(server, ctx);
  registerAnswerBusinessQuestion(server, ctx);
  registerCompareDesigns(server, ctx);
  registerListOrders(server, ctx);
  registerGetSalesSummary(server, ctx);

  // Search by meaning (pgvector): the company's policy rules and products.
  // The question is embedded with bge-m3 and compared only with this
  // company's rows of the same model, inside its own transaction.
  registerSearchSalesPolicy(server, ctx);
  registerFindProducts(server, ctx);

  // The one tool that writes: records an order, in a single transaction.
  registerCreateOrder(server, ctx);

  // The company: which companies you're in, its settings, its members.
  // Reading is for everyone; changing settings and members is admin-only
  // (each tool checks ctx.role, read from D1 on this request).
  registerListMyCompanies(server, ctx);
  registerGetCompanySettings(server, ctx);
  registerUpdateCompanySettings(server, ctx);
  registerInviteMember(server, ctx);
  registerRemoveMember(server, ctx);
  // Admin-only: add or replace a policy document for search_sales_policy.
  registerAddPolicyDocument(server, ctx);

  // Resources: the host application (or the user) decides what to read.
  registerSchemaResource(server, ctx);

  // Prompts: the user picks these, for example as a slash command.
  registerReviewSales(server, ctx);

  return server;
}
