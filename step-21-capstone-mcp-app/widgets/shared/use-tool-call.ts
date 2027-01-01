import { useState } from "react";
import type { App } from "@modelcontextprotocol/ext-apps";
import { resultText } from "./format";

// What a tool answers when the user must confirm first and the app has no forms of its own (src/confirm).
interface Question {
  confirmation_required: true;
  summary: string;
  confirmation_token: string;
}
interface Call<Result> {
  tool: string;
  args: object;
  onDone: (result: Result) => void;
}

/**
 * Calls a tool BACK THROUGH THE HOST, with the server's own question in between
 * if it has one:
 *
 *   widget --app.callServerTool--> host --tools/call--> this MCP server
 *
 * The host sends the call on the user's own connection, so it runs as the
 * signed-in user, with the same checks as a call the model makes. When the
 * server asks for a yes, nothing has changed yet: it gave a summary and a token
 * that is only good for these exact arguments. confirm() sends both back.
 */
export function useToolCall<Result>(app: App | null) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [pending, setPending] = useState<{ call: Call<Result>; summary: string; token: string } | null>(null);

  async function send(call: Call<Result>, confirmation_token?: string) {
    if (!app || busy) return;
    setBusy(true);
    setFailed(null);
    try {
      const res = await app.callServerTool({ name: call.tool, arguments: { ...call.args, ...(confirmation_token && { confirmation_token }) } });
      const question = res.structuredContent as unknown as Question | undefined;
      if (question?.confirmation_required) {
        setPending({ call, summary: question.summary, token: question.confirmation_token });
        return;
      }
      setPending(null);
      if (res.isError || !res.structuredContent) setFailed(resultText(res, "That didn't work. Please try again."));
      else call.onDone(res.structuredContent as unknown as Result);
    } catch (err) {
      // The call itself failed, or this app throws the server's refusals
      // (ChatGPT does, as raw JSON that nobody should have to read).
      const reason = err instanceof Error ? err.message : String(err);
      setFailed(reason.trim().startsWith("{") ? "The app couldn't complete this. Ask in the chat what is saved before you try again." : reason);
    } finally {
      setBusy(false);
    }
  }

  return {
    busy,
    failed,
    /** The server's question, while it waits for an answer. */
    question: pending?.summary ?? null,
    call: (tool: string, args: object, onDone: (result: Result) => void) => void send({ tool, args, onDone }),
    confirm: () => pending && void send(pending.call, pending.token),
    back: () => {
      setPending(null);
      setFailed(null);
    },
  };
}

/**
 * Tells the model quietly (no chat message) what the user did in a widget, so
 * that it knows when the user asks about it next. Best effort: some apps don't
 * support it, and the change is saved already, so a failure must not look like
 * one. Never put a name or a note in the text: those come from outside.
 */
export const tellModel = (app: App | null, text: string): void => void app?.updateModelContext({ content: [{ type: "text", text }] }).catch(() => {});
