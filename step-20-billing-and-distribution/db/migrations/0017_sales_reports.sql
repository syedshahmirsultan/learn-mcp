-- 0017_sales_reports.sql
--
-- ONE ROW PER SALES REPORT (step 13). The generate_sales_report Workflow
-- (src/reports/workflow.ts) reads a year of orders in pages, adds them up and
-- saves the finished report here. The row is the report's lasting record:
-- Cloudflare keeps a finished Workflow instance's status for only a few days
-- (3 on the free plan), so the status, progress and error live here too.
--
-- report_id is also the Workflow instance's ID, so the row and the run can
-- always be matched up.
--
-- OWNED BY THE USER who started it (started_by). Row-level security keeps
-- every company to its own reports, as on every table. Inside a company, the
-- tools let a report be read by the person who started it and by the
-- company's admins (who approve it), nobody else.
--
-- STATUS:
-- * queued:            the row exists; the Workflow has not started work.
-- * running:           the Workflow is reading and adding up the orders.
-- * awaiting_approval: the report is saved and waits for an admin's approval.
-- * published:         an admin approved it (the publish step, README prompt 5).
-- * refused:           stopped, because someone lost the right to it.
--                      error says why.
-- * expired:           nobody approved it in time.
-- * failed:            a step kept failing after its retries. error says why.

CREATE TABLE sales_reports (
  org_id       text        NOT NULL CHECK (org_id <> ''),
  report_id    uuid        NOT NULL,
  started_by   text        NOT NULL CHECK (started_by <> ''),
  year         integer     NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  status       text        NOT NULL DEFAULT 'queued'
                 CHECK (status IN ('queued', 'running', 'awaiting_approval', 'published', 'refused', 'expired', 'failed')),
  -- The name of the last Workflow step that wrote here, for get_report_status.
  current_step text        CHECK (btrim(current_step) <> ''),
  pages_done   integer     NOT NULL DEFAULT 0 CHECK (pages_done >= 0),
  pages_total  integer     CHECK (pages_total >= 0),
  -- The finished report (src/reports/report.ts, SalesReport). Small: 12
  -- months, the top 10 products and the top 10 customers.
  report       jsonb,
  error        text        CHECK (btrim(error) <> ''),
  approved_by  text        CHECK (approved_by <> ''),
  published_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, report_id),
  CHECK (pages_total IS NULL OR pages_done <= pages_total),
  -- A reason exactly when the report was stopped.
  CHECK ((status IN ('refused', 'failed', 'expired')) = (error IS NOT NULL)),
  -- A report once it has been added up, and only then.
  CHECK (status NOT IN ('awaiting_approval', 'published') OR report IS NOT NULL),
  -- Published exactly when someone approved it.
  CHECK ((status = 'published') = (approved_by IS NOT NULL AND published_at IS NOT NULL))
);

-- "My reports, newest first" (get_report_status and a later list tool).
CREATE INDEX sales_reports_started_by_idx ON sales_reports (org_id, started_by, created_at DESC);

ALTER TABLE sales_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_reports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sales_reports
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The connector starts reports and moves them on. It can't change whose
-- report it is, which year it covers or when it began, and can't delete one.
GRANT SELECT, INSERT ON sales_reports TO stockroom_app;
GRANT UPDATE (status, current_step, pages_done, pages_total, report, error, approved_by, published_at, updated_at)
  ON sales_reports TO stockroom_app;

-- TRUNCATE ignores row-level security (see 0009).
REVOKE TRUNCATE ON sales_reports FROM CURRENT_USER;
