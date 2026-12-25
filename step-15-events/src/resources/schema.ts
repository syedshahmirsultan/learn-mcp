import type { McpServer } from "@modelcontextprotocol/server";
import type { TenantContext } from "../tenant";
import { forTenant } from "../db/tenant";
import { loadSchema, schemaToMarkdown } from "../sales/schema";

export const SCHEMA_URI = "sales://schema";

/**
 * The sales schema as one markdown resource, so a user (or the host app) can
 * attach it to a chat as context. Same content as describe_schema; reading
 * it never changes anything.
 */
export function registerSchemaResource(server: McpServer, ctx: TenantContext): void {
  server.registerResource(
    "sales_schema",
    SCHEMA_URI,
    {
      title: "Sales database schema",
      description: "Every sales table with its columns, keys and constraints, and your company's row counts.",
      mimeType: "text/markdown",
    },
    async (uri) => {
      const tables = await forTenant(ctx, (db) => loadSchema(db, ctx.orgId), { readOnly: true });
      return {
        contents: [{ uri: uri.href, mimeType: "text/markdown", text: `# Sales database\n\n${schemaToMarkdown(tables)}` }],
      };
    },
  );
}
