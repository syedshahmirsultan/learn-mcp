import { useState } from "react";
import type { App } from "@modelcontextprotocol/ext-apps";
import { resultText } from "./format";

// What create_order and submit_draft return for a saved order (src/tools/create-order.ts).
export interface SavedOrder {
  order_no: string;
  order_date: string;
  customer: string;
  lines: { product: string; quantity: number; unit_price: number; line_total: number }[];
  total: number;
}
// What they return instead when the user must confirm first and the client has
// no forms of its own (src/confirm).
interface NeedsConfirmation {
  confirmation_required: true;
  summary: string;
  confirmation_token: string;
}

/**
 * Saves an order BACK THROUGH THE HOST, with the server's own question in between:
 *
 *   widget --app.callServerTool--> host --tools/call--> this MCP server
 *
 * The host sends the call on the user's own connection, so it runs as the
 * signed-in user, with the same checks as a call the model makes. The first
 * call saves nothing: the server answers with a summary and a token that is
 * only good for these exact arguments. confirm() sends both back.
 */
export function useConfirmedCall(app: App | null, tool: "create_order" | "submit_draft", noteForModel: (saved: SavedOrder) => string) {
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState<SavedOrder | null>(null);
  const [pending, setPending] = useState<{ args: object; summary: string; token: string } | null>(null);

  async function send(args: object, confirmation_token?: string) {
    if (!app) return;
    setSaving(true);
    setSaveError(null);
    try {
      const res = await app.callServerTool({ name: tool, arguments: { ...args, ...(confirmation_token && { confirmation_token }) } });
      const question = res.structuredContent as unknown as NeedsConfirmation | undefined;
      if (question?.confirmation_required) {
        setPending({ args, summary: question.summary, token: question.confirmation_token });
        return;
      }
      setPending(null);
      if (res.isError || !res.structuredContent) {
        setSaveError(resultText(res, "The order couldn't be saved."));
        return;
      }
      const order = res.structuredContent as unknown as SavedOrder;
      setSaved(order);
      // Tell the model quietly (no chat message), so it knows the order exists
      // if the user asks about it next. Best effort: some hosts don't support it
      // yet (ChatGPT mobile has answered "method not found"), and the order is
      // already saved, so a failure here must not look like one.
      app.updateModelContext({ content: [{ type: "text", text: noteForModel(order) }] }).catch(() => {});
    } catch (err) {
      // The call itself failed, or this app throws the server's refusals
      // (ChatGPT does, as raw JSON that nobody should have to read).
      const reason = err instanceof Error ? err.message : String(err);
      setSaveError(
        reason.trim().startsWith("{") ? "The app couldn't complete this. Check your latest orders in the chat before you try again." : reason,
      );
    } finally {
      setSaving(false);
    }
  }

  return {
    saving,
    saveError,
    saved,
    /** The server's question, while it waits for an answer. */
    question: pending?.summary ?? null,
    send: (args: object) => void send(args),
    confirm: () => pending && void send(pending.args, pending.token),
    back: () => setPending(null),
    reset: () => {
      setPending(null);
      setSaveError(null);
      setSaved(null);
    },
  };
}
