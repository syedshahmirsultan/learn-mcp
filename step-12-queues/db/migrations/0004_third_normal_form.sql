-- 0004_third_normal_form.sql
--
-- THIRD NORMAL FORM (3NF)
-- Rule: be in 2NF, and no non-key column depends on ANOTHER non-key column.
-- Every fact is about the key, the whole key, and nothing but the key.
--
-- Where the 2NF tables still break it:
-- * staging.orders_2nf: order_no -> customer_email -> customer_name,
--   customer_city. Name and city describe the CUSTOMER, not the order; they
--   depend on the key only through customer_email (a "transitive"
--   dependency). That's why Ayesha Khan has two cities: her city is copied
--   onto each of her 10 orders, and when she moved only the newest copy
--   says Islamabad. Fix: a customers table, and orders keep only a
--   customer_id, so her city is stored once.
-- * staging.products_2nf: product_category is a plain text value, which is
--   not a 3NF violation on its own (it depends on the product). We still
--   give categories their own table, for the same reason as customers: the
--   name "Packaging" is then stored ONCE, so renaming it is one UPDATE, and a
--   typo like "Packagng" can't create a new category by accident.
--
-- The final design, in the public schema. Every table is owned by a company:
-- * org_id is the Better Auth organization id from step 04 ('demo' for the
--   demo company), and it is the FIRST column of every primary key, e.g.
--   PRIMARY KEY (org_id, order_id).
-- * Every foreign key includes org_id, e.g.
--   FOREIGN KEY (org_id, customer_id) REFERENCES customers (org_id, customer_id).
--   An order can only point at a customer row with the SAME org_id, so no
--   row can ever point at another company's row, even if a query is wrong.
-- * Ids come from GENERATED ALWAYS AS IDENTITY, so nobody types them.
--
-- KEPT ON PURPOSE: order_items.unit_price. It looks like a copy of
-- products.list_price, which 3NF would remove. But it is a different fact:
-- the price THIS customer paid on THIS order. Prices change (Green Tea went
-- from 680 to 730 in July); if order lines read today's list price, last
-- spring's invoices and revenue would silently change. So the price at the
-- time of sale is stored on the line, and list_price is only the catalog
-- price for new orders.

CREATE TABLE categories (
  org_id      text    NOT NULL CHECK (org_id <> ''),
  category_id integer GENERATED ALWAYS AS IDENTITY,
  name        text    NOT NULL CHECK (btrim(name) <> ''),
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

CREATE TABLE customers (
  org_id      text    NOT NULL CHECK (org_id <> ''),
  customer_id integer GENERATED ALWAYS AS IDENTITY,
  name        text    NOT NULL CHECK (btrim(name) <> ''),
  email       text    NOT NULL CHECK (email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  city        text    NOT NULL CHECK (btrim(city) <> ''),
  PRIMARY KEY (org_id, customer_id),
  -- One customer per email within a company (another company may have the
  -- same customer: their rows are separate).
  UNIQUE (org_id, email)
);

CREATE TABLE products (
  org_id      text          NOT NULL CHECK (org_id <> ''),
  product_id  integer       GENERATED ALWAYS AS IDENTITY,
  category_id integer       NOT NULL,
  name        text          NOT NULL CHECK (btrim(name) <> ''),
  list_price  numeric(10,2) NOT NULL CHECK (list_price >= 0),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, name),
  FOREIGN KEY (org_id, category_id) REFERENCES categories (org_id, category_id)
);

CREATE TABLE orders (
  org_id      text    NOT NULL CHECK (org_id <> ''),
  order_id    integer GENERATED ALWAYS AS IDENTITY,
  order_no    text    NOT NULL CHECK (btrim(order_no) <> ''),
  customer_id integer NOT NULL,
  order_date  date    NOT NULL CHECK (order_date >= DATE '2000-01-01'),
  PRIMARY KEY (org_id, order_id),
  UNIQUE (org_id, order_no),
  FOREIGN KEY (org_id, customer_id) REFERENCES customers (org_id, customer_id)
);

CREATE TABLE order_items (
  org_id     text          NOT NULL CHECK (org_id <> ''),
  order_id   integer       NOT NULL,
  product_id integer       NOT NULL,
  quantity   integer       NOT NULL CHECK (quantity > 0),
  -- The copy on purpose: the price paid, frozen at the time of sale.
  unit_price numeric(10,2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_id, product_id),
  -- Deleting an order deletes its lines; a product that was sold can't be
  -- deleted (the default, NO ACTION), so history never loses its product.
  FOREIGN KEY (org_id, order_id)   REFERENCES orders (org_id, order_id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id)
);

-- Postgres indexes primary keys and UNIQUE columns itself, but not the
-- referencing side of a foreign key. These keep joins (and deletes) fast.
CREATE INDEX products_category_idx  ON products (org_id, category_id);
CREATE INDEX orders_customer_idx    ON orders (org_id, customer_id);
CREATE INDEX orders_date_idx        ON orders (org_id, order_date);
CREATE INDEX order_items_product_idx ON order_items (org_id, product_id);

-- Move the data from the 2NF tables.
INSERT INTO categories (org_id, name)
SELECT DISTINCT org_id, product_category FROM staging.products_2nf ORDER BY 1, 2;

-- One row per customer. Ayesha Khan's orders disagree about her city; we
-- keep the city on her MOST RECENT order (she moved), a cleaning decision
-- recorded in NOTES.md.
INSERT INTO customers (org_id, name, email, city)
SELECT org_id, customer_name, customer_email, customer_city
  FROM (SELECT DISTINCT ON (org_id, customer_email) *
          FROM staging.orders_2nf
         ORDER BY org_id, customer_email, order_date DESC, order_no DESC) AS latest
 ORDER BY customer_name;

INSERT INTO products (org_id, category_id, name, list_price)
SELECT p.org_id, c.category_id, p.product_name, p.list_price
  FROM staging.products_2nf p
  JOIN categories c ON c.org_id = p.org_id AND c.name = p.product_category
 ORDER BY p.product_name;

INSERT INTO orders (org_id, order_no, customer_id, order_date)
SELECT o.org_id, o.order_no, c.customer_id, o.order_date
  FROM staging.orders_2nf o
  JOIN customers c ON c.org_id = o.org_id AND c.email = o.customer_email
 ORDER BY o.order_no;

INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
SELECT l.org_id, o.order_id, p.product_id, l.quantity, l.unit_price
  FROM staging.order_lines_2nf l
  JOIN orders   o ON o.org_id = l.org_id AND o.order_no = l.order_no
  JOIN products p ON p.org_id = l.org_id AND p.name = l.product_name;
