import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";

/**
 * The widgets, as built by `npm run build:widgets` (dist/widgets/<name>.html).
 * Vite bundles each file into the Worker as a string at build time, so
 * nothing is read from disk while the Worker runs. These are constants of
 * the code, like the tool descriptions: no request's data is kept here.
 */
const WIDGET_HTML = import.meta.glob<string>("../../dist/widgets/*.html", {
  query: "?raw",
  import: "default",
  eager: true,
});

/** The ui:// address of a widget. A tool points at it with _meta.ui.resourceUri. */
export function widgetUri(name: string): string {
  return `ui://stockroom/${name}.html`;
}

/** The built HTML of one widget, or undefined if it wasn't built. */
export function widgetHtml(name: string): string | undefined {
  return WIDGET_HTML[`../../dist/widgets/${name}.html`];
}

/**
 * Registers one widget as an MCP Apps UI resource: the standard
 * text/html;profile=mcp-app MIME type tells any MCP Apps host (Claude,
 * ChatGPT, ...) to render it in a sandboxed iframe rather than show it as text.
 * The HTML is the same for every company and user (it holds no data; the data
 * comes with each tool result), so it is safe for a host to cache.
 */
export function registerWidget(server: McpServer, name: string, title: string, description: string): void {
  const uri = widgetUri(name);
  const html = widgetHtml(name);
  if (html === undefined) {
    throw new Error(`Widget "${name}" isn't built. Run npm run build:widgets.`);
  }
  registerAppResource(server, title, uri, { description }, async () => ({
    contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: html }],
  }));
}
