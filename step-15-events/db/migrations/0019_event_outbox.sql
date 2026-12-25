-- 0019_event_outbox.sql
--
-- For the events of step 15: order.created and sales.threshold_reached.
--
-- 1. THE MONTHLY TARGET (company_settings.monthly_target). When an order takes
--    a month's sales to this amount or past it, sales.threshold_reached is
--    sent. NULL means the company has no target, so it is never sent.
--    Not the same as sales_threshold (0010), which marks ONE large order.
--
-- 2. THE OUTBOX (event_outbox). The transaction that saves an order also adds
--    the order's events here, so both are saved or neither is:
--    * the order rolls back: its event goes too, and nobody hears of an order
--      that doesn't exist;
--    * the order commits: its event is safe here, even if the queue or the
--      whole Worker fails a moment later. It is sent from here afterwards.
--
-- seq numbers a company's events 1, 2, 3... in the order they were COMMITTED.
-- The number is picked while holding the company's order lock (lockOrders in
-- src/sales/create-order.ts), which is only released at COMMIT. So no lower
-- number can appear after a higher one, and "everything after number 41" never
-- skips an event. An identity column couldn't promise that: it hands out
-- numbers before the commit.
--
-- dedupe_key names what happened (an order number, or a month and its target).
-- UNIQUE (org_id, name, dedupe_key) records each thing once, and is also the
-- memory of which targets have been reached.
--
-- user_id and request_id say whose call caused the event. With org_id they are
-- the tenant envelope the event carries.
--
-- Rows never change. Which subscriber has got how far is kept with the
-- subscriptions, in the company's CompanyEvents Durable Object.

ALTER TABLE company_settings
  ADD COLUMN monthly_target numeric(14,2) CHECK (monthly_target > 0);

CREATE TABLE event_outbox (
  org_id      text        NOT NULL CHECK (org_id <> ''),
  seq         bigint      NOT NULL CHECK (seq > 0),
  event_id    uuid        NOT NULL DEFAULT gen_random_uuid(),
  name        text        NOT NULL CHECK (name <> ''),
  dedupe_key  text        NOT NULL CHECK (dedupe_key <> ''),
  data        jsonb       NOT NULL CHECK (jsonb_typeof(data) = 'object'),
  user_id     text        NOT NULL CHECK (user_id <> ''),
  request_id  text        NOT NULL CHECK (request_id <> ''),
  -- The real time, not now(), which is when the transaction began: two orders
  -- waiting for the same lock would get their times in the wrong order.
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (org_id, seq),
  UNIQUE (org_id, event_id),
  UNIQUE (org_id, name, dedupe_key)
);

ALTER TABLE event_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE event_outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON event_outbox
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The connector adds events and reads them. It can't change or delete one.
GRANT SELECT, INSERT ON event_outbox TO stockroom_app;

-- TRUNCATE ignores row-level security, and ALTER DEFAULT PRIVILEGES can't
-- take it from the owner (see 0009), so every new table revokes it itself.
REVOKE TRUNCATE ON event_outbox FROM CURRENT_USER;
