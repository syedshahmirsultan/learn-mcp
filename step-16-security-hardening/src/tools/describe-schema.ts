import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import type { TenantContext } from "../tenant";
import { forTenant } from "../db/tenant";
import { loadSchema, schemaToMarkdown, TABLE_NAMES } from "../sales/schema";
import { guard } from "./errors";

const Column = z.object({ name: z.string(), type: z.string(), nullable: z.boolean() });
const Constraint = z.object({
  name: z.string(),
  kind: z.enum(["primary key", "foreign key", "unique", "check"]),
  definition: z.string().describe("The constraint as declared, e.g. FOREIGN KEY (org_id, customer_id) REFERENCES customers(org_id, customer_id)."),
});
const DescribeSchemaOutput = z.object({
  tables: z.array(
    z.object({
      table: z.enum(TABLE_NAMES),
      about: z.string().describe("What one row of this table is."),
      rowsInYourCompany: z.number().int().describe("How many rows the user's company has in this table."),
      columns: z.array(Column),
      constraints: z.array(Constraint),
    }),
  ),
});

/**
 * Read-only: the sales schema itself (tables, columns, keys, constraints),
 * read live from Postgres's catalog, plus the caller's own row counts.
 */
export function registerDescribeSchema(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Describe the sales database: its tables (categories, customers, products, orders, order_items, and the original flat spreadsheet staging.flat_sales), every column with its type, the primary keys, foreign keys, UNIQUE and CHECK constraints, and how many rows the user's company has in each. Use it when the user asks how the data is organized, what a table or key means, how tables relate, or why the design is normalized. It returns structure only; to get numbers such as revenue, use answer_business_question.",
      inputSchema: z.strictObject({
        table: z
          .enum(TABLE_NAMES)
          .optional()
          .describe("Optional. Describe only this table. Leave it out to describe them all."),
      }),
      outputSchema: DescribeSchemaOutput,
      ...needsScope("sales:read"),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    guard("describe_schema", async ({ table }) => {
      const tables = await forTenant(ctx, (db) => loadSchema(db, ctx.orgId, table), { readOnly: true });
      return {
        content: [{ type: "text" as const, text: schemaToMarkdown(tables) }],
        structuredContent: { tables },
      };
    }),
  );
}
