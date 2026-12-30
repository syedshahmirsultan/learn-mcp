-- 0020_service_roles.sql
--
-- A ROLE FOR EACH JOB THAT HAS NO PERSON BEHIND IT (src/tenant/service.ts).
-- The Worker connects as stockroom_app, which can read sales and save orders.
-- A job that only marks failed rows needs none of that. So for such a job the
-- Worker switches role for one transaction (SET LOCAL ROLE), and from then on
-- Postgres itself refuses everything the job doesn't need.
--
-- NOLOGIN: nobody can connect as these. The only way in is to be
-- stockroom_app already. NOBYPASSRLS: the company policies apply to them just
-- the same, so a service, too, sees one company at a time.
--
-- Like 0006: roles belong to a branch, and the shared and the dedicated
-- database on it both run this file, so the roles may exist already.

DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['stockroom_event_publisher', 'stockroom_import_closer', 'stockroom_report_closer'] LOOP
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT', r);
    END IF;
  END LOOP;
END
$$;

-- stockroom_app may switch to them. It is NOINHERIT (0006), so being a member
-- gives it nothing by itself.
GRANT stockroom_event_publisher, stockroom_import_closer, stockroom_report_closer TO stockroom_app;

GRANT USAGE ON SCHEMA public TO stockroom_event_publisher, stockroom_import_closer, stockroom_report_closer;

-- event-publisher: reads the outbox. It can't add or change an event.
GRANT SELECT ON event_outbox TO stockroom_event_publisher;

-- import-closer: finds the import, and records rows as failed. It can't save an
-- order, and INSERT leaves order_id out, so it can't claim a row became one.
GRANT SELECT ON imports, import_rows TO stockroom_import_closer;
GRANT INSERT (org_id, import_id, row_number, reason) ON import_rows TO stockroom_import_closer;

-- report-closer: ends a report. No grant on the report itself, on who approved
-- it or when, and the table's own CHECK needs both for "published": so it
-- can't publish one.
GRANT SELECT (org_id, report_id, status) ON sales_reports TO stockroom_report_closer;
GRANT UPDATE (status, error, current_step, updated_at) ON sales_reports TO stockroom_report_closer;
