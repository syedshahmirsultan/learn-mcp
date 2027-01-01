-- 0011_pgvector_policies.sql
--
-- SEARCH BY MEANING (step 08): pgvector, in the same database, under the same
-- row-level security as the sales data. No separate vector database: a
-- company's passages sit next to its orders and are kept apart by the same
-- policy, so a search can never return another company's text.
--
-- * policy_documents: a company's policy documents (returns, delivery,
--   discounts...), one row per document.
-- * policy_passages: each document split into short passages, one per line
--   number, each with its embedding: 1,024 numbers from bge-m3 on Workers AI
--   (@cf/baai/bge-m3). A search answer cites document_id and line.
-- * products.description: one plain sentence per product, so the catalog can
--   be searched by meaning too ("something to keep parcels from breaking"
--   finds the bubble wrap), with its embedding beside it.
--
-- Embeddings are NULL (products) or written by the server (passages): this
-- migration can't call Workers AI. `npm run embed` fills them in later.
-- embedding_model records which model made each vector, because vectors from
-- two models can't be compared: a search only compares rows of the model it
-- embedded the question with, and a model change means re-embedding.
--
-- No vector index (HNSW) yet: with a few hundred rows an exact scan is fast
-- and always right. A later prompt adds the index and measures it.

-- pgvector is installed per DATABASE, so every tenant database runs this
-- (npm run db:migrate:all). Only the owner can create an extension.
CREATE EXTENSION IF NOT EXISTS vector;

-- Migration 0006 took EXECUTE on new functions in public away from PUBLIC.
-- That also caught pgvector's own functions (the distance operators such as
-- <=> call them), so the connector could store vectors but not compare them.
-- Give it back for the extension's functions only, by asking the catalog
-- which functions belong to the extension (none is SECURITY DEFINER;
-- test/leak-gaps.test.ts checks that for every function the connector can run).
DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN
    SELECT d.objid::regprocedure
      FROM pg_depend d
      JOIN pg_extension e ON e.oid = d.refobjid
     WHERE e.extname = 'vector' AND d.deptype = 'e' AND d.classid = 'pg_proc'::regclass
  LOOP
    EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO stockroom_app', f);
  END LOOP;
END
$$;

CREATE TABLE policy_documents (
  org_id      text        NOT NULL CHECK (org_id <> ''),
  -- A short slug the model cites, e.g. 'returns-policy'. Chosen by the
  -- person adding the document, unique within the company.
  document_id text        NOT NULL CHECK (document_id ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  title       text        NOT NULL CHECK (btrim(title) <> '' AND length(title) <= 200),
  version     integer     NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by  text        NOT NULL CHECK (created_by <> ''),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, document_id)
);

CREATE TABLE policy_passages (
  org_id          text         NOT NULL CHECK (org_id <> ''),
  document_id     text         NOT NULL,
  -- The line number in the document, from 1, so an answer can cite it.
  line            integer      NOT NULL CHECK (line > 0),
  content         text         NOT NULL CHECK (btrim(content) <> '' AND length(content) <= 1000),
  -- vector(1024) refuses a vector of any other length, so a wrong model or a
  -- truncated array fails here instead of being compared wrongly later.
  embedding       vector(1024) NOT NULL,
  embedding_model text         NOT NULL CHECK (embedding_model <> ''),
  -- sha256 of content, in hex: re-embedding skips passages that didn't change.
  content_hash    text         NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY (org_id, document_id, line),
  -- The company is in the key, so a passage can only belong to a document of
  -- the SAME company. Deleting a document deletes its passages.
  FOREIGN KEY (org_id, document_id) REFERENCES policy_documents (org_id, document_id) ON DELETE CASCADE
);

-- A search reads one company's passages of one model.
CREATE INDEX policy_passages_model_idx ON policy_passages (org_id, embedding_model);

