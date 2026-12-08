import type { McpServer } from "@modelcontextprotocol/server";
import type { Caller } from "../auth/caller";
import { withReadOnlyDb } from "../db/client";
import { loadSchema, schemaToMarkdown } from "../sales/schema";

export const SCHEMA_URI = "sales://schema";

/**
 * The sales schema as one markdown resource, so a user (or the host app) can
 * attach it to a chat as context. Same content as describe_schema; reading
 * it never changes anything.
 */
export function registerSchemaResource(server: McpServer, caller: Caller): void {
  server.registerResource(
    "sales_schema",
    SCHEMA_URI,
    {
      title: "Sales database schema",
      description: "Every sales table with its columns, keys and constraints, and your company's row counts.",
      mimeType: "text/markdown",
    },
    async (uri) => {
      const tables = await withReadOnlyDb((db) => loadSchema(db, caller.orgId));
      return {
        contents: [{ uri: uri.href, mimeType: "text/markdown", text: `# Sales database\n\n${schemaToMarkdown(tables)}` }],
      };
    },
  );
}
