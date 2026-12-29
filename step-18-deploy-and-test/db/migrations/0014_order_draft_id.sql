-- 0014_order_draft_id.sql
--
-- ONE ORDER PER DRAFT (step 11). submit_draft saves the order here, in Neon,
-- and then clears the draft, which lives in a Durable Object. Those are two
-- systems, so no single transaction covers both: if the Worker stops in
-- between, the order is saved but the draft is still there, and submitting
-- it again would record the same order twice.
--
-- So each order made from a draft keeps the draft's ID, and the database
-- allows each ID once per company. A repeated submit finds the order that is
-- already saved (src/sales/create-order.ts, submitDraftOrder).
--
-- NULL for every other order (create_order, the demo data, older orders):
-- UNIQUE treats NULLs as different, so any number of them is fine. The
-- company comes first in the key, as in every key here, so one company can
-- never block, or learn about, another's draft ID.
--
-- No new grants: the connector already has SELECT and INSERT on orders, and
-- still has no UPDATE, so an order's draft ID can't be changed later.

ALTER TABLE orders ADD COLUMN draft_id uuid;
ALTER TABLE orders ADD CONSTRAINT orders_one_per_draft UNIQUE (org_id, draft_id);
