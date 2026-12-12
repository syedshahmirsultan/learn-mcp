-- 0005_copy_demo_sales.sql
--
-- copy_demo_sales('<your org id>') copies the demo company's sales into your
-- own company (the one your signed-in account belongs to), so the tools show
-- you data. `npm run db:seed-my-company -- --org <id>` calls it.
--
-- It is safe to run twice: rows already copied are skipped (ON CONFLICT on
-- the UNIQUE keys), and the flat spreadsheet is copied only once. New ids are
-- generated for your company, and every link is rebuilt by name, email and
-- order number inside your company, so nothing points back at 'demo'.

CREATE FUNCTION copy_demo_sales(target_org text)
RETURNS TABLE (customers bigint, products bigint, orders bigint, order_items bigint, flat_rows bigint)
LANGUAGE plpgsql
AS $$
BEGIN
  IF target_org IS NULL OR btrim(target_org) = '' OR target_org = 'demo' THEN
    RAISE EXCEPTION 'copy_demo_sales needs your own company id, not %', coalesce(quote_literal(target_org), 'NULL');
  END IF;

  -- The spreadsheet, so compare_designs can compare flat and normalized data.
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

  INSERT INTO products (org_id, category_id, name, list_price)
  SELECT target_org, tc.category_id, p.name, p.list_price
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
