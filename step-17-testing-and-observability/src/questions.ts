// One company's sales, with every fact joined back together.
// $1 is the company, and $2 and $3 are the first and last day (empty means no limit).
export const SALES = `
  WITH sales AS (
    SELECT o.order_id, o.order_date, c.name AS customer, c.city, p.name AS product, p.price AS price_now,
           k.name AS category, i.quantity, i.unit_price, i.quantity * i.unit_price AS revenue
    FROM orders AS o
    JOIN customers AS c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
    JOIN order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id
    JOIN products AS p ON p.org_id = i.org_id AND p.product_id = i.product_id
    JOIN categories AS k ON k.org_id = p.org_id AND k.category_id = p.category_id
    WHERE o.org_id = $1
      AND ($2::date IS NULL OR o.order_date >= $2::date)
      AND ($3::date IS NULL OR o.order_date <= $3::date)
  )`;

// The ten questions. We wrote the SQL, so the model can only choose one of these.
// "::float8" turns exact database numbers into ordinary JavaScript numbers.
const QUESTIONS = {
  monthly_revenue: `SELECT to_char(order_date, 'YYYY-MM') AS month, sum(revenue)::float8 AS revenue, count(DISTINCT order_id)::int AS orders
    FROM sales GROUP BY month ORDER BY month`,
  top_products: `SELECT product, sum(revenue)::float8 AS revenue, sum(quantity)::int AS units
    FROM sales GROUP BY product ORDER BY revenue DESC, product LIMIT 10`,
  slowest_products: `SELECT product, sum(quantity)::int AS units, sum(revenue)::float8 AS revenue
    FROM sales GROUP BY product ORDER BY units, product LIMIT 10`,
  best_customers: `SELECT customer, city, sum(revenue)::float8 AS revenue, count(DISTINCT order_id)::int AS orders
    FROM sales GROUP BY customer, city ORDER BY revenue DESC, customer LIMIT 10`,
  repeat_customers: `SELECT customer, count(DISTINCT order_id)::int AS orders
    FROM sales GROUP BY customer HAVING count(DISTINCT order_id) > 1 ORDER BY orders DESC, customer LIMIT 10`,
  quiet_customers: `SELECT customer, max(order_date)::text AS last_order
    FROM sales GROUP BY customer ORDER BY last_order, customer LIMIT 10`,
  revenue_by_category: `SELECT category, sum(revenue)::float8 AS revenue
    FROM sales GROUP BY category ORDER BY revenue DESC, category`,
  revenue_by_city: `SELECT city, sum(revenue)::float8 AS revenue
    FROM sales GROUP BY city ORDER BY revenue DESC, city`,
  average_order: `SELECT count(DISTINCT order_id)::int AS orders, round(sum(revenue) / count(DISTINCT order_id), 2)::float8 AS average_order
    FROM sales HAVING count(*) > 0`,
  price_changes: `SELECT product, min(unit_price)::float8 AS lowest_sold_at, max(unit_price)::float8 AS highest_sold_at, price_now::float8 AS price_now
    FROM sales GROUP BY product, price_now HAVING min(unit_price) <> max(unit_price) ORDER BY product`,
};

export type Question = keyof typeof QUESTIONS;
export const questionNames = Object.keys(QUESTIONS) as [Question, ...Question[]];

export function questionSql(question: Question) {
  return `${SALES} ${QUESTIONS[question]}`;
}
