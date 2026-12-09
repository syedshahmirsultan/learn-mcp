-- 0006_app_role.sql
--
-- TWO ROLES, NOT ONE.
-- * The OWNER role (neondb_owner) owns the tables. Only the migration and
--   seed scripts use it, from your machine, with the direct connection
--   string in a git-ignored .env file. The Worker never sees it.
-- * The CONNECTOR role, stockroom_app, made here, is the only role the Worker
--   uses (through Hyperdrive). It can read the sales data and record orders,
--   and nothing else: it can't create, alter or drop anything, and it can't
--   TRUNCATE.
--
-- WHY IN SQL AND NOT IN THE NEON CONSOLE: a role made in the console, the
-- API or the neon CLI joins neon_superuser, which has BYPASSRLS, so every
-- row-level security policy (prompt 6) would silently not apply to it. A role
-- made with CREATE ROLE gets only what we grant here. NOBYPASSRLS is written
-- out anyway, so nobody has to remember the default, and a test
-- (test/app-role.test.ts) fails if rolbypassrls is ever true.
--
-- NO PASSWORD HERE: this file is committed. `npm run db:set-app-password`
-- (scripts/set-app-password.ts) gives the role a random password on each
-- branch and writes it to that branch's git-ignored .env file.
--
-- Roles in Neon belong to a branch, and a child branch copies the roles its
-- parent had, so this runs once per branch that doesn't have the role yet.

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'stockroom_app') THEN
    CREATE ROLE stockroom_app
      LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
      -- NOINHERIT: even if someone later grants it membership in a powerful
      -- role, it doesn't silently gain that role's rights.
      NOINHERIT;
  END IF;
END
$$;

-- Connect to this database (its name differs between branches and tests).
DO $$
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO stockroom_app', current_database());
END
$$;

-- Nobody but the owner creates objects in public. (PostgreSQL 15 and later
-- already default to this; we say it so it doesn't depend on the version.)
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

GRANT USAGE ON SCHEMA public, staging TO stockroom_app;

-- READ: the sales tables the tools query.
GRANT SELECT ON categories, customers, products, orders, order_items TO stockroom_app;

-- WRITE: only what create_order needs, an order and its lines. No UPDATE or
-- DELETE (no tool edits or removes sales yet; a later step grants them when
-- one does), and never TRUNCATE, which row-level security does not cover.
-- The order ids come from GENERATED ALWAYS AS IDENTITY, so no sequence grant
-- is needed.
GRANT INSERT ON orders, order_items TO stockroom_app;

-- The step 05 staging tables, read-only, for compare_designs and
-- describe_schema.
GRANT SELECT ON ALL TABLES IN SCHEMA staging TO stockroom_app;

-- Not granted, on purpose: schema_migrations (the runner's bookkeeping) and
-- copy_demo_sales, which writes a whole company's data and is for the seed
-- script only. PostgreSQL lets PUBLIC (every role) run new functions by
-- default, so take that away, now and for functions added later.
REVOKE EXECUTE ON FUNCTION copy_demo_sales(text) FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
