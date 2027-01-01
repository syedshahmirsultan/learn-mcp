import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import { asCompanyRole, COMPANY_ROLES } from "../auth/roles";
import { requiresRole, type TenantContext } from "../tenant";
import { guard, toolError } from "./errors";
import { UntrustedNote } from "./inputs";
import { marked, oneLine, UNTRUSTED } from "../untrusted";

const Member = z.object({
  name: z.string().describe("The member's name."),
  email: z.string().describe("The member's email address."),
  role: z.enum(COMPANY_ROLES).describe("Their role in the company."),
  joinedAt: z.string().describe("When they joined the company (ISO 8601, UTC)."),
});

const ListCompanyMembersOutput = z.object({
  untrusted_text: UntrustedNote,
  members: z.array(Member).describe("Everyone in the company, managers first, then by name."),
});

/**
 * Managers only: who is in the caller's company. Shows a role check at work.
 *
 * The company is the one this connection is for (from the verified token) and
 * the role is the caller's current role (looked up in D1 on this request), so
 * there is no input at all: the model can't ask about another company, and a
 * user demoted a second ago is already refused.
 */
export function registerListCompanyMembers(server: McpServer, db: D1Database, ctx: TenantContext): void {
  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List everyone in the user's company with their name, email, role (staff or manager) and when they joined. Only managers of the company may use this; for anyone else it returns a 403 Forbidden error. Use it when a manager asks who works with them here.",
      inputSchema: z.strictObject({}),
      outputSchema: ListCompanyMembersOutput,
      ...needsScope("company:admin"),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    guard("list_company_members", async () => {
      // The role was read from the membership table on THIS request, so a
      // manager demoted a second ago is already refused. A tool error, not a
      // crash: the model reads it and can explain it.
      const forbidden = requiresRole(ctx, "manager");
      if (forbidden) return toolError(forbidden);
      const { results } = await db
        .prepare(
          `SELECT u.name AS name, u.email AS email, m.role AS role, m.createdAt AS joinedAt
           FROM member m JOIN user u ON u.id = m.userId
           WHERE m.organizationId = ?1
           ORDER BY CASE m.role WHEN 'manager' THEN 0 ELSE 1 END, u.name`,
        )
        .bind(ctx.orgId)
        .all<{ name: string; email: string; role: string; joinedAt: string | number }>();
      const members = results.map((r) => ({
        name: r.name,
        email: r.email,
        role: asCompanyRole(r.role),
        joinedAt: new Date(r.joinedAt).toISOString(),
      }));
      const text = members.map((m) => `${oneLine(m.name, 80)} <${m.email}>: ${m.role}`).join("\n");
      return {
        content: [{ type: "text" as const, text: marked(`${members.length} ${members.length === 1 ? "person" : "people"}:\n${text}`) }],
        structuredContent: { untrusted_text: UNTRUSTED, members },
      };
    }),
  );
}
