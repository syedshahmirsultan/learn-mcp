# Step 08 notes

**Live MCP server**: https://learn-mcp-step-08.shahmirsultan-learn-mcp.workers.dev/mcp
**Defense Video ** : https://www.loom.com/share/3c51f87a08684c20be395056e75db433

## Evals

The retrieval question set is `evals/retrieval.json`: 12 policy questions (six per company, five that the policies answer and one off-topic) and 3 product-code questions. `npm run eval:retrieval` asks them with the server's own search code, in one transaction that is rolled back. Run on 2026-12-10 against step-08-dev.

### Policy questions with bge-m3 (`@cf/baai/bge-m3`)

| Company | Question | Expected | Top 3 (similarity) | Pass at 0.55 |
| --- | --- | --- | --- | --- |
| A | Can I give a new customer 15% off? | discounts:6 | discounts:6 (0.729), discounts:3 (0.695), discounts:5 (0.678) | yes |
| A | Who has to approve a 12% discount? | discounts:4 | discounts:4 (0.704), discounts:5 (0.600), discounts:3 (0.580) | yes |
| A | The customer opened the box and the item is faulty. Can they still send it back? | returns:4 | returns:4 (0.690), returns:7 (0.649), returns:3 (0.638) | yes |
| A | How long until a customer gets their refund? | returns:6 | returns:3 (0.726), returns:6 (0.690), credit-terms:6 (0.624) | yes |
| A | What happens when a customer's invoice is three weeks overdue? | credit-terms:6 | credit-terms:6 (0.752), credit-terms:4 (0.672), returns:5 (0.654) | yes |
| A | What will the weather be in Lahore tomorrow? | abstain | credit-terms:7 (0.353), credit-terms:5 (0.341), returns:4 (0.331) | yes |
| B | Can I give a new customer 15% off? | discounts:6 | discounts:3 (0.719), discounts:6 (0.647), credit-terms:3 (0.634) | yes |
| B | Can I add a discount on top of the Eid sale promotion? | discounts:7 | discounts:3 (0.602), discounts:4 (0.587), discounts:7 (0.573) | yes |
| B | Do customers get their money back in cash when they return goods? | returns:4 | returns:4 (0.713), credit-terms:3 (0.655), returns:6 (0.587) | yes |
| B | Can a customer return a wireless mouse after opening the packaging? | returns:6 | returns:6 (0.635), returns:3 (0.566), returns:4 (0.515) | yes |
| B | How much credit can one customer have? | credit-terms:5 | credit-terms:5 (0.724), discounts:4 (0.564), discounts:3 (0.556) | yes |
| B | How do I reset my email password? | abstain | returns:6 (0.520), returns:5 (0.471), discounts:6 (0.457) | yes |

At the starting threshold, 0.50: found in the top three 10/10, correct abstentions 1/2 (the password question got an answer at 0.520).

**Chosen threshold: 0.55.** The best range was 0.53 to 0.57 (10/10 found, 2/2 abstained); 0.55 is its middle. At 0.55: **found 10/10, correct abstentions 2/2.** The margin is thin on both sides (the lowest right answer is 0.573, the highest off-topic score 0.520), so re-run the eval whenever the policies or questions change.

### Test embedder (`test-lexicon-v1`, used in CI)

Threshold 0.22 (middle of its best range, 0.20 to 0.24): found 8/10, correct abstentions 2/2. CI (`test/retrieval-eval.test.ts`) fails if either number drops below `evals/retrieval-baseline.json`.

### Product-code questions: meaning, words, hybrid (bge-m3)

| Question | Expected | By meaning at 0.50 | By meaning at 0.55 | By words | Hybrid |
| --- | --- | --- | --- | --- | --- |
| USB-C | USB-C Charging Cable | yes | yes | yes | yes |
| price of the A5 | Spiral Notebook A5 | no (nothing above the threshold) | no | yes | yes |
| do we have a 6-way? | Power Strip 6-way | yes | no | yes | yes |

At 0.55: by meaning 1/3, by words 3/3, hybrid 3/3 (at 0.50 by meaning was 2/3). A code like "A5" carries little meaning to embed, so search by meaning missed it, while Postgres full-text search found it. Hybrid (both lists merged by reciprocal rank fusion) kept every hit, so **find_products now uses hybrid search**. search_sales_policy stays search by meaning: its questions are about rules, not codes, and it found 10/10.

## Index and cost

### Does a search use a vector index? (`npm run db:explain`)

`npm run db:explain` runs `EXPLAIN (ANALYZE, BUFFERS)` on the exact query search_sales_policy sends (`NEAREST_PASSAGES_SQL` in `src/sales/search.ts`). It runs as the connector role, `stockroom_app`, inside a transaction with the company set, which is how a tool call runs. The question is embedded with bge-m3 and everything is rolled back. Results on step-08-dev, 2026-12-10:

