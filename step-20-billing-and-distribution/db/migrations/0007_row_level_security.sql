-- 0007_row_level_security.sql
--
-- ROW-LEVEL SECURITY (book lessons 19.8 and 19.9): the database itself keeps
-- each company's rows apart, as a second guard behind the org_id filters in
-- our queries. If a query ever forgets its filter, Postgres still returns
-- only the current company's rows.
--
-- Which company is "current" is a setting, app.tenant_id, that the Worker
-- sets at the start of every tool call's transaction, from the verified
-- token, with set_config('app.tenant_id', $1, true) (src/db/tenant.ts). The
-- "true" makes it last only until that transaction ends, so on a pooled
-- connection (Hyperdrive) the next request can never inherit it.
--
-- For every table that holds company rows:
-- * ENABLE ROW LEVEL SECURITY turns the policies on.
-- * FORCE ROW LEVEL SECURITY applies them to the table's owner too, not only
--   to other roles. (One catch on Neon: the owner neondb_owner is a member of
--   neon_superuser, which has BYPASSRLS, and BYPASSRLS skips even forced
--   policies. So for the owner this is a promise for any non-bypass owner,
--   and the owner's scripts set the company anyway. The connector role
--   stockroom_app, which the Worker uses, has no BYPASSRLS: for it, the
--   policies always apply. test/app-role.test.ts checks that.)
-- * One policy, for ALL commands and every role (TO PUBLIC):
--     USING      -- which existing rows a statement may see, update or delete
--     WITH CHECK -- which rows a statement may write (INSERT, UPDATE)
--   Both compare org_id to the setting.
--
-- FAILING CLOSED: current_setting('app.tenant_id', true) returns NULL when the
-- setting was never set on this connection (the "true" means "don't raise an
-- error"), and '' after a transaction that set it locally has ended.
-- org_id = NULL is never true, and org_id is never '' (a CHECK forbids it),
-- so a query that runs without a company sees NO rows and can write none.

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    -- The normalized sales tables (migration 0004).
    'public.categories', 'public.customers', 'public.products', 'public.orders', 'public.order_items',
    -- The step 05 staging tables: they hold company rows too.
    'staging.flat_sales', 'staging.sales_1nf', 'staging.orders_2nf', 'staging.products_2nf', 'staging.order_lines_2nf'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      $p$CREATE POLICY tenant_isolation ON %s
           AS PERMISSIVE FOR ALL TO PUBLIC
           USING      (org_id = current_setting('app.tenant_id', true))
           WITH CHECK (org_id = current_setting('app.tenant_id', true))$p$,
      t);
  END LOOP;
END
$$;

-- TRUNCATE is not covered by row-level security: it empties the whole table,
-- every company's rows, without looking at a single policy. The connector
-- never had it (migration 0006). Take it from the owner as well, on every
-- table now and on tables it creates later, so even a migration or seed
-- script can't empty a table by mistake. (The owner could grant it back to
-- itself; that would have to be a deliberate, reviewed migration.)
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public, staging FROM CURRENT_USER;
ALTER DEFAULT PRIVILEGES IN SCHEMA public, staging REVOKE TRUNCATE ON TABLES FROM CURRENT_USER;
