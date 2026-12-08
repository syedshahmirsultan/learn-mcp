import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { registerWhoAmI } from "./tools/whoami";
import { registerListCompanyMembers } from "./tools/list-company-members";
import { registerDescribeSchema } from "./tools/describe-schema";
import { registerAnswerBusinessQuestion } from "./tools/answer-business-question";
import { registerCompareDesigns } from "./tools/compare-designs";
import { registerSchemaResource } from "./resources/schema";
import { registerReviewSales } from "./prompts/review-sales";
import type { Caller } from "./auth/caller";

/**
 * Builds a brand-new MCP server for ONE request, from ONE verified caller.
 *
 * `caller` (user, company and current role) is built in index.ts from the
 * verified access token and the membership table. Handlers read it from here,
 * never from tool arguments, so the model can't act as someone else or ask
 * about another company.
 *
 * The handler in index.ts calls this factory on every request, so each
 * request gets its own McpServer with its own tools, resources and prompts.
 * Nothing here may be stored in module scope: anything that must outlive a
 * request belongs in a store, never in a Worker's memory. Sales data lives in
 * Neon Postgres (DATABASE_URL), every row owned by a company (org_id);
 * sign-in, companies and roles live in D1 (AUTH_DB).
 */
export function createServer(caller: Caller): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-05",
    version: "0.5.0",
  });

  // Tools: the model decides when to call these. All read-only.
  registerWhoAmI(server, caller);
  registerListCompanyMembers(server, env.AUTH_DB, caller);
  registerDescribeSchema(server, caller);
  registerAnswerBusinessQuestion(server, caller);
  registerCompareDesigns(server, caller);

  // Resources: the host application (or the user) decides what to read.
  registerSchemaResource(server, caller);

  // Prompts: the user picks these, for example as a slash command.
  registerReviewSales(server);

  return server;
}
