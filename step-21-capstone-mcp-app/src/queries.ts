// Every SQL query the inventory tools run, in one place, so test/isolation.test.ts can check each one.
// Rule: every query filters by its company with "org_id = $1", in front of row-level security.

// Stock on hand is the sum of a product's movements; "on order" is what open purchase orders will bring.
// $2: search text or NULL; $3: only products at or below their reorder level.
export const STOCK_LEVELS = `
  SELECT p.product_id, p.sku, p.name, p.unit, p.reorder_level, p.reorder_qty, p.unit_cost::float8 AS unit_cost,
    s.name AS supplier, coalesce(m.on_hand, 0)::int AS on_hand, coalesce(o.on_order, 0)::int AS on_order
  FROM products AS p
  LEFT JOIN suppliers AS s ON s.org_id = p.org_id AND s.supplier_id = p.supplier_id
  LEFT JOIN (SELECT org_id, product_id, sum(quantity) AS on_hand FROM stock_movements WHERE org_id = $1 GROUP BY org_id, product_id) AS m
    ON m.org_id = p.org_id AND m.product_id = p.product_id
  LEFT JOIN (
    SELECT l.org_id, l.product_id, sum(l.quantity) AS on_order FROM po_lines AS l
    JOIN purchase_orders AS po ON po.org_id = l.org_id AND po.po_id = l.po_id
    WHERE l.org_id = $1 AND po.status IN ('pending_approval', 'approved', 'sent') GROUP BY l.org_id, l.product_id
  ) AS o ON o.org_id = p.org_id AND o.product_id = p.product_id
  WHERE p.org_id = $1
    AND ($2::text IS NULL OR p.name ILIKE '%' || $2::text || '%' OR p.sku ILIKE '%' || $2::text || '%')
    AND (NOT $3::boolean OR coalesce(m.on_hand, 0) <= p.reorder_level)
  ORDER BY p.name
  LIMIT 100`;

// One product by SKU, exact name, or part of its name ("cooking oil" finds "Cooking Oil 1L"), so the model
// doesn't need a lookup call first. A part of a name counts only when it matches exactly one product:
// "oil" matches two, so it finds none, and the tool asks which one.
export const FIND_PRODUCT = `
  WITH m AS (
    SELECT p.product_id, p.sku, p.name, p.unit, p.unit_cost::float8 AS unit_cost, p.supplier_id, s.name AS supplier, p.reorder_level, p.reorder_qty,
           (upper(p.sku) = upper($2) OR lower(p.name) = lower($2)) AS exact
    FROM products AS p
    LEFT JOIN suppliers AS s ON s.org_id = p.org_id AND s.supplier_id = p.supplier_id
    WHERE p.org_id = $1 AND (upper(p.sku) = upper($2) OR position(lower($2) in lower(p.name)) > 0))
  SELECT product_id, sku, name, unit, unit_cost, supplier_id, supplier, reorder_level, reorder_qty FROM m
  WHERE exact OR (NOT EXISTS (SELECT 1 FROM m WHERE exact) AND (SELECT count(*) FROM m) = 1)
  ORDER BY exact DESC LIMIT 1`;

export const PRODUCT_MOVEMENTS = `
  SELECT to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS date, to_char(at AT TIME ZONE 'UTC', 'HH24:MI') AS time, quantity, reason, note, po_id, user_id
  FROM stock_movements WHERE org_id = $1 AND product_id = $2 ORDER BY movement_id DESC LIMIT 10`;

export const ON_HAND = `SELECT coalesce(sum(quantity), 0)::int AS on_hand FROM stock_movements WHERE org_id = $1 AND product_id = $2`;

// Locks these products ($2, product IDs) until the transaction ends. Two people changing the same product's stock, or
// ordering it, then go one after the other, so the second one checks what the first one saved. Run it BEFORE the check.
// Always in product_id order, so two requests that share several products can't wait for each other for ever.
// NO KEY UPDATE: it blocks other holders of this lock, but not the rows a delivery adds that point at the product.
export const LOCK_PRODUCTS = `SELECT product_id FROM products WHERE org_id = $1 AND product_id = ANY($2::int[]) ORDER BY product_id FOR NO KEY UPDATE`;

export const LIST_SUPPLIERS = `
  SELECT s.supplier_id, s.name, s.email, s.lead_days, s.terms, count(p.product_id)::int AS products
  FROM suppliers AS s LEFT JOIN products AS p ON p.org_id = s.org_id AND p.supplier_id = s.supplier_id
  WHERE s.org_id = $1 GROUP BY s.org_id, s.supplier_id ORDER BY s.name LIMIT 100`;

export const FIND_SUPPLIER = `SELECT supplier_id, name, email, lead_days FROM suppliers WHERE org_id = $1 AND lower(name) = lower($2)`;

// When an order should arrive: the supplier's delivery days after it was sent (or, before it is sent, after it was placed).
// Null once it has been received or cancelled, because then nothing is expected any more.
const EXPECTED = `CASE WHEN po.status IN ('pending_approval', 'approved', 'sent')
    THEN to_char((coalesce(po.sent_at, po.created_at) + make_interval(days => s.lead_days)) AT TIME ZONE 'UTC', 'YYYY-MM-DD') END`;

