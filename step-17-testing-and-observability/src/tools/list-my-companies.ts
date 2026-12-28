import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import { listMyCompanies } from "../company/members";
import type { TenantContext } from "../tenant";
import { guard } from "./errors";
import { UntrustedNote } from "./inputs";
import { marked, oneLine, UNTRUSTED } from "../untrusted";

const ListMyCompaniesOutput = z.object({
  untrusted_text: UntrustedNote,
  companies: z
    .array(
      z.object({
        name: z.string().describe("The company's name."),
        role: z.enum(["admin", "member"]).describe("Your role there."),
        current: z.boolean().describe("True for the company this connection is for."),
      }),
    )
    .describe("Every company you belong to."),
});

/**
 * The companies the caller belongs to. It never SWITCHES company: a token
 * speaks for the one company picked when the user connected, for its whole
 * life. To work in another company, the user reconnects and picks it.
 * Company IDs are left out: the model never needs one, because no tool
 * takes a company as input.
 */
export function registerListMyCompanies(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "list_my_companies",
    {
      title: "List my companies",
      description:
        "List every company the user belongs to, with their role in each, and which one this connection is for. " +
        "This connection always works in that one company; no tool can switch it. To work in another company, the user must disconnect and reconnect this app, then pick that company on the sign-in screen.",
      inputSchema: z.strictObject({}),
      outputSchema: ListMyCompaniesOutput,
      ...needsScope("sales:read"),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    guard("list_my_companies", async () => {
      const mine = await listMyCompanies(ctx);
      const companies = mine.map(({ name, role, current }) => ({ name, role, current }));
      const current = mine.find((c) => c.current);
      const lines = mine.map((c) => `${c.current ? "* " : "  "}${oneLine(c.name)} (${c.role})`).join("\n");
      const others = mine.length > 1
        ? "\nTo work in another of these companies, reconnect this app and choose it when asked; this connection stays with its company."
        : "";
      return {
        content: [{ type: "text" as const, text: marked(`This connection is for ${current ? oneLine(current.name) : "your company"}.\n${lines}${others}`) }],
        structuredContent: { untrusted_text: UNTRUSTED, companies },
      };
    }),
  );
}
