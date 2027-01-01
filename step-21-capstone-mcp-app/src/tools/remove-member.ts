import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import { COMPANY_ROLES } from "../auth/roles";
import { confirmationInput, confirmFirst } from "../confirm";
import { findMember, MemberError, removeMember } from "../company/members";
import { requiresRole, type TenantContext } from "../tenant";
import { guardWrite, toolError } from "./errors";

/**
 * Managers only: remove someone from the caller's company. They lose access on
 * their very next call, because every request re-reads membership.
 */
export function registerRemoveMember(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "remove_member",
    {
      title: "Remove a person",
      description:
        "Remove a person, by email, from the user's company. They lose access to the company's data on their next request. Only managers of the company may do this; for anyone else it returns a 403 Forbidden error. " +
        "You can't remove yourself. Only call this when the user has clearly asked to remove that exact person; confirm the email first.",
      inputSchema: z.strictObject({
        email: z
          .email({ error: "email must be an email address." })
          .max(254, { error: "email can be at most 254 characters." })
          .describe("The email of the member to remove, as list_company_members shows it."),
        ...confirmationInput,
      }),
      outputSchema: z.object({
        email: z.string().describe("Who was removed."),
        role: z.enum(COMPANY_ROLES).describe("The role they had."),
      }),
      ...needsScope("company:admin"),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    guardWrite(ctx, "remove_member", "list_company_members", async (args, call) => {
      const forbidden = requiresRole(ctx, "manager");
      if (forbidden) return toolError(forbidden);
      try {
        const member = await findMember(ctx, args.email);
        const message = `Remove ${member.email} (${member.role}) from your company. They lose access at once, and can only come back with a new invitation.`;
        const stop = await confirmFirst(ctx, call, { tool: "remove_member", args, message, word: member.email });
        if (stop) return stop;

        const removed = await removeMember(ctx, args.email);
        return {
          content: [{ type: "text" as const, text: `Removed ${removed.email} (${removed.role}) from the company. They lose access on their next request.` }],
          structuredContent: removed,
        };
      } catch (err) {
        if (err instanceof MemberError) return toolError(err.message);
        throw err;
      }
    }),
  );
}