-- Product descriptions and their embeddings. description_embedding stays
-- NULL until `npm run embed`; the CHECK keeps a vector and its model name
-- together, so no vector is ever of an unknown model.
ALTER TABLE products
  ADD COLUMN description                 text CHECK (description IS NULL OR (btrim(description) <> '' AND length(description) <= 500)),
  ADD COLUMN description_embedding       vector(1024),
  ADD COLUMN description_embedding_model text CHECK (description_embedding_model <> ''),
  ADD CONSTRAINT products_embedding_with_model CHECK ((description_embedding IS NULL) = (description_embedding_model IS NULL));

-- One plain sentence per sample product, matched by name. The demo company
-- and every company seeded from it (copy_demo_sales) have these products, so
-- all of them get the sentence; a company's own product with another name is
-- left alone, and a description someone already wrote is never overwritten.
-- (The owner role bypasses row-level security, so this reaches every company.
-- On a database with no sample rows, like a new dedicated one, it updates
-- nothing.)
UPDATE products p
   SET description = d.description
  FROM (VALUES
    ('A4 Copy Paper (500 sheets)', 'A ream of 500 white A4 sheets for everyday printing and photocopying in the office.'),
    ('Ballpoint Pens (box of 50)', 'A box of 50 blue ballpoint pens for counters, classrooms and office desks.'),
    ('Bubble Wrap Roll 10m', 'A 10-metre roll of bubble wrap that cushions fragile goods so they arrive unbroken.'),
    ('Floor Cleaner 5L', 'A 5-litre can of floor cleaner for mopping shop floors, warehouses and offices.'),
    ('Garbage Bags Roll', 'A roll of strong plastic garbage bags for bins in shops, kitchens and offices.'),
    ('Green Tea (100 bags)', 'A pack of 100 green tea bags for the staff room or for serving visitors.'),
    ('Hand Soap Refill 1L', 'A 1-litre liquid hand soap refill for washroom and kitchen dispensers.'),
    ('Instant Coffee 200g', 'A 200-gram jar of instant coffee for quick hot drinks at work.'),
    ('LED Desk Lamp', 'An energy-saving LED desk lamp that gives bright light for reading and paperwork.'),
    ('Mango Juice 1L (12)', 'A case of twelve 1-litre cartons of mango juice for shop shelves or events.'),
    ('Microfiber Cloths (10)', 'A pack of 10 reusable microfiber cloths that wipe dust and spills without scratching.'),
    ('Mineral Water 1.5L (6)', 'A pack of six 1.5-litre bottles of mineral drinking water.'),
    ('Packing Tape (6 rolls)', 'Six rolls of clear packing tape for sealing cartons before they are shipped.'),
    ('Power Strip 6-way', 'A six-socket power strip that runs several devices from one wall outlet.'),
    ('Shipping Boxes Medium (25)', 'A bundle of 25 medium cardboard boxes for packing and shipping customer orders.'),
    ('Spiral Notebook A5', 'An A5 spiral-bound ruled notebook for notes, lists and lessons.'),
    ('Stapler Heavy Duty', 'A heavy-duty metal stapler that binds thick stacks of paper in one press.'),
    ('Sticky Notes Pack', 'A pack of colourful sticky notes for reminders and quick labels.'),
    ('Thermal Label Printer', 'A thermal printer that prints barcode and shipping labels without ink.'),
    ('USB-C Charging Cable', 'A USB-C cable for charging phones and laptops and moving data between them.'),
    ('Wireless Mouse', 'A cordless computer mouse that connects through a small USB receiver.')
  ) AS d (name, description)
 WHERE p.name = d.name AND p.description IS NULL;

