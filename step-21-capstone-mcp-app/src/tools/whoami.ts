import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import { COMPANY_ROLES } from "../auth/roles";
import type { TenantContext } from "../tenant";

const WhoAmIOutput = z.object({
  userId: z.string().describe("Your user ID."),
  orgId: z.string().describe("The ID of the company this connection is for."),
  role: z.enum(COMPANY_ROLES).describe("Your role in that company, checked on this request."),
  tier: z.enum(["shared", "dedicated"]).describe("Where the company's data lives: shared tables, or its own database."),
});

/**
 * Shows the ctx the identity the server sees: handy for checking sign-in
 * from Claude or ChatGPT. It takes no input: who you are comes only from the
 * verified token and the membership table, never from the model.
 */
export function registerWhoAmI(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "whoami",
    {
      title: "Who am I",
      description:
        "Show which user this connection signs in as, which company it is for, the user's current role there (staff or manager) and the company's data tier. Use this when the user asks who they are signed in as or which company they are working in.",
      inputSchema: z.strictObject({}),
      outputSchema: WhoAmIOutput,
      ...needsScope("inventory:read"),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => ({
      content: [
        { type: "text" as const, text: `Signed in as user ${ctx.userId}, in company ${ctx.orgId} (${ctx.tier} tier), with the role ${ctx.role}.` },
      ],
      // Only the fields the output schema lists: requestId is for logs, not the model.
      structuredContent: { userId: ctx.userId, orgId: ctx.orgId, role: ctx.role, tier: ctx.tier },
    }),
  );
}
