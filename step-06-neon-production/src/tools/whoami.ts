import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Caller } from "../auth/caller";

const WhoAmIOutput = z.object({
  userId: z.string().describe("Your user ID."),
  orgId: z.string().describe("The ID of the company this connection is for."),
  role: z.enum(["admin", "member"]).describe("Your role in that company, checked on this request."),
});

/**
 * Shows the caller the identity the server sees: handy for checking sign-in
 * from Claude or ChatGPT. It takes no input: who you are comes only from the
 * verified token and the membership table, never from the model.
 */
export function registerWhoAmI(server: McpServer, caller: Caller): void {
  server.registerTool(
    "whoami",
    {
      title: "Who am I",
      description:
        "Show which user this connection signs in as, which company it is for, and the user's current role there (admin or member). Use this when the user asks who they are signed in as or which company they are working in.",
      inputSchema: z.object({}),
      outputSchema: WhoAmIOutput,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => ({
      content: [
        { type: "text" as const, text: `Signed in as user ${caller.userId}, in company ${caller.orgId}, with the role ${caller.role}.` },
      ],
      structuredContent: { ...caller },
    }),
  );
}
