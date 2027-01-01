import type { App } from "@modelcontextprotocol/ext-apps";
import { useState } from "react";

/**
 * A button that asks for the next screen in the chat, in the user's name, so
 * that the model opens it. Not every app lets a widget do that: then there is
 * no button, and the user can simply ask. The text is fixed in our own code:
 * a product's name in it would be words from outside, sent as the user's.
 */
export function Ask({ app, text, children }: { app: App | null; text: string; children: string }) {
  const [refused, setRefused] = useState(false);
  if (!app?.getHostCapabilities()?.message) return null;
  const ask = async () => {
    try {
      setRefused(Boolean((await app.sendMessage({ role: "user", content: [{ type: "text", text }] })).isError));
    } catch {
      setRefused(true);
    }
  };
  return refused ? <span className="w-muted">Ask in the chat: “{text}”</span> : <button type="button" onClick={() => void ask()}>{children}</button>;
}
