import { STOCK_TABLES } from "./sample";

/**
 * Every table that holds a company's rows, for the row-by-row isolation tests
 * (test/operations-matrix.test.ts). That test fails when the database has one
 * that isn't here, so a new table can't be forgotten.
 */
export const COMPANY_TABLES = ["tenants", "company_settings", "audit_log", "company_plans", "checkout_sessions", "stripe_events", ...STOCK_TABLES] as const;
export type CompanyTable = (typeof COMPANY_TABLES)[number];
