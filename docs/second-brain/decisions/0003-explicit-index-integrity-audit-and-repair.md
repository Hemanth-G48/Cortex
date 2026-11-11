# 0003 — Index integrity is audited continuously and repaired only on explicit request

Status: Accepted (2026-11-11)

## Context

The live index had drifted from the documents it describes without anything noticing: 1,999 vectors attached to the wrong text, 345,884 mostly false duplicate edges, 13,591 edges pointing at deleted documents (audit C1, H1, H2). The causes are fixed in code, but existing rows stay wrong, and nothing would catch the next defect of this kind.

The project rule is that embeddings and metadata are never silently discarded.

## Decision

A single module, `services/kb/integrity.py`, owns two operations:

- **`audit`** is read-only. It recomputes every invariant the index depends on and returns counts and sample ids. It is exposed through the API and the CLI and is safe to run at any time.
- **`repair`** changes data and runs only when explicitly invoked. It defaults to a dry run that reports what it would do.

Repair prefers re-deriving to deleting:

| Problem | Repair action |
|---|---|
| Vector does not match its chunk's text | Mark the document `embedding_dirty` and re-embed in place |
| Chunk has no vector and its document is not flagged | Mark the document `embedding_dirty` |
| Vector whose chunk no longer exists | Delete the vector (it describes nothing) |
| Edge whose document or concept no longer exists | Delete the edge |
| Several self-loop duplicate-counter edges on one document | Keep one |
| Automatic `DUPLICATE_OF` pair touching a document whose vectors were invalid | Delete the pair; the next near-duplicate scan recomputes it |

Documents are never deleted by repair. Manual edges (`provenance = "manual"`) are kept, with one exception: an edge whose endpoint no longer exists is removed whoever created it, because it cannot be used.

Vectors produced by a different embedding model than the rest of the index are reported but not repaired. Fixing them means re-embedding with the current model (a backfill), which is the owner's decision.

## Why

- Detection has to be cheap and always available, or drift goes unseen again.
- Mutation has to be deliberate. A repair that ran automatically at startup would be the kind of silent change the project rule forbids.
- Everything repair removes is derived data that can be recomputed from the documents. Nothing the user wrote is touched.

## Consequences

- After upgrading, the user must run the repair once to fix existing data. Until then search quality for the affected notes is unchanged.
- The audit hashes every chunk, so it costs time proportional to the vault (about a second at current size). It is on demand, not on every page load.
- Deleting false duplicate pairs also deletes any true pair among the same documents until the next near-duplicate scan runs. Repair therefore offers to run that scan.