| Passages for the company | Plan Postgres chose | Execution time |
| --- | --- | --- |
| 15 (company A's real policies), no index | Seq Scan on policy_passages, then a top-N sort | 0.19 ms |
| 15, with the HNSW index | still Seq Scan (the planner ignores the index) | 0.20 ms |
| 15, sequential scans turned off | Index Scan using policy_passages_embedding_hnsw (shows the index *can* serve the query) | 0.13 ms |
| 10,015 (plus 10,000 for another company), with the index | Index Scan using policy_passages_embedding_hnsw | 1.6 ms |
| 10,015, index dropped | Seq Scan + sort over every row | 91 ms |

In plain words: at today's size Postgres reads all 15 rows, works out each distance and keeps the 3 closest. That is exact and takes a fifth of a millisecond, so an index can't help. At 10,000 passages per company, the exact scan reads about 115 MB of vectors on every question and takes about 90 ms. The HNSW index walks a graph of neighbours instead and takes under 2 ms, about 60 times faster.

**What I had to change for the index to be usable at all.** The search used to `ORDER BY embedding <=> question, document_id, line`. pgvector can only use the index when the ORDER BY is the distance alone, so the tie-break would have quietly kept every search on a full scan. Both searches now take the nearest rows by distance in an inner query, then sort those few rows again (similarity, document, line) in an outer query.

**Migration 0012** adds the following:
- an HNSW index on `policy_passages.embedding`, and one on `products.description_embedding` (only rows that have a vector), both `vector_cosine_ops` to match the `<=>` the searches use;
- `ALTER ROLE stockroom_app SET hnsw.iterative_scan = 'relaxed_order'`.

**Why the role setting.** The index holds every company's vectors. HNSW looks at `ef_search` candidates (40 by default) and only then applies the company filter (and row-level security). With many companies, those 40 could contain fewer than three of yours. pgvector 0.8's iterative index scans keep searching until enough rows pass the filter. The company stays on the same row as the vector (book lesson 19.13), so the filter is always the plain `org_id = …` that row-level security also enforces.

**When it starts to matter.** Below about a thousand passages per company, the exact scan is under a few milliseconds, and the planner rightly keeps using it. Somewhere between a few thousand and ten thousand passages, the scan reaches tens of milliseconds per question and the index pays for itself. HNSW is approximate, so after adding or tuning it, run `npm run eval:retrieval` again and check that found and abstained have not dropped. Building the index over 20,000 passages took 27 s on the free Neon compute.

### Cost per 1,000 passages

**Storage.** Measured with `pg_table_size` and `pg_relation_size` on 20,015 passages:

| Part | Per passage | Per 1,000 passages |
| --- | --- | --- |
| Table: the 1,024-number vector (4 KB, stored out of line in TOAST), the text and the keys | 5.6 KB | 5.6 MB |
| HNSW index (a copy of each vector plus its neighbour links) | 8.0 KB | 8.0 MB |
| Primary key and model index | 0.1 KB | 0.1 MB |
| **Total** | **about 14 KB** | **about 14 MB** |

The HNSW figure comes from random vectors; real ones may come out a little smaller. Neon's free plan allows 0.5 GB per project, which is roughly 35,000 passages with the index, before orders and everything else. Today's 28 real passages take well under 1 MB.

**Workers AI.** Prices are from Cloudflare's pricing page, checked 2026-12-10:
- bge-m3 costs $0.012 per million input tokens (1,075 neurons per million tokens). Neurons cost $0.011 per 1,000, and the first 10,000 neurons per day are free, on the free plan too.
- Our rules average 81 characters, about 25 tokens each. That is an estimate of 4 characters per token, plus the start and end tokens.

| Task | Tokens | Neurons | Cost |
| --- | --- | --- | --- |
| Embed 1,000 passages | ~25,000 | ~27 | ~$0.0003 (about 1/30 of a cent), free within the daily allowance |
| One question (~12 tokens) | ~12 | ~0.013 | — |
| Free allowance per day | ~9.3 million | 10,000 | about 370,000 passages or about 700,000 questions a day |

Re-embedding only changed passages (add_policy_document and `npm run embed` reuse stored vectors by content hash) keeps this near zero. For this app, storage is the real cost, not embedding.

## Reflection
I learned about semantic search, hybrid search, PG vector, how embeddings work, and why embeddings of the same models are required. Implementing this thing was fun, and I learned about embedding for the first time and the whole thing. The hard part was understandingHow will this all work together? After asking Claude, I got the idea, and in the future, I will utilize it by using PG Vector for embeddings. For some other things, I will use it a lot in my future. 
