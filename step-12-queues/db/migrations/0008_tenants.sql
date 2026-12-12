-- 0008_tenants.sql
--
-- WHICH DATABASE EACH COMPANY'S DATA LIVES IN (see TENANCY.md).
--
-- * No row, or tier 'shared': the company's rows sit in the shared tables of
--   this database, kept apart by row-level security. Every new company starts
--   here, so a sign-up needs no row.
-- * tier 'dedicated': the company has its own Neon database. db_binding names
--   the Worker's Hyperdrive binding for it (for example
--   HYPERDRIVE_ENTERPRISE_1), and reason says why it moved: a contract or
--   region, a load that would slow others, or its own backup schedule
--   (book lesson 19.7: move a company only for a reason you can write down).
--
-- The table lives in the SHARED database, the catalog. Every tenant database
-- runs the same numbered migrations, so a dedicated database has an empty
-- copy of it, which nothing reads.

CREATE TABLE tenants (
  org_id     text        PRIMARY KEY CHECK (org_id <> ''),
  tier       text        NOT NULL CHECK (tier IN ('shared', 'dedicated')),
  -- Only names the code allows: HYPERDRIVE_ followed by capitals, digits or _.
  db_binding text        CHECK (db_binding ~ '^HYPERDRIVE_[A-Z0-9_]+$'),
  reason     text,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- A shared company has no binding; a dedicated one must have a binding
  -- and a written reason.
  CONSTRAINT tenants_tier_binding CHECK (
    (tier = 'shared' AND db_binding IS NULL)
    OR (tier = 'dedicated' AND db_binding IS NOT NULL AND coalesce(reason, '') <> '')
  )
);

-- The same guard as every company table (migration 0007): the connector sees
-- only the row of the company its transaction is for.
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tenants
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The Worker only reads its own company's row. Changing a tier is an
-- operator's job, done with the owner role (npm run db:set-tenant).
GRANT SELECT ON tenants TO stockroom_app;
