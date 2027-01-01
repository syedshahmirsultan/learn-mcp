-- 0001_app_role.sql
--
-- TWO ROLES, NOT ONE.
-- * The OWNER role (neondb_owner) owns the tables. Only the migration scripts
--   use it, from your machine, with the direct connection string in a
--   git-ignored .env file. The Worker never sees it.
-- * The CONNECTOR role, stockroom_app, made here, is the only role the Worker
--   uses (through Hyperdrive). Each migration grants it what the tools need on
--   its own tables, and nothing else: it can't create, alter or drop anything.
--
-- WHY IN SQL AND NOT IN THE NEON CONSOLE: a role made in the console, the
-- API or the neon CLI joins neon_superuser, which has BYPASSRLS, so every
-- row-level security policy would silently not apply to it. A role made with
-- CREATE ROLE gets only what we grant here. NOBYPASSRLS is written out anyway,
-- and test/app-role.test.ts fails if rolbypassrls is ever true.
--
-- NO PASSWORD HERE: this file is committed. `npm run db:set-app-password`
-- gives the role a random password on each branch and writes it to that
-- branch's git-ignored .env file.
--
-- Roles in Neon belong to a branch, and a child branch copies the roles its
-- parent had, so the role may be there already.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'stockroom_app') THEN
    CREATE ROLE stockroom_app
      LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
      -- NOINHERIT: even if someone later grants it membership in a powerful
      -- role, it doesn't silently gain that role's rights.
      NOINHERIT;
  END IF;
  -- This database's name differs between branches and tests.
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO stockroom_app', current_database());
END
$$;

-- Nobody but the owner creates objects in public. (PostgreSQL 15 and later
-- already default to this; we say it so it doesn't depend on the version.)
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO stockroom_app;

-- PostgreSQL lets every role run new functions, and lets a table's owner
-- TRUNCATE it, which ignores row-level security. Take both away for everything
-- made from now on. Without IN SCHEMA on purpose: defaults for one schema can
-- only ADD rights, never remove these.
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES REVOKE TRUNCATE ON TABLES FROM CURRENT_USER;

-- THE RULE FOR EVERY COMPANY TABLE in the migrations after this one:
--   * org_id in its primary key, unique keys and foreign keys;
--   * ENABLE and FORCE ROW LEVEL SECURITY (FORCE: for its owner too, unless the
--     owner has BYPASSRLS, as neondb_owner does);
--   * one policy for all commands. USING says which rows a statement may see or
--     change, WITH CHECK which rows it may write. Both compare org_id with the
--     setting app.tenant_id, which src/db/tenant.ts sets for one transaction
--     from the verified token;
--   * only the grants the tools need.
-- FAILING CLOSED: current_setting('app.tenant_id', true) is NULL when it was
-- never set, and '' after a transaction that set it has ended. Neither equals
-- an org_id, so a query without a company sees no rows and can write none.
-- test/operations-matrix.test.ts and test/leak-gaps.test.ts check all of this.
