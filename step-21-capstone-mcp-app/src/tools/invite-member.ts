import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import { COMPANY_ROLES } from "../auth/roles";
import { confirmationInput, confirmFirst } from "../confirm";
import { inviteMember, MemberError } from "../company/members";
import { requiresRole, type TenantContext } from "../tenant";
import { guardWrite, toolError } from "./errors";

const InviteMemberOutput = z.object({
  email: z.string().describe("Who is invited."),
  role: z.enum(COMPANY_ROLES).describe("The role they get when they accept."),
  expiresAt: z.string().describe("When the invitation expires (ISO 8601, UTC)."),
  acceptUrl: z.string().describe("The link to send them. They open it, sign in with this email, and accept."),
  alreadyPending: z.boolean().describe("True if an open invitation already existed and is returned again."),
});

/**
 * Managers only: invite someone to the caller's company. The server sends no
 * email: the tool returns a link for the manager to pass on, and the invitee
 * accepts on the server's own signed-in page, only with a verified email that
 * matches the invitation (see SECURITY.md).
 */
export function registerInviteMember(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "invite_member",
    {
      title: "Invite a person",
      description:
        "Invite someone by email to join the user's company, as staff or as a manager. Only managers of the company may do this; for anyone else it returns a 403 Forbidden error. " +
        "No email is sent: give the user the acceptUrl to pass on. The invitee opens it, signs in (or creates an account) with that same email, and accepts. Their email must be verified first.",
      inputSchema: z.strictObject({
        email: z
          .email({ error: "email must be an email address, such as bilal@example.com." })
          .max(254, { error: "email can be at most 254 characters." })
          .describe("The invitee's email address."),
        role: z.enum(COMPANY_ROLES).default("staff").describe("Their role once they accept. staff can see everything and record stock; a manager can also place orders and manage products, suppliers, people and settings. Defaults to staff: choose manager only when the user says so."),
        ...confirmationInput,
      }),
      outputSchema: InviteMemberOutput,
      // Adds an invitation, changes nothing existing; calling again returns the same open invitation.
      ...needsScope("company:admin"),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    guardWrite(ctx, "invite_member", "invite_member again with the same email (it returns an open invitation instead of making a second)", async (args, call) => {
      const forbidden = requiresRole(ctx, "manager");
      if (forbidden) return toolError(forbidden);
      const { email, role } = args;
      try {
        // Always asked: an invitation lets somebody read the company's records, so
        // it is what an instruction hidden in the data would most like to send.
        const message =
          role === "manager"
            ? `Invite ${email} as a MANAGER of your company. A manager can place purchase orders, change products, suppliers and settings, invite people, and remove them, including you.`
            : `Invite ${email} as staff of your company. Staff can see all its stock, products, suppliers and purchase orders, record stock, and write draft orders.`;
        const stop = await confirmFirst(ctx, call, { tool: "invite_member", args, message, word: email });
        if (stop) return stop;
        const inv = await inviteMember(ctx, email, role);
        const { invitationId: _id, ...out } = inv;
        return {
          content: [
            {
              type: "text" as const,
              text: `${inv.alreadyPending ? "An invitation was already open" : "Invited"} ${inv.email} as ${inv.role}. No email is sent: pass on this link, valid until ${inv.expiresAt}: ${inv.acceptUrl}`,
            },
          ],
          structuredContent: out,
        };
      } catch (err) {
        if (err instanceof MemberError) return toolError(err.message);
        throw err;
      }
    }),
  );
}
