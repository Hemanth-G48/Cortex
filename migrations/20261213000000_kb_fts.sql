-- M1: KB FTS5 search index (Workstream C parity with services/kb/fts.py).
-- The frozen baseline (20261212000000) already creates the sync triggers
-- kb_fts_ai/ad/au but deliberately excludes the virtual table; without it
-- any INSERT into kb_chunks fails with "no such table: main.kb_fts".
-- Python creates this at startup (fts.ensure_schema); the Rust server must
-- do the same after migrations. Idempotent: CREATE ... IF NOT EXISTS.
CREATE VIRTUAL TABLE IF NOT EXISTS kb_fts USING fts5(
    content,
    user_id UNINDEXED,
    document_id UNINDEXED,
    chunk_id UNINDEXED,
    seq UNINDEXED,
    tokenize='porter unicode61'
);
