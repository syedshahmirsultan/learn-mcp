import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import type { TenantContext } from "../tenant";
import { userState } from "../state";
import { DraftOutput, draftResult } from "./draft";
import { guard } from "./errors";

/** Read-only: the caller's own draft, from their UserState object. */
export function registerViewDraft(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "view_draft",
    {
      title: "View the draft order",
      description:
        "Show the user's own DRAFT order (customer, date, products and quantities) that add_to_draft is building. " +
        "Use it before submit_draft so the user can confirm the details, or when they ask what is in their draft. Saved orders are in list_orders.",
      inputSchema: z.strictObject({}),
      outputSchema: DraftOutput,
      ...needsScope("sales:read"),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    guard("view_draft", async () => {
      const draft = await userState(ctx).getDraft();
      return draftResult(draft, draft ? "The user's draft order:" : "The user has no draft order. (A draft left unchanged for 24 hours is cleared.) Start one with add_to_draft.");
    }),
  );
}
