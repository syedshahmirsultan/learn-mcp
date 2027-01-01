-- 0021_audit_log.sql
--
-- WHO DID WHAT, WHEN, AND HOW IT ENDED (src/audit.ts): one company's tool
-- calls, and the actions background work takes later.
--
-- It holds IDs and fixed words only. No arguments, no names, no emails and no
-- error text: a log that everyone may keep for years must not become a second
-- copy of the company's data.
--
-- actor_type  'user': `actor` is their user ID. 'service': no person was
--             behind it, and `actor` is the service (src/tenant/service.ts).
-- action      the tool's name, or a background action such as
--             'sales-report: publish'.
-- result      see AuditResult in src/audit.ts. A tool that can change data
--             writes 'started' BEFORE it runs and a second row afterwards. A
--             'started' without a second row means: cut off, so look at the
--             data to see whether it was saved.
-- client_id   the app that made the call, as it registered itself.
-- request_id  the same for every row of one request.

CREATE TABLE audit_log (
  org_id      text        NOT NULL CHECK (org_id <> ''),
  id          bigint      GENERATED ALWAYS AS IDENTITY,
  at          timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor_type  text        NOT NULL CHECK (actor_type IN ('user', 'service')),
  actor       text        NOT NULL CHECK (length(actor) BETWEEN 1 AND 100),
  action      text        NOT NULL CHECK (length(action) BETWEEN 1 AND 100),
  result      text        NOT NULL CHECK (result IN ('started', 'ok', 'asked', 'forbidden', 'rate_limited', 'error')),
  client_id   text        CHECK (length(client_id) <= 300),
  request_id  text        NOT NULL CHECK (length(request_id) BETWEEN 1 AND 100),
  PRIMARY KEY (org_id, id)
);
-- "What happened last week?" reads by time.
CREATE INDEX audit_log_by_time ON audit_log (org_id, at);

ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON audit_log
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- APPEND-ONLY for the server. It can add a row, and that is all: not read,
-- change or delete one. It can't name `id` or `at` either, so it can't
-- backdate a row. Reading the log takes the owner role (SECURITY.md).
GRANT INSERT (org_id, actor_type, actor, action, result, client_id, request_id) ON audit_log
  TO stockroom_app, stockroom_import_closer, stockroom_report_closer;

-- TRUNCATE ignores row-level security (see 0009).
REVOKE TRUNCATE ON audit_log FROM CURRENT_USER;
