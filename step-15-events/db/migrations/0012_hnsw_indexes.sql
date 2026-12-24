-- 0012_hnsw_indexes.sql
--
-- HNSW VECTOR INDEXES (step 08). Without an index, a search by meaning reads
-- every passage of the company and sorts them by distance: exact, and fast
-- while a company has a few hundred passages (npm run db:explain shows
-- "Seq Scan" and well under a millisecond today). HNSW (a graph of
-- neighbours) finds the nearest ones without reading them all, which starts
-- to pay off at thousands to tens of thousands of passages per company (see
-- NOTES.md, Index and cost). It is APPROXIMATE: re-run npm run
-- eval:retrieval after any change to it.
--
-- vector_cosine_ops matches the <=> (cosine distance) the searches use; an
-- index built for another operator would never be used.
--
-- The company filter: the index holds every company's vectors, and the
-- search keeps only its own company's (org_id, and row-level security on
-- top). HNSW looks at ef_search candidates (40 by default) and THEN filters,
-- so with many companies it could find fewer than three of yours. pgvector
-- 0.8's iterative index scans keep searching until enough rows pass the
-- filter; the connector role gets that by default below. relaxed_order may
-- return rows slightly out of order, which is why the searches sort again
-- in their outer query (src/sales/search.ts).
--
-- Plain CREATE INDEX (not CONCURRENTLY) because each migration runs in one
-- transaction; at this size it takes well under a second.

CREATE INDEX IF NOT EXISTS policy_passages_embedding_hnsw
  ON policy_passages USING hnsw (embedding vector_cosine_ops);

CREATE INDEX IF NOT EXISTS products_description_embedding_hnsw
  ON products USING hnsw (description_embedding vector_cosine_ops)
  WHERE description_embedding IS NOT NULL;

-- Every new connection of the connector role (through Hyperdrive) starts with
-- iterative index scans on. Roles are shared by all databases of a branch,
-- so running this in each tenant database is harmless.
ALTER ROLE stockroom_app SET hnsw.iterative_scan = 'relaxed_order';
