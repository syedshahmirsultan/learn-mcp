-- The three anomalies of staging.flat_sales, for the Neon SQL Editor (dev branch).
-- Same as `npm run db:anomalies`. Everything is rolled back at the end.
BEGIN;

-- 1. UPDATE ANOMALY ----------------------------------------------------------
-- Already in the data: one customer, two cities.
SELECT customer_email, array_agg(DISTINCT customer_city) AS cities, count(*) AS rows
  FROM staging.flat_sales GROUP BY customer_email HAVING count(DISTINCT customer_city) > 1;
-- Bilal moves; we update only his latest order's rows...
UPDATE staging.flat_sales SET customer_city = 'Hyderabad'
 WHERE order_no = (SELECT max(order_no) FROM staging.flat_sales WHERE customer_email = 'bilal@ahmedtraders.pk');
-- ...and now he has two cities too.
SELECT customer_city, count(*) FROM staging.flat_sales
 WHERE customer_email = 'bilal@ahmedtraders.pk' GROUP BY customer_city;

-- 2. INSERT ANOMALY ----------------------------------------------------------
-- A product nobody has bought yet can't be stored on its own:
SAVEPOINT s;
INSERT INTO staging.flat_sales (product_name, product_category, unit_price)
VALUES ('Barcode Scanner', 'Electronics', '9500.00');   -- fails: order_no is NOT NULL
ROLLBACK TO SAVEPOINT s;
-- Only a fake sale gets it in, and the fake customer and order now count as real:
INSERT INTO staging.flat_sales (order_no, order_date, customer_name, customer_email,
       product_name, product_category, unit_price, quantity)
VALUES ('NONE', '2025-12-31', 'No customer', 'none', 'Barcode Scanner', 'Electronics', '9500.00', '0');
SELECT count(DISTINCT customer_email) AS customers, count(DISTINCT order_no) AS orders FROM staging.flat_sales;

-- 3. DELETE ANOMALY ----------------------------------------------------------
SELECT order_no, customer_name, customer_city, product_category, unit_price
  FROM staging.flat_sales WHERE product_name = 'Thermal Label Printer';
DELETE FROM staging.flat_sales
 WHERE order_no = (SELECT order_no FROM staging.flat_sales WHERE product_name = 'Thermal Label Printer');
-- The product's price and category, and Imran's email and city, went with it:
SELECT (SELECT count(*) FROM staging.flat_sales WHERE product_name = 'Thermal Label Printer') AS printer_rows,
       (SELECT count(*) FROM staging.flat_sales WHERE customer_email = 'imran@shahpharmacy.pk') AS imran_rows;

ROLLBACK;
