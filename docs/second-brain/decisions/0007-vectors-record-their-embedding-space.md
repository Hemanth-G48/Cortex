# 0007 — Vectors record their embedding space; another model's vectors are never compared

Status: Accepted (2026-11-11)

## Context

`kb_embeddings.model` held a marker, not a model: `fastembed`, `local` (the hash fallback) or a provider model name. Changing `EMBEDDINGS_LOCAL_MODEL` to another model of the same dimension was undetectable, and the new vectors would have been scored against the old ones. Four modules read stored vectors independently: the search index, the near-duplicate scan, related notes and auto-link.

## Decision

**Identity.** An embedding space is provider, model and dimension, written `provider:model:dim`, for example `fastembed:BAAI/bge-small-en-v1.5:384`. `services/kb/embedding_space.py` owns the definition.

**Recording.** A new nullable column, `kb_embeddings.space`, is set on every vector the embedder writes, from the marker the embedding call returned and the vector's real length.

**Reading.** The configured space is derived from the settings (documents are always embedded locally). Every reader adds one shared condition that leaves out vectors known to belong to another space. The search index includes the configured space in its cache signature, so changing the model rebuilds it even though no row changed.

**Writing.** The embedder reuses an existing vector only if it matches the chunk's text and belongs to the configured space. Otherwise it replaces it in place.

**Detection and repair.** The integrity audit reports the configured space and a `foreign_space_vectors` check. Nothing is re-embedded automatically. The explicit repair marks the affected documents and re-embeds them with the configured model; it resumes if interrupted.

**Vectors written before the column existed** have no space, only the marker and a dimension:

| Unlabelled vector | Treated as |
|---|---|
| Marker and dimension match the configured local embedder | The configured space |
| Marker names a local embedder that contradicts the configuration | Another space |
| Any other marker | Unknown origin: accepted, counted separately in the audit, still checked for length by each reader |

`python -m app.cli.kb embedding-space --adopt` labels the first kind as the configured space. It is the owner's statement that the model has not changed since those vectors were made; it is never run automatically.

## Why

- Scores between vectors of different models are meaningless. Leaving such vectors out gives fewer results; comparing them gives wrong ones.
- The live database's 5,772 vectors are all `fastembed`, 384 dimensions, so they are accepted as they are and nothing needs re-embedding after the upgrade.
- One nullable column and one shared condition is the smallest change that makes mixing impossible in all four readers.

## Consequences

- **A model change degrades semantic search until repair is run.** Notes whose vectors belong to the old model drop out of semantic results; keyword search is unaffected. The audit and the integrity card say so.
- **Re-embedding is in place.** The old vectors are overwritten, because `kb_embeddings.chunk_id` is unique. Recovery is by re-deriving: vectors are computed from the notes, so setting the old model back and running repair restores the old space. Take a database backup first if the old model may become unavailable.
- **Not done: building the new index beside the old one.** That would keep semantic search fully working during a model change and make switching back instant. It needs the uniqueness to become `(chunk_id, space)`, a table rebuild, and a record of the active space. It is the recommended next step and should be tried on a copy of the database first.
- A past change between two local models of the same dimension, made before this column existed, cannot be detected from the stored rows.
- Unlabelled vectors of unknown origin are accepted. None exist in the live database.
