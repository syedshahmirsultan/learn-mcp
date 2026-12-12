-- 0013_company_playbook.sql
--
-- EACH COMPANY'S SALES PLAYBOOK (step 10). The server builds the
-- company-playbook skill from this row for the caller's company only
-- (src/skills, src/company/playbook.ts). An admin sets it with
-- update_company_playbook.
--
-- It is DATA, not instructions: three short lists of plain one-line text,
-- each item checked by the tool (length, no line breaks, no backticks). The
-- skill shows the items as quoted strings under a "company settings" heading,
-- so nothing an admin types can become a heading or an instruction in the
-- skill (book lesson 20.12). The checks below are the database's own limits,
-- a second guard behind the tool's.
--
-- It lives in each TENANT database (shared or dedicated), like
-- company_settings, so a dedicated company's playbook sits in its own
-- database too.

CREATE TABLE company_playbook (
  org_id          text        PRIMARY KEY CHECK (org_id <> ''),
  -- e.g. "Monthly revenue of PKR 1,200,000". At most 5 items.
  sales_targets   text[]      NOT NULL DEFAULT '{}'
                  CHECK (cardinality(sales_targets) <= 5 AND length(array_to_string(sales_targets, '')) <= 5 * 160),
  -- e.g. "Green tea: no discount above 10%". At most 10 items.
  product_terms   text[]      NOT NULL DEFAULT '{}'
                  CHECK (cardinality(product_terms) <= 10 AND length(array_to_string(product_terms, '')) <= 10 * 160),
  -- e.g. "Discounts above 15% need the sales manager's approval". At most 6 items.
  sign_off_steps  text[]      NOT NULL DEFAULT '{}'
                  CHECK (cardinality(sign_off_steps) <= 6 AND length(array_to_string(sign_off_steps, '')) <= 6 * 160),
  updated_by      text        NOT NULL CHECK (updated_by <> ''),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE company_playbook ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_playbook FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON company_playbook
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The connector reads and writes its own company's row (the policy above).
-- No DELETE: the tool replaces the lists, it never removes the row.
GRANT SELECT, INSERT, UPDATE ON company_playbook TO stockroom_app;

-- TRUNCATE ignores row-level security, and ALTER DEFAULT PRIVILEGES can't
-- take it from the owner (see 0009), so every new table revokes it itself.
REVOKE TRUNCATE ON company_playbook FROM CURRENT_USER;
