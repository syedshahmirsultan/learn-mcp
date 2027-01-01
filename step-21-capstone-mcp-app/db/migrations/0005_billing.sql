-- 0005_billing.sql
--
-- WHICH PLAN A COMPANY HAS, and how Stripe's messages find the company
-- (src/billing). Like `tenants`, these tables are used in the SHARED database
-- only, for every company, also one with a database of its own.
--
-- No card and no name of a payer is stored: those stay at Stripe.

-- One row per company that ever reached a payment. No row means Free.
CREATE TABLE company_plans (
  org_id                 text        PRIMARY KEY CHECK (org_id <> ''),
  plan                   text        NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'pro', 'team')),
  -- Stripe's own word for the subscription, such as active or past_due.
  status                 text        CHECK (length(status) <= 50),
  stripe_customer_id     text        CHECK (length(stripe_customer_id) <= 255),
  stripe_subscription_id text        CHECK (length(stripe_subscription_id) <= 255),
  current_period_end     timestamptz,
  -- Set when it was cancelled but is paid until this moment.
  cancels_at             timestamptz,
  updated_at             timestamptz NOT NULL DEFAULT now(),
  -- A paid plan always has a subscription behind it.
  CHECK (plan = 'free' OR stripe_subscription_id IS NOT NULL)
);

-- Every Checkout session this server made, saved BEFORE anybody gets its link.
-- This is the only way from a Stripe message to a company.
CREATE TABLE checkout_sessions (
  session_id      text        PRIMARY KEY CHECK (length(session_id) BETWEEN 1 AND 255),
  org_id          text        NOT NULL CHECK (org_id <> ''),
  -- The manager who asked for it.
  user_id         text        NOT NULL CHECK (length(user_id) BETWEEN 1 AND 100),
  plan            text        NOT NULL CHECK (plan IN ('pro', 'team')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  -- Both are filled in when Stripe says that the checkout is complete.
  subscription_id text        UNIQUE CHECK (length(subscription_id) <= 255),
  completed_at    timestamptz,
  CHECK ((subscription_id IS NULL) = (completed_at IS NULL))
);
CREATE INDEX checkout_sessions_by_company ON checkout_sessions (org_id, created_at);

-- The events already handled. Stripe can send the same one more than once.
CREATE TABLE stripe_events (
  event_id    text        PRIMARY KEY CHECK (length(event_id) BETWEEN 1 AND 255),
  org_id      text        NOT NULL CHECK (org_id <> ''),
  type        text        NOT NULL CHECK (length(type) <= 100),
  received_at timestamptz NOT NULL DEFAULT now()
);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['company_plans', 'checkout_sessions', 'stripe_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
      USING      (org_id = current_setting('app.tenant_id', true))
      WITH CHECK (org_id = current_setting('app.tenant_id', true))$p$, t);
  END LOOP;
END
$$;

-- THE TOOLS CAN'T GIVE ANYBODY A PLAN. stockroom_app may read the plan, and
-- save a Checkout session it made. It can't say that one was paid.
GRANT SELECT ON company_plans, checkout_sessions TO stockroom_app;
GRANT INSERT (session_id, org_id, user_id, plan) ON checkout_sessions TO stockroom_app;

-- Only the webhook changes a plan, as its own service (src/tenant/service.ts).
-- It can't read the company's settings, stock or anything else.
-- NOLOGIN: nobody can connect as it. stockroom_app may switch to it for one
-- transaction (SET LOCAL ROLE), and as a NOINHERIT role gains nothing by itself.
-- NOBYPASSRLS: the company policies apply to it too.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'stockroom_billing') THEN
    CREATE ROLE stockroom_billing NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
  END IF;
END
$$;
GRANT stockroom_billing TO stockroom_app;
GRANT USAGE ON SCHEMA public TO stockroom_billing;
GRANT SELECT, INSERT, UPDATE ON company_plans TO stockroom_billing;
GRANT SELECT ON checkout_sessions TO stockroom_billing;
GRANT UPDATE (subscription_id, completed_at) ON checkout_sessions TO stockroom_billing;
GRANT INSERT (event_id, org_id, type) ON stripe_events TO stockroom_billing;
GRANT INSERT (org_id, actor_type, actor, action, result, client_id, request_id) ON audit_log TO stockroom_billing;

-- THE NARROW LOOKUP. Stripe's message has no signed-in user, so no company is
-- set yet and the policy above hides every row. These two functions answer one
-- question, "which company?", for one exact ID, and return nothing else.
--
-- SECURITY DEFINER runs them as their owner. FORCE ROW LEVEL SECURITY holds for
-- an owner too, so it must be a role with BYPASSRLS, as neondb_owner is on
-- Neon. Otherwise they would find nothing, so the migration stops instead.
-- search_path is fixed, and the table is named with its schema, so nobody can
-- put another table in its place.
DO $$
BEGIN
  IF NOT (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION 'Run this migration as a role with BYPASSRLS: the billing lookup needs it';
  END IF;
END
$$;

CREATE FUNCTION company_of_checkout_session(wanted text) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$ SELECT org_id FROM public.checkout_sessions WHERE session_id = wanted $$;

-- Renewals and cancellations name the subscription, not the session.
CREATE FUNCTION company_of_subscription(wanted text) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$ SELECT org_id FROM public.checkout_sessions WHERE subscription_id = wanted $$;

REVOKE ALL ON FUNCTION company_of_checkout_session(text), company_of_subscription(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION company_of_checkout_session(text), company_of_subscription(text) TO stockroom_app;
