import { useEffect, useState } from "react";
import type { App } from "@modelcontextprotocol/ext-apps";
import { useApp, useDocumentTheme, useHostStyles } from "@modelcontextprotocol/ext-apps/react";

export interface WidgetState<Input, Result> {
  app: App | null;
  /** The arguments the model called the tool with, or null until they arrive. */
  input: Input | null;
  /** The tool result's structuredContent, or null until it arrives. */
  result: Result | null;
  /** The tool's error message, when the call failed. */
  toolError: string | null;
  /** Set if the widget couldn't connect to the host. */
  error: Error | null;
}

/**
 * The one hook every widget starts with. It connects to the host through the
 * STANDARD MCP Apps bridge (no window.openai, nothing Claude-only), so the
 * same widget runs in Claude, ChatGPT and any other MCP Apps host.
 *
 * - `input` and `result` are the tool call this widget belongs to. A later
 *   call of the same tool replaces them.
 * - The host's colours and fonts are applied as CSS variables (theme.css),
 *   and data-theme follows the host's light or dark mode.
 * - autoResize makes the iframe exactly as tall as what the widget renders.
 */
export function useWidget<Input, Result>(name: string): WidgetState<Input, Result> {
  const [input, setInput] = useState<Input | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [toolError, setToolError] = useState<string | null>(null);
  const { app, error } = useApp({
    appInfo: { name, version: "1.0.0" },
    capabilities: {},
    autoResize: true,
    // Handlers are set before the app connects, so the first result isn't missed.
    onAppCreated: (created) => {
      created.ontoolinput = (params) => setInput((params.arguments ?? {}) as Input);
      created.ontoolresult = (params) => {
        if (params.isError) {
          const text = params.content?.find((c) => c.type === "text");
          setToolError(text && "text" in text ? text.text : "The tool failed.");
          setResult(null);
        } else if (params.structuredContent) {
          setToolError(null);
          setResult(params.structuredContent as Result);
        }
      };
    },
  });
  useHostStyles(app, app?.getHostContext());
  const theme = useDocumentTheme();
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  return { app, input, result, toolError, error };
}
