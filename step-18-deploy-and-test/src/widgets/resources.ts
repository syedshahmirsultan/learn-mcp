import { createHash } from "node:crypto";
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { ResourceTemplate, type McpServer } from "@modelcontextprotocol/server";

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

/** Each widget's fingerprint, worked out once when the Worker starts, not on every request. */
const VERSIONS = new Map(
  Object.entries(WIDGET_HTML).map(([path, html]) => [
    path.split("/").at(-1)!.replace(/\.html$/, ""),
    createHash("sha256").update(html).digest("hex").slice(0, 8),
  ]),
);

/** The built HTML of one widget, or undefined if it wasn't built. */
export function widgetHtml(name: string): string | undefined {
  return WIDGET_HTML[`../../dist/widgets/${name}.html`];
}

/**
 * The ui:// address of a widget. A tool points at it with _meta.ui.resourceUri.
 * It holds a short fingerprint of the HTML (order-form.1a2b3c4d.html), because
 * apps keep a copy of a widget by its address: Claude Desktop went on showing
 * the old order form after a deploy. A changed widget gets a new address, so
 * the app has to load it again. An unchanged one keeps its address and copy.
 */
export function widgetUri(name: string): string {
  return `ui://stockroom/${name}.${VERSIONS.get(name) ?? "missing"}.html`;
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

/**
 * Answers the addresses of earlier versions (order-form.<old>.html, or
 * order-form.html from before addresses had a version) with today's widget.
 * An app can still ask for one just after a release, from a tool list it
 * read before, or when someone opens an old chat. Without this it would get
 * an error and show an empty box.
 */
export function registerEarlierWidgets(server: McpServer): void {
  server.registerResource(
    "Earlier widget versions",
    new ResourceTemplate("ui://stockroom/{file}", { list: undefined }),
    { description: "An older address of a widget. Answers with the current version.", mimeType: RESOURCE_MIME_TYPE },
    async (uri) => {
      const name = /^ui:\/\/stockroom\/([a-z-]+)(?:\.[0-9a-f]{8})?\.html$/.exec(uri.href)?.[1];
      const html = name && widgetHtml(name);
      if (!html) throw new Error(`There is no widget at ${uri.href}.`);
      return { contents: [{ uri: uri.href, mimeType: RESOURCE_MIME_TYPE, text: html }] };
    },
  );
}
