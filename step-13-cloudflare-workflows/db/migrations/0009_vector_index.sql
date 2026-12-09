-- An HNSW index finds the nearest embeddings without comparing the question with every passage.
-- At a few dozen passages per company Postgres still reads them all (it is faster), and EXPLAIN shows
-- a plain scan. The index starts to matter at tens of thousands of passages. See NOTES.md.
-- vector_cosine_ops matches the <=> (cosine distance) operator the search uses.
CREATE INDEX policy_passages_embedding ON policy_passages USING hnsw (embedding vector_cosine_ops);
CREATE INDEX products_description_embedding ON products USING hnsw (description_embedding vector_cosine_ops);
