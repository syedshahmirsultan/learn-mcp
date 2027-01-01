-- Migration 0001 stops new tables from being emptied with TRUNCATE, which
-- ignores row-level security. schema_migrations is older than that rule: the
-- migration runner makes it before the first file runs. So it is done here.
REVOKE TRUNCATE ON schema_migrations FROM CURRENT_USER;
