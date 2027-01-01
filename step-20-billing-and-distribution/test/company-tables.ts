/**
 * Every table that holds a company's rows, for the row-by-row isolation tests.
 * test/operations-matrix.test.ts fails when the database has one that is on
 * neither list, so a new table can't be forgotten.
 */

/** Sales and policies: test/data-matrix.test.ts. */
export const SALES_TABLES = [
  "categories",
  "customers",
  "products",
  "orders",
  "order_items",
  "staging.flat_sales",
  "staging.sales_1nf",
  "staging.orders_2nf",
  "staging.products_2nf",
  "staging.order_lines_2nf",
  // Search by meaning (migration 0011).
  "policy_documents",
  "policy_passages",
];

/** How the company works: settings, imports, reports, events, the log and its plan. test/operations-matrix.test.ts. */
export const OPERATIONS_TABLES = ["tenants", "company_settings", "company_playbook", "imports", "import_rows", "sales_reports", "event_outbox", "audit_log", "company_plans", "checkout_sessions", "stripe_events"] as const;
export type OperationsTable = (typeof OPERATIONS_TABLES)[number];
