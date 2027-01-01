-- 0007_products_and_suppliers.sql
--
-- WHAT A COMPANY SELLS, AND WHO IT BUYS FROM. In third normal form: a product,
-- a supplier and a category are each written down once, and supplier_products
-- says who sells what, at which cost.
--
-- Every table here follows the rule in 0001: org_id first in every key, forced
-- row-level security, one policy. Each foreign key includes org_id, so a row can
-- never point at another company's row, not even for the owner role, which
-- row-level security doesn't stop.
--
-- NO DELETE for the server: orders and stock movements point at products and
-- suppliers for good. One that isn't used any more becomes active = false.

CREATE TABLE categories (
  org_id      text   NOT NULL CHECK (org_id <> ''),
  category_id bigint GENERATED ALWAYS AS IDENTITY,
  name        text   NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  PRIMARY KEY (org_id, category_id)
);
CREATE UNIQUE INDEX categories_name_key ON categories (org_id, lower(name));

CREATE TABLE suppliers (
  org_id      text        NOT NULL CHECK (org_id <> ''),
  supplier_id bigint      GENERATED ALWAYS AS IDENTITY,
  name        text        NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  phone       text        CHECK (length(phone) BETWEEN 3 AND 40),
  -- The day they usually come: 1 is Monday, 7 is Sunday (ISO 8601).
  visit_day   smallint    CHECK (visit_day BETWEEN 1 AND 7),
  -- Days from the phone call to the delivery.
  lead_days   smallint    CHECK (lead_days BETWEEN 0 AND 365),
  notes       text        CHECK (length(notes) <= 500),
  active      boolean     NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, supplier_id)
);
CREATE UNIQUE INDEX suppliers_name_key ON suppliers (org_id, lower(name));

CREATE TABLE products (
  org_id        text          NOT NULL CHECK (org_id <> ''),
  product_id    bigint        GENERATED ALWAYS AS IDENTITY,
  name          text          NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  -- "200 ml", "1 kg". Empty when there is only one, so that it can be in the unique key.
  size          text          NOT NULL DEFAULT '' CHECK (length(size) <= 40),
  category_id   bigint,
  -- What one of it is called: piece, packet, kg.
  unit          text          NOT NULL CHECK (length(unit) BETWEEN 1 AND 20),
  -- At or below this, it is low. NULL: nobody has decided yet, which is not the same as 0.
  reorder_point numeric(12,3) CHECK (reorder_point >= 0),
  -- Optional: a shop that uses paper registers may have no codes.
  code          text          CHECK (length(code) BETWEEN 1 AND 40),
  active        boolean       NOT NULL DEFAULT true,
  created_at    timestamptz   NOT NULL DEFAULT now(),
  updated_at    timestamptz   NOT NULL DEFAULT now(),
  -- NO STOCK FIGURE HERE. What is on hand is the sum of stock_movements (0008).
  PRIMARY KEY (org_id, product_id),
  FOREIGN KEY (org_id, category_id) REFERENCES categories (org_id, category_id)
);
CREATE UNIQUE INDEX products_name_size_key ON products (org_id, lower(name), lower(size));
CREATE UNIQUE INDEX products_code_key ON products (org_id, lower(code)) WHERE code IS NOT NULL;

CREATE TABLE supplier_products (
  org_id      text          NOT NULL CHECK (org_id <> ''),
  supplier_id bigint        NOT NULL,
  product_id  bigint        NOT NULL,
  -- For one unit, in the company's currency. NULL: not known yet.
  unit_cost   numeric(12,2) CHECK (unit_cost >= 0),
  -- How many units come in one pack, when the supplier sells packs.
  pack_size   integer       NOT NULL DEFAULT 1 CHECK (pack_size BETWEEN 1 AND 100000),
  preferred   boolean       NOT NULL DEFAULT false,
  PRIMARY KEY (org_id, supplier_id, product_id),
  FOREIGN KEY (org_id, supplier_id) REFERENCES suppliers (org_id, supplier_id),
  FOREIGN KEY (org_id, product_id)  REFERENCES products  (org_id, product_id)
);
-- At most one preferred supplier for each product. Also finds a product's suppliers.
CREATE UNIQUE INDEX supplier_products_one_preferred ON supplier_products (org_id, product_id) WHERE preferred;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['categories', 'suppliers', 'products', 'supplier_products'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
      USING      (org_id = current_setting('app.tenant_id', true))
      WITH CHECK (org_id = current_setting('app.tenant_id', true))$p$, t);
  END LOOP;
END
$$;

GRANT SELECT, INSERT         ON categories        TO stockroom_app;
GRANT SELECT, INSERT, UPDATE ON suppliers         TO stockroom_app;
GRANT SELECT, INSERT, UPDATE ON products          TO stockroom_app;
GRANT SELECT, INSERT, UPDATE ON supplier_products TO stockroom_app;
