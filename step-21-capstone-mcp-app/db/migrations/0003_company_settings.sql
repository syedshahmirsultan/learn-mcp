-- 0003_company_settings.sql
--
-- EACH COMPANY'S OWN SETTINGS, one row per company, set by a manager with
-- update_company_settings. A company without a row has no settings yet, and
-- get_company_settings says so instead of inventing defaults.
CREATE TABLE company_settings (
  org_id     text        PRIMARY KEY CHECK (org_id <> ''),
  -- ISO 4217 code; the tool offers a short list, the column only checks the shape.
  currency   text        NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  -- IANA name, such as Asia/Karachi. The tool checks that it exists.
  time_zone  text        NOT NULL CHECK (length(time_zone) BETWEEN 1 AND 64),
  updated_by text        NOT NULL CHECK (updated_by <> ''),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON company_settings
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- No DELETE: no tool removes settings.
GRANT SELECT, INSERT, UPDATE ON company_settings TO stockroom_app;
