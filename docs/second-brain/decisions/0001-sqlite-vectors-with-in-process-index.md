# 0001 — Keep vectors in SQLite and serve queries from an in-process cached matrix

Status: Accepted (2026-11-11)

## Context

Vectors are stored as JSON text in `kb_embeddings`. Before this decision `semantic_search` selected and decoded every row on every query (about 210 ms and 34 MB of JSON for 5,765 vectors), and a separate `vector_store` abstraction with numpy, file, FAISS and pgvector backends was rebuilt after each reindex but read by nothing (audit H8, M2).

The vault is thousands of chunks, single-user, on one machine.

## Decision

`kb_embeddings` in SQLite stays the only persistent store of vectors. Queries are served from a normalized numpy matrix held in process memory, built from the table on first use and rebuilt when a cheap signature of the table (row count, highest id, latest `created_at`) changes.

No vector database, no ANN library, no on-disk index file.

## Why

- Exact cosine over a few thousand 384-dimension vectors is a single matrix multiply, well under a millisecond. Approximate search would add a dependency to save time that is not being spent.
- One store means the index cannot disagree with the database. The stale-vector defect (audit C1) was exactly a disagreement between two representations of the same fact.
- Backups stay a single file.

## Consequences

- Memory: about 1.5 KB per chunk (384 float32). 100,000 chunks is roughly 150 MB, which is the point to revisit this.
- The first query after a write pays the rebuild (hundreds of milliseconds at current size).
- The signature check is one indexed aggregate query per search.
- The cache is per process. Running several worker processes multiplies memory and each warms independently.
- `vector_store.py` and its backends remain in the tree for the non-KB callers they were written for; `sync_index` is kept for API compatibility. Removing them is roadmap work.

## Revisit when

The vault passes roughly 100,000 chunks, or query latency on the semantic leg exceeds 50 ms.
