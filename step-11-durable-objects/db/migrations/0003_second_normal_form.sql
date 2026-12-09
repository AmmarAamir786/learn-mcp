-- SECOND NORMAL FORM: every fact depends on the whole key, not part of it.
-- The key is the order and the product together.
-- Broken by order_date and the customer columns (they depend only on the order)
-- and by category (it depends only on the product).
-- Fix: give orders and products their own tables.
CREATE TABLE staging.orders_2nf AS
SELECT DISTINCT org_id, order_id, order_date, customer_name, customer_email, customer_city
FROM staging.sales_1nf;

ALTER TABLE staging.orders_2nf ADD PRIMARY KEY (org_id, order_id);

-- The newest sale price becomes the product's price in the catalog.
CREATE TABLE staging.products_2nf AS
SELECT DISTINCT ON (org_id, product_name) org_id, product_name, category, unit_price AS price
FROM staging.sales_1nf
ORDER BY org_id, product_name, order_date DESC, order_id DESC;

ALTER TABLE staging.products_2nf ADD PRIMARY KEY (org_id, product_name);

-- What is left depends on both the order and the product.
CREATE TABLE staging.order_items_2nf AS
SELECT org_id, order_id, product_name, quantity, unit_price
FROM staging.sales_1nf;
