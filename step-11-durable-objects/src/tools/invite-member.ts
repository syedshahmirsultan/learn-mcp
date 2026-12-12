import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { inviteMember, MemberError } from "../company/members";
import { requiresRole, type TenantContext } from "../tenant";
import { guardWrite, toolError } from "./errors";

const InviteMemberOutput = z.object({
  email: z.string().describe("Who is invited."),
  role: z.enum(["admin", "member"]).describe("The role they get when they accept."),
  expiresAt: z.string().describe("When the invitation expires (ISO 8601, UTC)."),
  acceptUrl: z.string().describe("The link to send them. They open it, sign in with this email, and accept."),
  alreadyPending: z.boolean().describe("True if an open invitation already existed and is returned again."),
});

/**
 * Admin-only: invite someone to the caller's company. The server sends no
 * email: the tool returns a link for the admin to pass on, and the invitee
 * accepts on the server's own signed-in page, only with a verified email that
 * matches the invitation (see TENANCY.md).
 */
export function registerInviteMember(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "invite_member",
    {
      title: "Invite a member",
      description:
        "Invite someone by email to join the user's company, as a member or an admin. Only company admins may do this; for anyone else it returns a 403 Forbidden error. " +
        "No email is sent: give the user the acceptUrl to pass on. The invitee opens it, signs in (or creates an account) with that same email, and accepts. Their email must be verified first.",
      inputSchema: z.strictObject({
        email: z
          .email({ error: "email must be an email address, such as bilal@khanstationers.pk." })
          .max(254, { error: "email can be at most 254 characters." })
          .describe("The invitee's email address."),
        role: z.enum(["member", "admin"]).default("member").describe("Their role once they accept. Defaults to member."),
      }),
      outputSchema: InviteMemberOutput,
      // Adds an invitation, changes nothing existing; calling again returns the same open invitation.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    guardWrite(ctx, "invite_member", "invite_member again with the same email (it returns an open invitation instead of making a second)", async ({ email, role }) => {
      const forbidden = requiresRole(ctx, "admin");
      if (forbidden) return toolError(forbidden);
      try {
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
