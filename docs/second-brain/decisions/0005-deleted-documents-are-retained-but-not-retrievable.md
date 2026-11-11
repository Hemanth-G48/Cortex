# 0005 — Deleted documents are retained but excluded from retrieval

Status: Accepted (2026-11-11)

## Context

When a file disappears from the vault the scanner sets the document's status to `deleted` and keeps the row, its chunks, vectors, versions and graph edges. If the file reappears with the same content the document is revived without re-processing. No retrieval path looked at the status, so content from deleted files kept appearing in search and in AI answers (audit H5).

## Decision

Keep the retention behaviour. Exclude documents with status `deleted` at the single point where search hits are resolved to documents (`search._resolve_chunks`), so every consumer of `KbSearcher` inherits the rule.

Permanent removal remains an explicit user action (`DELETE /api/kb/documents/{id}`), which also removes the document's edges.

## Why

- Files vanish for reasons other than deletion: a sync client mid-update, an unmounted drive, a rename the move detector has not yet matched. Destroying index data on the first missed scan would turn a transient condition into a full re-ingest and lose version history.
- Filtering at the resolve step is one condition in one place, and it covers keyword, semantic and hybrid modes and every feature built on them.

## Consequences

- Deleted documents still occupy space in the database and the in-memory vector matrix. They are scored and then dropped, so a query can return fewer than the requested number of results; the searcher over-fetches to compensate.
- A user who wants the space back must delete documents explicitly. A purge of long-deleted documents is roadmap work.
- Features that read `kb_chunks` or `kb_edges` directly, without going through `KbSearcher`, do not inherit the filter and must apply it themselves.
