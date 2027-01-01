import type { Client } from "pg";

/**
 * The tables describe_schema (and the sales://schema resource) explain.
 * A fixed list: the model picks from these names, it never sends a table
 * name that ends up in SQL.
 */
export const SCHEMA_TABLES = {
  categories: { schema: "public", about: "Product categories. One row per category name, per company." },
  customers: { schema: "public", about: "The company's customers. Each customer's name, email and city is stored once." },
  products: { schema: "public", about: "The product catalog: name, category and today's list price." },
  orders: { schema: "public", about: "One row per order: its number, date and customer. draft_id is set only on orders submitted from a draft, so a draft can't be recorded twice." },
  order_items: {
    schema: "public",
    about:
      "One row per product on an order: quantity and unit_price, the price actually paid at the time of sale (kept on purpose, so old orders don't change when list prices do).",
  },
  "staging.flat_sales": {
    schema: "staging",
    about:
      "The original flat spreadsheet export, kept for comparison: one row per order line with customer and product details repeated, all text, no key. Do not answer business questions from it; use answer_business_question.",
  },
} as const;

export type TableName = keyof typeof SCHEMA_TABLES;
export const TABLE_NAMES = Object.keys(SCHEMA_TABLES) as [TableName, ...TableName[]];

export interface TableInfo {
  table: TableName;
  about: string;
  rowsInYourCompany: number;
  columns: { name: string; type: string; nullable: boolean }[];
  constraints: { name: string; kind: "primary key" | "foreign key" | "unique" | "check"; definition: string }[];
}

const KINDS = { p: "primary key", f: "foreign key", u: "unique", c: "check" } as const;

/** Columns, keys and constraints of the sales tables, plus how many rows the caller's company has in each. */
export async function loadSchema(db: Client, orgId: string, only?: TableName): Promise<TableInfo[]> {
  const wanted = only ? [only] : TABLE_NAMES;
  const relName = (t: TableName) => t.replace("staging.", "");

  // The catalog queries take the table names as parameters (arrays), so even
  // this fixed list never becomes part of the SQL text.
  const schemas = wanted.map((t) => SCHEMA_TABLES[t].schema);
  const names = wanted.map(relName);

  const columns = await db.query<{ schema: string; table: string; name: string; type: string; nullable: boolean }>(
    `SELECT c.table_schema AS schema, c.table_name AS table, c.column_name AS name,
            c.data_type AS type, (c.is_nullable = 'YES') AS nullable
       FROM information_schema.columns c
       JOIN unnest($1::text[], $2::text[]) AS w(schema, name)
         ON w.schema = c.table_schema AND w.name = c.table_name
      ORDER BY c.table_schema, c.table_name, c.ordinal_position`,
    [schemas, names],
  );

  // pg_get_constraintdef prints each key the way it was declared, e.g.
  // "FOREIGN KEY (org_id, customer_id) REFERENCES customers(org_id, customer_id)".
  // NOT NULL is shown per column instead (Postgres 18 also lists it here).
  const constraints = await db.query<{ schema: string; table: string; name: string; kind: keyof typeof KINDS; definition: string }>(
    `SELECT n.nspname AS schema, t.relname AS table, con.conname AS name, con.contype AS kind,
            pg_get_constraintdef(con.oid) AS definition
       FROM pg_constraint con
       JOIN pg_class t ON t.oid = con.conrelid
       JOIN pg_namespace n ON n.oid = t.relnamespace
       JOIN unnest($1::text[], $2::text[]) AS w(schema, name)
         ON w.schema = n.nspname AND w.name = t.relname
      WHERE con.contype IN ('p', 'f', 'u', 'c')
      ORDER BY array_position(ARRAY['p','u','f','c']::"char"[], con.contype), con.conname`,
    [schemas, names],
  );

  // Row counts, only ever for the caller's own company.
  const counts = await db.query<Record<TableName, number>>(
    `SELECT (SELECT count(*) FROM categories  WHERE org_id = $1)::int AS categories,
            (SELECT count(*) FROM customers   WHERE org_id = $1)::int AS customers,
            (SELECT count(*) FROM products    WHERE org_id = $1)::int AS products,
            (SELECT count(*) FROM orders      WHERE org_id = $1)::int AS orders,
            (SELECT count(*) FROM order_items WHERE org_id = $1)::int AS order_items,
            (SELECT count(*) FROM staging.flat_sales WHERE org_id = $1)::int AS "staging.flat_sales"`,
    [orgId],
  );

  return wanted.map((t) => {
    const { schema } = SCHEMA_TABLES[t];
    const mine = <R extends { schema: string; table: string }>(r: R) => r.schema === schema && r.table === relName(t);
    return {
      table: t,
      about: SCHEMA_TABLES[t].about,
      rowsInYourCompany: counts.rows[0][t],
      columns: columns.rows.filter(mine).map(({ name, type, nullable }) => ({ name, type, nullable })),
      constraints: constraints.rows.filter(mine).map((r) => ({ name: r.name, kind: KINDS[r.kind], definition: r.definition })),
    };
  });
}

/** The same information as markdown, for the model to read. */
export function schemaToMarkdown(tables: TableInfo[]): string {
  return tables
    .map((t) => {
      const cols = t.columns.map((c) => `- ${c.name}: ${c.type}${c.nullable ? "" : ", NOT NULL"}`).join("\n");
      const cons = t.constraints.map((c) => `- ${c.kind}: ${c.definition}`).join("\n");
      return `## ${t.table} (${t.rowsInYourCompany} rows in your company)\n${t.about}\n\nColumns:\n${cols}\n\nKeys and constraints:\n${cons || "- none"}`;
    })
    .join("\n\n");
}
