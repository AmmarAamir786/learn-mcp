-- FIRST NORMAL FORM: each cell holds one value.
-- Broken by product_name, category, unit_price and quantity, which can hold lists such as "15; 7".
-- Fix: split each list, so every product in an order gets its own row.
CREATE TABLE staging.sales_1nf AS
SELECT
  flat.org_id,
  flat.order_id,
  flat.order_date,
  flat.customer_name,
  flat.customer_email,
  flat.customer_city,
  item.product_name,
  item.category,
  -- Now that each cell is one value, prices and quantities can be real numbers.
  item.unit_price::numeric(10, 2) AS unit_price,
  item.quantity::integer AS quantity
FROM staging.flat_sales AS flat
CROSS JOIN LATERAL unnest(
  string_to_array(flat.product_name, '; '),
  string_to_array(flat.category, '; '),
  string_to_array(flat.unit_price, '; '),
  string_to_array(flat.quantity, '; ')
) AS item (product_name, category, unit_price, quantity);

-- One row is now one product in one order, so those columns together identify it.
ALTER TABLE staging.sales_1nf ADD PRIMARY KEY (org_id, order_id, product_name);
