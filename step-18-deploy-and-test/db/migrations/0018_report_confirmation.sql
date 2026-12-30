-- 0018_report_confirmation.sql
--
-- For sales reports as MCP tasks (step 14): a report may now cover several
-- years, wait for its starter to confirm its size, and be cancelled.
--
-- NEW COLUMNS:
-- * through_year: the last year the report covers. NULL means only `year`.
--                 At most 5 years in one report.
-- * orders_total: how many orders it covers, shown in the question.
--
-- NEW STATUSES:
-- * awaiting_confirmation: it covers more than one year, and its starter has
--                          to confirm the size before the orders are read.
-- * cancelled:             stopped by its starter, or because no valid answer
--                          came. error says why.

ALTER TABLE sales_reports
  ADD COLUMN through_year integer,
  ADD COLUMN orders_total integer CHECK (orders_total >= 0),
  ADD CONSTRAINT sales_reports_years_check CHECK (through_year IS NULL OR through_year BETWEEN year AND year + 4),
  ADD CONSTRAINT sales_reports_question_check CHECK (status <> 'awaiting_confirmation' OR orders_total IS NOT NULL);

ALTER TABLE sales_reports
  DROP CONSTRAINT sales_reports_status_check,
  ADD CONSTRAINT sales_reports_status_check CHECK (status IN
    ('queued', 'running', 'awaiting_confirmation', 'awaiting_approval', 'published', 'refused', 'expired', 'failed', 'cancelled'));

-- Was sales_reports_check1 (its automatic name): a reason exactly when the
-- report was stopped. Cancelling is stopping too.
ALTER TABLE sales_reports
  DROP CONSTRAINT sales_reports_check1,
  ADD CONSTRAINT sales_reports_reason_check CHECK ((status IN ('refused', 'failed', 'expired', 'cancelled')) = (error IS NOT NULL));

-- The connector still can't change which years a report covers.
GRANT UPDATE (orders_total) ON sales_reports TO stockroom_app;
