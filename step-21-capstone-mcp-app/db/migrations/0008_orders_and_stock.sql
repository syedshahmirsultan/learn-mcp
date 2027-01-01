-- 0008_orders_and_stock.sql
--
-- PURCHASE ORDERS, AND EVERY CHANGE TO THE STOCK.

-- The last order number each company used. One row, updated when a draft is
-- saved: the update locks it, so two people saving at once get two numbers.
CREATE TABLE purchase_order_counters (
  org_id      text    PRIMARY KEY CHECK (org_id <> ''),
  last_number integer NOT NULL CHECK (last_number > 0)
);

CREATE TABLE purchase_orders (
  org_id       text        NOT NULL CHECK (org_id <> ''),
  -- Counted for each company from 1001, shown as PO-1001. So a number says
  -- nothing about how many orders other companies have.
  po_number    integer     NOT NULL CHECK (po_number > 0),
  supplier_id  bigint      NOT NULL,
  -- "Partly received" and "received" are worked out from stock_movements, not saved.
  status       text        NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'placed', 'cancelled')),
  expected_on  date,
  notes        text        CHECK (length(notes) <= 500),
  -- User IDs, from the verified token. The names are in the sign-in database.
  created_by   text        NOT NULL CHECK (created_by <> ''),
  created_at   timestamptz NOT NULL DEFAULT now(),
  placed_by    text,
  placed_at    timestamptz,
  cancelled_by text,
  cancelled_at timestamptz,
  PRIMARY KEY (org_id, po_number),
  FOREIGN KEY (org_id, supplier_id) REFERENCES suppliers (org_id, supplier_id),
  CHECK ((placed_by IS NULL) = (placed_at IS NULL)),
  CHECK ((cancelled_by IS NULL) = (cancelled_at IS NULL)),
  CHECK (status <> 'placed' OR placed_at IS NOT NULL),
  CHECK (status <> 'draft' OR placed_at IS NULL),
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL))
);

CREATE TABLE purchase_order_lines (
  org_id     text          NOT NULL CHECK (org_id <> ''),
  po_number  integer       NOT NULL,
  -- A product is on an order once, so it is the key.
  product_id bigint        NOT NULL,
  -- The order the lines were written in.
  line_no    smallint      NOT NULL CHECK (line_no BETWEEN 1 AND 50),
  quantity   numeric(12,3) NOT NULL CHECK (quantity > 0),
  -- A COPY of the supplier's cost on purpose: what was agreed on the day.
  -- NULL: the price wasn't known.
  unit_cost  numeric(12,2) CHECK (unit_cost >= 0),
  PRIMARY KEY (org_id, po_number, product_id),
  FOREIGN KEY (org_id, po_number)  REFERENCES purchase_orders (org_id, po_number),
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id)
);

-- THE STOCK. One row for every change; what is on hand is their sum. So every
-- figure can be explained, and two people can't overwrite each other's.
CREATE TABLE stock_movements (
  org_id      text          NOT NULL CHECK (org_id <> ''),
  movement_id bigint        GENERATED ALWAYS AS IDENTITY,
  product_id  bigint        NOT NULL,
  -- Signed. A count saves the difference it found, which may be 0: it still
  -- says that somebody counted, and when.
  quantity    numeric(12,3) NOT NULL,
  reason      text          NOT NULL CHECK (reason IN ('received', 'issued', 'damaged', 'count')),
  note        text          CHECK (length(note) <= 200),
  -- For a delivery: the order it came from.
  po_number   integer,
  created_by  text          NOT NULL CHECK (created_by <> ''),
  created_at  timestamptz   NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (org_id, movement_id),
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id),
  -- Only a product that is on that order can be received for it.
  FOREIGN KEY (org_id, po_number, product_id) REFERENCES purchase_order_lines (org_id, po_number, product_id),
  CHECK (CASE reason WHEN 'received' THEN quantity > 0 WHEN 'count' THEN true ELSE quantity < 0 END),
  CHECK (po_number IS NULL OR reason = 'received')
);
-- What is on hand, and one product's history, newest first.
CREATE INDEX stock_movements_by_product ON stock_movements (org_id, product_id, movement_id);
-- What has been received for an order.
CREATE INDEX stock_movements_by_order ON stock_movements (org_id, po_number, product_id) WHERE po_number IS NOT NULL;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['purchase_order_counters', 'purchase_orders', 'purchase_order_lines', 'stock_movements'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
      USING      (org_id = current_setting('app.tenant_id', true))
      WITH CHECK (org_id = current_setting('app.tenant_id', true))$p$, t);
  END LOOP;
END
$$;

GRANT SELECT, INSERT, UPDATE ON purchase_order_counters TO stockroom_app;
GRANT SELECT, INSERT, UPDATE ON purchase_orders         TO stockroom_app;
-- The one DELETE in the server: saving a draft again replaces its lines. The
-- code only does it while the order is a draft, and nothing can be received
-- for a draft, so a line with a delivery can't go (its foreign key says so too).
GRANT SELECT, INSERT, DELETE ON purchase_order_lines    TO stockroom_app;
-- APPEND-ONLY: no UPDATE and no DELETE. A mistake is put right with a new row.
-- The server can't choose movement_id or created_at either, so it can't backdate one.
GRANT SELECT ON stock_movements TO stockroom_app;
GRANT INSERT (org_id, product_id, quantity, reason, note, po_number, created_by) ON stock_movements TO stockroom_app;
