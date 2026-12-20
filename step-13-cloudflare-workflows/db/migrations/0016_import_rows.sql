-- 0016_import_rows.sql
--
-- ONE ROW PER CSV ROW HANDLED (step 12). The queue consumer writes here what
-- happened to each row of an import, in the SAME transaction as the order it
-- saved. This table does two jobs:
--
-- NO DUPLICATES: a queue delivers a message AT LEAST once, so the same rows
-- can arrive again. A row that is already here has been handled and is
-- skipped. The primary key is the guarantee behind that check: company,
-- import, row number. A second order for the same row would need a second
-- line here, so the whole transaction fails and the order goes with it.
--
-- PROGRESS: an import is finished when it has as many lines here as
-- imports.total_rows. It is counted, never added up in a counter, so a
-- message that arrives twice can't make it wrong.

CREATE TABLE import_rows (
  org_id     text        NOT NULL CHECK (org_id <> ''),
  import_id  uuid        NOT NULL,
  row_number integer     NOT NULL CHECK (row_number > 1), -- as in a spreadsheet: row 1 is the header
  order_id   integer,
  reason     text        CHECK (btrim(reason) <> ''),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id, row_number),
  FOREIGN KEY (org_id, import_id) REFERENCES imports (org_id, import_id),
  FOREIGN KEY (org_id, order_id)  REFERENCES orders (org_id, order_id),
  -- Either the order it became, or the reason it failed. Never both or neither.
  CHECK ((order_id IS NULL) <> (reason IS NULL))
);

-- Postgres doesn't index the referencing side of a foreign key itself.
CREATE INDEX import_rows_order_idx ON import_rows (org_id, order_id);

ALTER TABLE import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_rows FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON import_rows
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The connector records a row's result once and can't change or delete it.
GRANT SELECT, INSERT ON import_rows TO stockroom_app;

-- TRUNCATE ignores row-level security (see 0009).
REVOKE TRUNCATE ON import_rows FROM CURRENT_USER;
