import { z } from "zod";
import { markdownTable } from "../sales/format";
import type { Draft } from "../state/user-state";
import { UntrustedNote } from "./inputs";
import { marked, UNTRUSTED } from "../untrusted";

// What the draft tools share: the shape they return and how they show it.

export const DraftOutput = z.object({
  untrusted_text: UntrustedNote,
  has_draft: z.boolean().describe("false when the user has no draft order."),
  customerEmail: z.string().nullable().describe("The customer's email, or null if not set yet."),
  orderDate: z.string().nullable().describe("YYYY-MM-DD, or null for the day the draft is submitted."),
  items: z.array(z.object({ product: z.string(), quantity: z.number().int().describe("The line's total quantity so far.") })),
  ready_to_submit: z.boolean().describe("true when it has a customer and at least one item."),
});

export function draftResult(draft: Draft | null, heading: string) {
  const structuredContent = {
    untrusted_text: UNTRUSTED,
    has_draft: draft !== null,
    customerEmail: draft?.customerEmail ?? null,
    orderDate: draft?.orderDate ?? null,
    items: draft?.items ?? [],
    ready_to_submit: !!draft?.customerEmail && draft.items.length > 0,
  };
  const lines = [heading];
  if (draft) {
    const missing = [draft.customerEmail ? "" : "a customer", draft.items.length ? "" : "at least one item"].filter(Boolean);
    lines.push(
      "",
      `Customer: ${draft.customerEmail ?? "not set yet"}`,
      `Order date: ${draft.orderDate ?? "the day it is submitted"}`,
      "",
      draft.items.length ? markdownTable(draft.items.map((i) => ({ ...i }))) : "No items yet.",
      "",
      missing.length
        ? `Still needed: ${missing.join(" and ")}.`
        : "Not an order yet: nothing is recorded until submit_draft. Prices are set then, at that moment's list price.",
    );
  }
  return { content: [{ type: "text" as const, text: marked(lines.join("\n")) }], structuredContent };
}

export const UNFINISHED =
  "An earlier submit of this draft didn't finish, so its order may already be saved and the draft can't be changed. Nothing was added. Call submit_draft again: it is safe, the same draft is never recorded twice. Then start a new draft for anything else.";

export const BUSY =
  "The draft is being submitted right now, so nothing was changed. Wait a few seconds, then call view_draft to see whether it went through.";
