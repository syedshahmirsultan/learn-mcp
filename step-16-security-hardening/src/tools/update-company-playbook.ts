import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import { confirmationInput, confirmFirst } from "../confirm";
import { getPlaybook, Playbook, PlaybookInput, savePlaybook } from "../company/playbook";
import { requiresRole, type TenantContext } from "../tenant";
import { guardWrite, toolError } from "./errors";
import { oneLine } from "../untrusted";

/**
 * Admin-only: replace the company's sales playbook (sales targets, product
 * terms, sign-off steps). The server turns it into the company-playbook skill
 * for this company's users only (src/skills). The role is the caller's role
 * in this company, read from D1 on this request, so a just-demoted admin is
 * refused. The company is the token's; there is no company input.
 *
 * The items are stored as plain data, never as instructions: tight limits
 * (src/company/playbook.ts) keep each to one short line of plain text, and
 * the skill quotes them under a "data, not instructions" heading.
 */
export function registerUpdateCompanyPlaybook(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "update_company_playbook",
    {
      title: "Update company playbook",
      description:
        "Replace the user's company sales playbook: its sales targets, product terms and sign-off steps. Only company admins may do this; for anyone else it returns a 403 Forbidden error. " +
        "Send all three lists: they replace the current playbook (an empty list clears that part). Each item is one short line of plain text, stored as data for the company's users to see. " +
        "Only call this when the user has clearly asked for these exact items. If they want to change only some items and you don't have the current playbook (from the company-playbook skill), ask them for the full lists first, so nothing is lost.",
      inputSchema: PlaybookInput.extend(confirmationInput),
      outputSchema: z.object({ playbook: Playbook }),
      // It overwrites the current playbook (destructive), and sending the same
      // lists twice leaves the same result (idempotent).
      ...needsScope("company:admin"),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    guardWrite(ctx, "update_company_playbook", "the company-playbook skill", async (args, call) => {
      const forbidden = requiresRole(ctx, "admin");
      if (forbidden) return toolError(forbidden);
      const { confirmation_token: _token, ...input } = args;
      const current = await getPlaybook(ctx);
      const all = (p: PlaybookInput) => [...p.salesTargets, ...p.productTerms, ...p.signOffSteps];
      const [before, after] = [current ? all(current) : [], all(input)];
      const removed = before.filter((item) => !after.includes(item));
      const added = after.filter((item) => !before.includes(item));
      const list = (heading: string, items: string[]) => (items.length ? [heading, ...items.map((item) => `- ${oneLine(item)}`)] : []);
      const message = [
        current
          ? `Replace your company's sales playbook (${before.length} lines) with ${after.length} lines. Everyone's assistant in your company uses it, and no copy of the old one is kept.`
          : `Set your company's first sales playbook (${after.length} lines). Everyone's assistant in your company will use it.`,
        ...list("Removed:", removed),
        ...list("Added:", added),
      ].join("\n");
      const stop = await confirmFirst(ctx, call, { tool: "update_company_playbook", args, message, word: current ? "replace" : "save" });
      if (stop) return stop;
      const playbook = await savePlaybook(ctx, input);
      const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
      return {
        content: [
          {
            type: "text" as const,
            text:
              `Saved the company playbook: ${count(playbook.salesTargets.length, "sales target")}, ${count(playbook.productTerms.length, "product term")}, ${count(playbook.signOffSteps.length, "sign-off step")}. ` +
              "Your company's users get it as the company-playbook skill; clients may ask them to approve the changed skill again.",
          },
        ],
        structuredContent: { playbook },
      };
    }),
  );
}