// Open purchase orders that already contain any of these products ($2, product IDs), so the same thing isn't ordered twice.
export const OPEN_POS_FOR_PRODUCTS = `
  SELECT po.po_id, po.status, s.name AS supplier, p.name AS product, l.quantity
  FROM po_lines AS l
  JOIN purchase_orders AS po ON po.org_id = l.org_id AND po.po_id = l.po_id
  JOIN suppliers AS s ON s.org_id = po.org_id AND s.supplier_id = po.supplier_id
  JOIN products AS p ON p.org_id = l.org_id AND p.product_id = l.product_id
  WHERE l.org_id = $1 AND l.product_id = ANY($2::int[]) AND po.status IN ('pending_approval', 'approved', 'sent')
  ORDER BY po.po_id, p.name`;

// $2: a status, or NULL for every open purchase order.
export const LIST_POS = `
  SELECT po.po_id, po.status, s.name AS supplier, to_char(po.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS created,
    ${EXPECTED} AS expected,
    count(l.product_id)::int AS lines, coalesce(sum(l.quantity * l.unit_cost), 0)::float8 AS total
  FROM purchase_orders AS po
  JOIN suppliers AS s ON s.org_id = po.org_id AND s.supplier_id = po.supplier_id
  LEFT JOIN po_lines AS l ON l.org_id = po.org_id AND l.po_id = po.po_id
  WHERE po.org_id = $1 AND ($2::text IS NULL AND po.status IN ('pending_approval', 'approved', 'sent') OR po.status = $2)
  GROUP BY po.org_id, po.po_id, s.name, s.lead_days ORDER BY po.po_id DESC LIMIT 50`;

export const GET_PO = `
  SELECT po.po_id, po.status, po.note, po.created_by, po.approved_by, po.reminders, po.cancelled_reason, s.name AS supplier, s.email AS supplier_email,
    to_char(po.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS created, ${EXPECTED} AS expected
  FROM purchase_orders AS po JOIN suppliers AS s ON s.org_id = po.org_id AND s.supplier_id = po.supplier_id
  WHERE po.org_id = $1 AND po.po_id = $2`;

export const PO_LINES = `
  SELECT p.sku, p.name AS product, l.quantity, l.unit_cost::float8 AS unit_cost, (l.quantity * l.unit_cost)::float8 AS line_total, l.product_id
  FROM po_lines AS l JOIN products AS p ON p.org_id = l.org_id AND p.product_id = l.product_id
  WHERE l.org_id = $1 AND l.po_id = $2 ORDER BY p.name`;

export const DASHBOARD_TOTALS = `
  WITH stock AS (
    SELECT p.product_id, p.unit_cost, p.reorder_level, coalesce(sum(m.quantity), 0) AS on_hand
    FROM products AS p LEFT JOIN stock_movements AS m ON m.org_id = p.org_id AND m.product_id = p.product_id
    WHERE p.org_id = $1 GROUP BY p.product_id, p.unit_cost, p.reorder_level
  )
  SELECT (SELECT coalesce(sum(on_hand * unit_cost), 0)::float8 FROM stock) AS stock_value,
    (SELECT count(*)::int FROM stock WHERE on_hand <= reorder_level) AS low_items,
    (SELECT count(*)::int FROM purchase_orders WHERE org_id = $1 AND status IN ('pending_approval', 'approved', 'sent')) AS open_pos,
    (SELECT count(*)::int FROM purchase_orders WHERE org_id = $1 AND status = 'pending_approval') AS awaiting_approval,
    (SELECT coalesce(-sum(quantity), 0)::int FROM stock_movements WHERE org_id = $1 AND reason = 'sale' AND at > now() - interval '30 days') AS units_sold_30d`;

export const TOP_SELLERS = `
  SELECT p.name AS label, -sum(m.quantity)::int AS value
  FROM stock_movements AS m JOIN products AS p ON p.org_id = m.org_id AND p.product_id = m.product_id
  WHERE m.org_id = $1 AND m.reason = 'sale' AND m.at > now() - interval '30 days'
  GROUP BY p.name ORDER BY value DESC, p.name LIMIT 8`;

// Every read query, with sample parameters, for the query check.
export const READ_QUERIES: Record<string, { sql: string; params: (orgId: string) => unknown[] }> = {
  stock_levels: { sql: STOCK_LEVELS, params: (orgId) => [orgId, null, false] },
  stock_levels_low: { sql: STOCK_LEVELS, params: (orgId) => [orgId, "o", true] },
  find_product: { sql: FIND_PRODUCT, params: (orgId) => [orgId, "OIL-1L"] },
  product_movements: { sql: PRODUCT_MOVEMENTS, params: (orgId) => [orgId, 1] },
  on_hand: { sql: ON_HAND, params: (orgId) => [orgId, 1] },
  list_suppliers: { sql: LIST_SUPPLIERS, params: (orgId) => [orgId] },
  find_supplier: { sql: FIND_SUPPLIER, params: (orgId) => [orgId, "Karachi Foods Wholesale"] },
  list_pos: { sql: LIST_POS, params: (orgId) => [orgId, null] },
  list_pos_received: { sql: LIST_POS, params: (orgId) => [orgId, "received"] },
  get_po: { sql: GET_PO, params: (orgId) => [orgId, 5001] },
  po_lines: { sql: PO_LINES, params: (orgId) => [orgId, 5001] },
  open_pos_for_products: { sql: OPEN_POS_FOR_PRODUCTS, params: (orgId) => [orgId, [1, 2]] },
  dashboard_totals: { sql: DASHBOARD_TOTALS, params: (orgId) => [orgId] },
  top_sellers: { sql: TOP_SELLERS, params: (orgId) => [orgId] },
};
