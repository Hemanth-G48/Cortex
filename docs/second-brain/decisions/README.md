# Second Brain — Architecture Decisions

Each record states one decision, why it was made, and what it costs. Records are not edited after acceptance; a changed decision gets a new record that supersedes the old one.

| # | Decision | Status |
|---|---|---|
| [0001](./0001-sqlite-vectors-with-in-process-index.md) | Keep vectors in SQLite and serve queries from an in-process cached matrix | Accepted |
| [0002](./0002-embedding-is-an-ingestion-stage.md) | Embedding is a stage of ingestion; LLM-backed stages stay in the reindex job | Accepted |
| [0003](./0003-explicit-index-integrity-audit-and-repair.md) | Index integrity is audited continuously and repaired only on explicit request | Accepted |
| [0004](./0004-logical-boundaries-before-package-moves.md) | Establish module boundaries logically before moving any files | Accepted |
| [0005](./0005-deleted-documents-are-retained-but-not-retrievable.md) | Deleted documents are retained but excluded from retrieval | Accepted |
| [0006](./0006-automatic-refresh-derives-only-what-notes-state.md) | Automatic refresh after an edit derives only what the notes state; discovery stays explicit | Accepted |
| [0007](./0007-vectors-record-their-embedding-space.md) | Vectors record their embedding space; another model's vectors are never compared | Accepted |
