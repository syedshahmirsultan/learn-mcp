-- 0015_imports.sql
--
-- ONE ROW PER BULK IMPORT (step 12). bulk_import_orders adds a row here, puts
-- the CSV's rows on a Cloudflare queue and answers straight away. The queue
-- consumer works through the rows later, and checks every message against
-- this table: which company the import belongs to, and who started it.
--
-- THE SAME FILE ONCE: file_hash is a SHA-256 of the CSV text. A chat client
-- may call a tool twice (a timeout, a retry), and two imports of one file
-- would record every order twice. UNIQUE (org_id, file_hash) makes the second
-- call find the first import. The company comes first in the key, as in every
-- key here, so another company importing the same file is never affected, and
-- never learns about it.
--
-- STATUS:
-- * sending: the row is saved, but not every message is known to be on the
--            queue. The database and the queue are two systems, so no single
--            transaction covers both. Calling the tool again with the same
--            file sends the messages again, for the SAME import.
-- * queued:  every message is on the queue.
-- * refused: the consumer stopped it, because the person who started it may
--            no longer import orders. refused_reason says why.
-- "Finished" is not a status: it will be counted from the rows handled, so a
-- message that arrives twice can't make the count wrong.

CREATE TABLE imports (
  org_id         text        NOT NULL CHECK (org_id <> ''),
  import_id      uuid        NOT NULL DEFAULT gen_random_uuid(),
  created_by     text        NOT NULL CHECK (created_by <> ''),
  file_hash      text        NOT NULL CHECK (file_hash ~ '^[0-9a-f]{64}$'),
  total_rows     integer     NOT NULL CHECK (total_rows > 0),
  status         text        NOT NULL DEFAULT 'sending' CHECK (status IN ('sending', 'queued', 'refused')),
  refused_reason text        CHECK (btrim(refused_reason) <> ''),
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id),
  UNIQUE (org_id, file_hash),
  -- A reason exactly when the import was refused.
  CHECK ((status = 'refused') = (refused_reason IS NOT NULL))
);

ALTER TABLE imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE imports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON imports
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The connector starts imports and moves their status on. It can't change who
-- started one, which file it was or how many rows it has, and can't delete one.
GRANT SELECT, INSERT ON imports TO stockroom_app;
GRANT UPDATE (status, refused_reason) ON imports TO stockroom_app;

-- TRUNCATE ignores row-level security, and ALTER DEFAULT PRIVILEGES can't
-- take it from the owner (see 0009), so every new table revokes it itself.
REVOKE TRUNCATE ON imports FROM CURRENT_USER;
