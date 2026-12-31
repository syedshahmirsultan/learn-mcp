-- 0010_company_settings.sql
--
-- EACH COMPANY'S OWN SETTINGS (book lesson 19.11: a company's rules are
-- data, read inside that company's transaction; no shared default applies to
-- everyone). One row per company, set by an admin with
-- update_company_settings. A company without a row has no settings yet, and
-- get_company_settings says so instead of inventing defaults.
--
-- It lives in each TENANT database (shared or dedicated), like the sales
-- data, so a dedicated company's settings sit in its own database too.

CREATE TABLE company_settings (
  org_id                 text          PRIMARY KEY CHECK (org_id <> ''),
  -- ISO 4217 code; the tool offers a short list, the column only checks the shape.
  currency               text          NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  -- The month the company's financial year starts (1 = January, 7 = July).
  fiscal_year_start_month smallint     NOT NULL CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  -- Orders at or above this total (in the company's currency) count as large.
  sales_threshold        numeric(14,2) NOT NULL CHECK (sales_threshold >= 0),
  updated_by             text          NOT NULL CHECK (updated_by <> ''),
  updated_at             timestamptz   NOT NULL DEFAULT now()
);

ALTER TABLE company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON company_settings
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The connector reads and writes its own company's row (the policy above).
-- No DELETE: no tool removes settings.
GRANT SELECT, INSERT, UPDATE ON company_settings TO stockroom_app;

-- TRUNCATE ignores row-level security, and ALTER DEFAULT PRIVILEGES can't
-- take it from the owner (see 0009), so every new table revokes it itself.
REVOKE TRUNCATE ON company_settings FROM CURRENT_USER;
