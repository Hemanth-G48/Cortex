# 0002 — Embedding is a stage of ingestion; LLM-backed stages stay in the reindex job

Status: Accepted (2026-11-11)

## Context

Ingestion (`scanner` → `pipeline`) ended at chunking. Vectors were produced only by the reindex job, which runs when a user or the CLI asks. New, uploaded and edited notes were therefore missing from semantic search until a manual reindex, and edited notes were never picked up at all because no dirty flag was set (audit C2, C3).

The reindex job bundles four stages: embedding (local, free, fast), tagging and concept extraction (may call an LLM under a daily budget), graph edges, and a whole-vault near-duplicate pass.

## Decision

1. Whenever a document's content is re-extracted, `ingest_document` marks `embedding_dirty`, `graph_dirty` and `tags_dirty`.
2. Directly after ingesting, the scan and upload paths run the **embedding stage only** for the documents they just ingested.
3. Tagging, concept extraction, graph edges and the near-duplicate pass stay in the reindex job, selected by the dirty flags.

## Why

- Embedding uses the local model. It needs no network, costs nothing and takes milliseconds per chunk, so there is no reason to defer it.
- The other stages can spend LLM budget or scan the whole vault. Running them on every file save would be expensive and surprising.
- Setting all three flags keeps the deferred stages correct: the next reindex knows which documents changed.

## Consequences

- A scan that ingests many documents now takes longer by the embedding time; on first import of a large vault this is noticeable and shows as a longer-running scan job.
- A failure in the embedding stage does not fail ingestion. The document keeps `embedding_dirty = True`, keyword search still finds it, and the next scan or reindex retries.
- Loading the fastembed model now happens on the first ingest after startup rather than on the first reindex.
- Graph edges and tags for an edited note stay stale until a reindex runs. The dirty flags make that visible; scheduling that reindex automatically is roadmap work.
