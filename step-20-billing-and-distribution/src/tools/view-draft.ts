import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import type { TenantContext } from "../tenant";
import { userState } from "../state";
import { DraftOutput, draftResult } from "./draft";
import { guard } from "./errors";
import { widgetUri } from "../widgets/resources";

/** Read-only: the caller's own draft, from their UserState object. */
export function registerViewDraft(server: McpServer, ctx: TenantContext): void {
  registerAppTool(
    server,
    "view_draft",
    {
      title: "View the draft order",
      description:
        "Show the user's own DRAFT order (customer, date, products and quantities) that add_to_draft is building. " +
        "Use it before submit_draft so the user can confirm the details, or when they ask what is in their draft. Saved orders are in list_orders. " +
        "In clients that show apps the user sees the draft with a Submit button of its own, which calls submit_draft and asks them to confirm. Don't call submit_draft as well unless they ask you to.",
      inputSchema: z.strictObject({}),
      outputSchema: DraftOutput,
      ...needsScope("sales:read"),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: widgetUri("draft-summary") } },
    },
    guard("view_draft", async () => {
      const draft = await userState(ctx).getDraft();
      return draftResult(draft, draft ? "The user's draft order:" : "The user has no draft order. (A draft left unchanged for 24 hours is cleared.) Start one with add_to_draft.");
    }),
  );
}
