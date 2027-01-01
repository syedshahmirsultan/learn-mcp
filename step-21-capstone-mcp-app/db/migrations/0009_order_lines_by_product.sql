-- 0009_order_lines_by_product.sql
-- "How much of this product is on order?" is asked for every row of show_stock,
-- and the primary key of the lines starts with the order, not the product.
CREATE INDEX purchase_order_lines_by_product ON purchase_order_lines (org_id, product_id);