-- copy_demo_sales (0005) seeds a new company from the demo company. Copy the
-- descriptions too, and any embeddings already made (same text, same model,
-- so the same vector), so a seeded company can be searched like the demo.
-- CREATE OR REPLACE keeps the function's privileges: the connector still
-- can't run it (0006).
CREATE OR REPLACE FUNCTION copy_demo_sales(target_org text)
RETURNS TABLE (customers bigint, products bigint, orders bigint, order_items bigint, flat_rows bigint)
LANGUAGE plpgsql
AS $$
BEGIN
  IF target_org IS NULL OR btrim(target_org) = '' OR target_org = 'demo' THEN
    RAISE EXCEPTION 'copy_demo_sales needs your own company id, not %', coalesce(quote_literal(target_org), 'NULL');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM staging.flat_sales f WHERE f.org_id = target_org) THEN
    INSERT INTO staging.flat_sales (org_id, order_no, order_date, customer_name, customer_email,
                                    customer_city, product_name, product_category, unit_price, quantity)
    SELECT target_org, f.order_no, f.order_date, f.customer_name, f.customer_email,
           f.customer_city, f.product_name, f.product_category, f.unit_price, f.quantity
      FROM staging.flat_sales f WHERE f.org_id = 'demo';
  END IF;

  INSERT INTO categories (org_id, name)
  SELECT target_org, c.name FROM categories c WHERE c.org_id = 'demo'
  ON CONFLICT (org_id, name) DO NOTHING;

  INSERT INTO customers (org_id, name, email, city)
  SELECT target_org, c.name, c.email, c.city FROM customers c WHERE c.org_id = 'demo'
  ON CONFLICT (org_id, email) DO NOTHING;

  INSERT INTO products (org_id, category_id, name, list_price,
                        description, description_embedding, description_embedding_model)
  SELECT target_org, tc.category_id, p.name, p.list_price,
         p.description, p.description_embedding, p.description_embedding_model
    FROM products p
    JOIN categories dc ON dc.org_id = p.org_id AND dc.category_id = p.category_id
    JOIN categories tc ON tc.org_id = target_org AND tc.name = dc.name
   WHERE p.org_id = 'demo'
  ON CONFLICT (org_id, name) DO NOTHING;

  INSERT INTO orders (org_id, order_no, customer_id, order_date)
  SELECT target_org, o.order_no, tcu.customer_id, o.order_date
    FROM orders o
    JOIN customers dcu ON dcu.org_id = o.org_id AND dcu.customer_id = o.customer_id
    JOIN customers tcu ON tcu.org_id = target_org AND tcu.email = dcu.email
   WHERE o.org_id = 'demo'
  ON CONFLICT (org_id, order_no) DO NOTHING;

  INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
  SELECT target_org, tor.order_id, tp.product_id, i.quantity, i.unit_price
    FROM order_items i
    JOIN orders   dor ON dor.org_id = i.org_id AND dor.order_id = i.order_id
    JOIN orders   tor ON tor.org_id = target_org AND tor.order_no = dor.order_no
    JOIN products dp  ON dp.org_id = i.org_id AND dp.product_id = i.product_id
    JOIN products tp  ON tp.org_id = target_org AND tp.name = dp.name
   WHERE i.org_id = 'demo'
  ON CONFLICT (org_id, order_id, product_id) DO NOTHING;

  RETURN QUERY SELECT
    (SELECT count(*) FROM customers   c WHERE c.org_id = target_org),
    (SELECT count(*) FROM products    p WHERE p.org_id = target_org),
    (SELECT count(*) FROM orders      o WHERE o.org_id = target_org),
    (SELECT count(*) FROM order_items i WHERE i.org_id = target_org),
    (SELECT count(*) FROM staging.flat_sales f WHERE f.org_id = target_org);
END;
$$;

-- The same guard as every company table (0007): forced, one policy, USING
-- for the rows a statement may see and WITH CHECK for the rows it may write.
ALTER TABLE policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON policy_documents
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_passages FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON policy_passages
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The connector searches passages, adds documents (a later tool) and removes
-- them. No UPDATE: a changed document is deleted and added again, so its
-- passages and embeddings never drift from its text. products needs nothing
-- new: the connector already reads it (0006), and only `npm run embed`, as
-- the owner, writes descriptions and embeddings.
GRANT SELECT, INSERT, DELETE ON policy_documents, policy_passages TO stockroom_app;

-- TRUNCATE ignores row-level security, and ALTER DEFAULT PRIVILEGES can't
-- take it from the owner (see 0009), so every new table revokes it itself.
REVOKE TRUNCATE ON policy_documents, policy_passages FROM CURRENT_USER;
