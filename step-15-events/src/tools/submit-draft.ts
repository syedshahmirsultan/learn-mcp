import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { tenantEnvelope, type TenantContext } from "../tenant";
import { forTenant } from "../db/tenant";
import { publishAfter, type EventQueue } from "../events/queue";
import { orderDateProblem, OrderInputError, submitDraftOrder, todayUtc } from "../sales/create-order";
import { userState } from "../state";
import { CreateOrderOutput, orderResult } from "./create-order";
import { guardWrite, logFailure, toolError } from "./errors";

/**
 * Writes: turns the caller's draft into a real order.
 *
 * 1. The UserState object checks the draft is complete, hands it over and
 *    locks it, so two submits at once can't both save it.
 * 2. submitDraftOrder saves the order in Neon, with the same code create_order
 *    uses, in one transaction under row-level security. It checks the customer
 *    and products again, because they may have changed since they were added.
 * 3. Only after that transaction commits is the draft cleared. If it fails,
 *    the draft stays exactly as it was.
 *
 * If the Worker stops between 2 and 3, the draft is still there but its order
 * is saved. Submitting again is safe: the order carries the draft's ID, and
 * Neon allows one order per ID, so the saved order comes back instead.
 */
export function registerSubmitDraft(server: McpServer, ctx: TenantContext, events: EventQueue): void {
  server.registerTool(
    "submit_draft",
    {
      title: "Submit the draft order",
      description:
        "Record the user's DRAFT order as a real sales order, then clear the draft. Each line is priced at the product's current list price. " +
        "Only call this when the user has seen the draft (view_draft) and clearly asked to submit it; this saves real data. " +
        "If it fails, the draft is kept. The same draft is never recorded twice, so if a call fails because the service was unreachable, it is safe to call again.",
      inputSchema: z.object({}),
      outputSchema: CreateOrderOutput,
      // Like create_order: it writes, and only ADDS an order (not
      // destructive: the draft's content lives on in the order). Repeating it
      // can't record the same draft twice, but it isn't marked idempotent: a
      // later call submits whatever NEW draft the user has started by then.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    guardWrite(ctx, "submit_draft", "list_orders (filter by the customer)", async () => {
      const state = userState(ctx);
      const begun = await state.beginSubmit();
      switch (begun.status) {
        case "empty":
          return toolError(
            "The user has no draft order, so nothing was submitted. If they just submitted one, it is in list_orders. A draft left unchanged for 24 hours is cleared. Otherwise start one with add_to_draft.",
          );
        case "no_items":
          return toolError("The draft has no items yet, so nothing was submitted. Ask the user what to order and add it with add_to_draft.");
        case "no_customer":
          return toolError("The draft has no customer yet, so nothing was submitted. Ask the user for the customer's email and add it with add_to_draft.");
        case "submitting":
          return toolError("The draft is already being submitted, so it was not submitted a second time. Wait a few seconds, then check list_orders.");
      }

      const { token, draftId, draft } = begun;
      const orderDate = draft.orderDate ?? todayUtc();
      let result: Awaited<ReturnType<typeof submitDraftOrder>>;
      try {
        const problem = orderDateProblem(orderDate);
        if (problem) throw new OrderInputError(problem);
        const tenant = tenantEnvelope(ctx);
        const order = { customerEmail: draft.customerEmail, orderDate, items: [...draft.items] };
        result = await publishAfter(tenant, events, () => forTenant(ctx, (db) => submitDraftOrder(db, tenant, draftId, order)));
      } catch (err) {
        // An OrderInputError means nothing was saved. Anything else, such as a
        // connection lost at COMMIT, means we can't know. Either way the draft
        // stays. If this call fails too, the lock runs out by itself.
        const refused = err instanceof OrderInputError;
        await state.endSubmit(token, refused ? "not_saved" : "unknown").catch((e: unknown) => logFailure("submit_draft", e));
        if (refused) {
          return toolError(
            `${err.message} No order was saved and the draft was kept. To correct it, call clear_draft and add the right details again.`,
          );
        }
        logFailure("submit_draft", err);
        return toolError(
          "submit_draft could not reach the database just now, so the order may or may not have been saved. The draft was kept. Call submit_draft again in a moment: it is safe, the same draft is never recorded twice. If it keeps failing, tell the user the sales service is unavailable.",
        );
      }

      const { order, alreadySaved } = result;
      const note = alreadySaved ? "An earlier submit had already saved this order, so nothing new was recorded. " : "";

      // The order is committed. From here on this is a success, even if
      // clearing the draft fails: an error would invite a second submit.
      try {
        await state.endSubmit(token, "saved");
      } catch (err) {
        logFailure("submit_draft", err);
        return orderResult(order, `${note}The order is saved, but the draft could not be cleared. Wait a minute, then call clear_draft.`);
      }
      return orderResult(order, `${note}The draft was cleared.`);
    }),
  );
}
