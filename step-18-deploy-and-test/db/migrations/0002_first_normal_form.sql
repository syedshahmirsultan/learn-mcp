-- 0002_first_normal_form.sql
--
-- FIRST NORMAL FORM (1NF)
-- Rule: every cell holds ONE value of one type, there are no repeating
-- groups (lists packed into a cell, or product1/product2 columns), and every
-- row can be told apart by a key.
--
-- Where staging.flat_sales breaks it:
-- * product_name, product_category, unit_price and quantity: in 4 rows they
--   hold lists, e.g. 'Stapler Heavy Duty, Packing Tape (6 rolls)' with
--   quantity '1, 10'. "How many staplers did we sell?" can't be answered
--   with a plain SUM, because the numbers are hidden inside text.
-- * order_date, unit_price, quantity: numbers and dates stored as text, so
--   '1,250' or '2025-13-01' would be accepted.
-- * No key: nothing stops the same line being imported twice.
--
-- Fix: one row per product per order, typed columns, and a primary key.
-- The repeating data (customer and product details on every line) is still
-- here; 1NF doesn't forbid that. 2NF and 3NF do.

CREATE TABLE staging.sales_1nf (
  org_id           text          NOT NULL,
  order_no         text          NOT NULL,
  order_date       date          NOT NULL,
  customer_name    text          NOT NULL,
  customer_email   text          NOT NULL,
  customer_city    text          NOT NULL,
  product_name     text          NOT NULL,
  product_category text          NOT NULL,
  unit_price       numeric(10,2) NOT NULL CHECK (unit_price >= 0),
  quantity         integer       NOT NULL CHECK (quantity > 0),
  -- A product appears at most once per order, so (order, product) names one
  -- line. The company is part of the key: two companies may both have an
  -- order SO-1001.
  PRIMARY KEY (org_id, order_no, product_name)
);

-- Split each list cell into one row per item. unnest() with several arrays
-- walks them side by side: the 1st product with the 1st category, 1st price
-- and 1st quantity, and so on. A cell without commas becomes a one-item list.
INSERT INTO staging.sales_1nf
SELECT f.org_id,
       f.order_no,
       f.order_date::date,
       f.customer_name,
       f.customer_email,
       f.customer_city,
       btrim(item.product_name),
       btrim(item.product_category),
       btrim(item.unit_price)::numeric(10,2),
       btrim(item.quantity)::integer
  FROM staging.flat_sales AS f
 CROSS JOIN LATERAL unnest(
       string_to_array(f.product_name, ','),
       string_to_array(f.product_category, ','),
       string_to_array(f.unit_price, ','),
       string_to_array(f.quantity, ',')
     ) AS item(product_name, product_category, unit_price, quantity);
