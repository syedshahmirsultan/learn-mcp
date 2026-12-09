-- 0003_second_normal_form.sql
--
-- SECOND NORMAL FORM (2NF)
-- Rule: be in 1NF, and every non-key column depends on the WHOLE key, not
-- just part of it. (It only matters when the key has several columns.)
--
-- staging.sales_1nf's key is (org_id, order_no, product_name). Check each
-- column: "if I know only part of the key, do I already know this?"
-- * order_date, customer_name, customer_email, customer_city: knowing the
--   order_no is enough. They depend on PART of the key (the order).
-- * product_category: knowing the product_name is enough. Also PART of the
--   key (the product).
-- * quantity: needs both the order and the product. Whole key. Stays.
-- * unit_price: needs both too. The same product sold for 680 in March and
--   730 in August (Green Tea), so the price paid is a fact about this line,
--   not about the product. Whole key. Stays.
--
-- Fix: move each partial dependency to a table keyed by just that part.
--   orders_2nf      (org_id, order_no)               -> date, customer details
--   products_2nf    (org_id, product_name)           -> category, list price
--   order_lines_2nf (org_id, order_no, product_name) -> quantity, unit_price

CREATE TABLE staging.orders_2nf (
  org_id         text NOT NULL,
  order_no       text NOT NULL,
  order_date     date NOT NULL,
  customer_name  text NOT NULL,
  customer_email text NOT NULL,
  customer_city  text NOT NULL,
  PRIMARY KEY (org_id, order_no)
);

CREATE TABLE staging.products_2nf (
  org_id           text          NOT NULL,
  product_name     text          NOT NULL,
  product_category text          NOT NULL,
  -- The catalog price today: the price of the product's most recent sale.
  list_price       numeric(10,2) NOT NULL CHECK (list_price >= 0),
  PRIMARY KEY (org_id, product_name)
);

CREATE TABLE staging.order_lines_2nf (
  org_id       text          NOT NULL,
  order_no     text          NOT NULL,
  product_name text          NOT NULL,
  quantity     integer       NOT NULL CHECK (quantity > 0),
  unit_price   numeric(10,2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_no, product_name),
  FOREIGN KEY (org_id, order_no)     REFERENCES staging.orders_2nf (org_id, order_no),
  FOREIGN KEY (org_id, product_name) REFERENCES staging.products_2nf (org_id, product_name)
);

-- Every line of an order repeats the same order details, so DISTINCT keeps one.
-- (If two lines of one order disagreed, this would fail on the primary key,
-- which is exactly the check we want.)
INSERT INTO staging.orders_2nf
SELECT DISTINCT org_id, order_no, order_date, customer_name, customer_email, customer_city
  FROM staging.sales_1nf;

-- One row per product; its list price is what it sold for most recently.
INSERT INTO staging.products_2nf
SELECT DISTINCT ON (org_id, product_name)
       org_id, product_name, product_category, unit_price
  FROM staging.sales_1nf
 ORDER BY org_id, product_name, order_date DESC, order_no DESC;

INSERT INTO staging.order_lines_2nf
SELECT org_id, order_no, product_name, quantity, unit_price
  FROM staging.sales_1nf;
