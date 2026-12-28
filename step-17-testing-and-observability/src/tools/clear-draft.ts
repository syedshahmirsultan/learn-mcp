import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import { confirmationInput, confirmFirst } from "../confirm";
import type { TenantContext } from "../tenant";
import { userState } from "../state";
import { BUSY, DraftOutput, draftResult } from "./draft";
import { guardWrite, toolError } from "./errors";
import { oneLine } from "../untrusted";

/** Writes: throws away the caller's own draft. Saved orders are never touched. */
export function registerClearDraft(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "clear_draft",
    {
      title: "Clear the draft order",
      description:
        "Throw away the user's whole DRAFT order. It can't be brought back. Saved orders aren't affected. " +
        "Only call this when the user asks to discard the draft or start again, or has agreed to correct it by starting again. " +
        "Don't call it after submit_draft, which clears the draft itself.",
      inputSchema: z.strictObject({ ...confirmationInput }),
      outputSchema: DraftOutput,
      // It deletes the draft (destructive); a second call finds nothing left
      // to delete (idempotent).
      ...needsScope("sales:write"),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    guardWrite(ctx, "clear_draft", "view_draft", async (args, call) => {
      const draft = await userState(ctx).getDraft();
      if (!draft) return draftResult(null, "There was no draft order to clear.");
      const message = [
        "Throw away your draft order. It can't be brought back.",
        `Customer: ${oneLine(draft.customerEmail ?? "not set")}`,
        ...draft.items.map((i) => `- ${i.quantity.toLocaleString("en-US")} x ${oneLine(i.product)}`),
      ].join("\n");
      const stop = await confirmFirst(ctx, call, { tool: "clear_draft", args, message, word: "clear" });
      if (stop) return stop;

      const result = await userState(ctx).clearDraft();
      if (result === "submitting") return toolError(BUSY);
      if (result === "cleared_unfinished") {
        return draftResult(null, "The draft order was cleared. An earlier submit of it didn't finish, so its order may have been saved: check with list_orders and tell the user.");
      }
      return draftResult(null, result === "cleared" ? "The draft order was cleared." : "There was no draft order to clear.");
    }),
  );
}
