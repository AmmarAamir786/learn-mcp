-- SEARCH BY MEANING (step 8): pgvector, sales policies split into passages, and product descriptions.
-- An embedding is a list of 1,024 numbers (from the bge-m3 model) that stands for a text's meaning.
-- Texts with similar meaning get similar lists, so "closest list" finds "closest meaning".

CREATE EXTENSION IF NOT EXISTS vector;

-- One row per policy document of a company, such as its discount policy.
CREATE TABLE policy_documents (
  org_id text NOT NULL,
  document_id text NOT NULL CHECK (document_id ~ '^[a-z0-9-]{1,40}$'),
  title text NOT NULL,
  version integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, document_id)
);

-- One row per rule (passage) of a document, with its embedding. "line" is the rule's number,
-- so an answer can cite "discounts, rule 3".
CREATE TABLE policy_passages (
  org_id text NOT NULL,
  document_id text NOT NULL,
  line integer NOT NULL CHECK (line > 0),
  content text NOT NULL,
  embedding vector(1024) NOT NULL,
  PRIMARY KEY (org_id, document_id, line),
  -- The company is in the key, so a passage can only belong to its own company's document.
  FOREIGN KEY (org_id, document_id) REFERENCES policy_documents ON DELETE CASCADE
);

-- A plain sentence about each product, and its embedding, for find_products.
ALTER TABLE products ADD COLUMN description text;
ALTER TABLE products ADD COLUMN description_embedding vector(1024);

-- The same forced row-level security as every business table (step 6).
ALTER TABLE policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON policy_documents
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_passages FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON policy_passages
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- add_policy_document replaces a document's passages, so the server may delete them too.
GRANT SELECT, INSERT, UPDATE, DELETE ON policy_documents, policy_passages TO stockroom_app;
REVOKE TRUNCATE ON policy_documents, policy_passages FROM PUBLIC, stockroom_app, CURRENT_USER;

-- Descriptions for the sample products, in every company that has them. Updated as each company,
-- because row-level security is forced on products.
DO $$
DECLARE company text;
BEGIN
  FOR company IN SELECT DISTINCT org_id FROM staging.flat_sales LOOP
    PERFORM set_config('app.tenant_id', company, true);
    UPDATE products SET description = CASE name
      WHEN 'Basmati Rice 5kg' THEN 'Long-grain aromatic rice in a 5 kg bag, for biryani, pulao and everyday meals.'
      WHEN 'Black Tea 500g' THEN 'Strong loose black tea leaves in a 500 g pack, for doodh patti and chai.'
      WHEN 'Cooking Oil 1L' THEN 'Refined vegetable cooking oil in a 1 litre bottle, for frying and everyday cooking.'
      WHEN 'Dish Soap 1L' THEN 'Liquid dishwashing soap in a 1 litre bottle, for cleaning plates, pots and pans.'
      WHEN 'Garam Masala 100g' THEN 'A warm ground spice blend in a 100 g pack, for curries, karahi and rice dishes.'
      WHEN 'Green Tea 100 bags' THEN 'Light green tea in a box of 100 tea bags, for a calm, healthy cup.'
      WHEN 'Mango Juice 1L' THEN 'Sweet mango fruit juice in a 1 litre carton, served chilled as a summer drink.'
      WHEN 'Olive Oil 500ml' THEN 'Extra virgin olive oil in a 500 ml bottle, for salads and light cooking.'
      WHEN 'Red Chilli Powder 200g' THEN 'Hot ground red chilli in a 200 g pack, to make food spicy.'
      WHEN 'Red Lentils 1kg' THEN 'Split red lentils (masoor daal) in a 1 kg bag, quick to cook into daal.'
      WHEN 'Turmeric 200g' THEN 'Ground turmeric (haldi) in a 200 g pack, for colour and flavour in curries.'
      WHEN 'Wheat Flour 10kg' THEN 'Whole wheat flour (atta) in a 10 kg bag, for roti, chapati and paratha.'
    END;
  END LOOP;
END
$$;
