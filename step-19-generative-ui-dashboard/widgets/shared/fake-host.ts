import { vi } from "vitest";

/**
 * For the widget tests: stands in for useWidget (use-widget.ts), so a test can
 * play the host. It decides what the tool sent, and answers the widget's own
 * calls. The real bridge to the host is not covered by these tests.
 *
 *   vi.mock("../shared/use-widget", async () => (await import("../shared/fake-host")).fakeUseWidget);
 */
const nothingYet = { input: null as unknown, result: null as unknown, toolError: null as string | null, error: null as Error | null };
const state = { ...nothingYet };

/** The widget's calls to the server's tools, and its quiet notes to the model. */
export const callServerTool = vi.fn();
export const updateModelContext = vi.fn();
// One object for the whole file, as in a real host: a new one on each render would restart effects.
const app = { callServerTool, updateModelContext };

export const fakeUseWidget = { useWidget: () => ({ app, ...state }) };

/** What the host has sent so far. Call it before render(), or before a rerender. */
export function hostSends(sent: Partial<typeof nothingYet>): void {
  Object.assign(state, nothingYet, sent);
}

/** Before each test: nothing sent, no calls, and every note to the model accepted. */
export function resetHost(): void {
  hostSends({});
  callServerTool.mockReset();
  updateModelContext.mockReset().mockResolvedValue({});
}

/** A successful tool result, as the host hands it to the widget. */
export const toolResult = (structuredContent: object) => ({ content: [{ type: "text", text: "ok" }], structuredContent });
/** A tool's error message, likewise. */
export const toolFailure = (text: string) => ({ isError: true, content: [{ type: "text", text }] });
