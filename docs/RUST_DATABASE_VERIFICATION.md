# Cortex — Rust Database Verification (Phase 1, copies only)

Date: 2026-12-12 · Real DB: `md5 d1a3404d…`, 181,653,504 B, mtime unchanged (all access `mode=ro`/`immutable=1`; writes on scratch copies). Evidence: `docs/phase1/_database_sidecar.md`.

## Verified inventory
- 119 application tables (+ `kb_fts` + 5 shadows + `sqlite_stat1` = 126 objects in sqlite_master); 80,249 application rows; 38 empty, 81 non-empty (13 one-row); 1,093 live columns vs 1,115 declared; 342 index objects (310 explicit + 32 UNIQUE autoindexes); 162 live FKs vs 179 declared (17 absent, 0 live-only).
- **4,357 FK violations**: 4,350 `document_tags→kb_documents` (id-reuse) + 7 `kb_citations`. Enforcement OFF in both Python and Rust (required — enabling breaks deletes).
- Freelist 26,005/44,349 pages (58.6%); VACUUM copy verified 72,880,128 B with identical counts.
- Missing columns (4): `kb_embeddings.space`, `kb_eval_runs.config_json`, `kb_eval_runs.metrics_json`, `kb_jobs.dedup_key`. Missing table: `kb_embedding_spaces`. Missing uniques pre-check: `ai_insights` clean; `courses` duplicate groups exist only with NULLs (UNIQUE creation still succeeds).

## Frozen baseline (M0) behaviour — executed on copies
- Empty DB → reproduces live schema exactly (119 tables, 0 column/FK diffs, 310 explicit indexes).
- Live copy → true no-op (schema identical, rows + journal preserved).
- **Gap confirmed**: `INSERT INTO kb_chunks` fails (`no such table: main.kb_fts`) because baseline ships the 3 FTS triggers without the virtual table; creating `kb_fts` (tokenize `porter unicode61`, verbatim live DDL) fixes inserts. This is M1 item (e). M0 stays frozen and distinct from M1.

## Migration behaviour rules (unchanged, enforced)
- M1 (additive parity: 4 cols + table + indexes/uniques after dup-check + FTS5), M2 (FK parity after orphan decision), M3 (offline VACUUM) are **proposed only — none run, none auto-run**. Orphans neither deleted nor remapped.
- Rust pool: WAL, busy 30s, `foreign_keys(false)`, read-only opt-in, migrations gated by `RUN_MIGRATIONS=1`.
- Open item (§13.13): SQLx chrono decoding of both DATETIME shapes + FTS5 compile-options must be validated from the Rust pool before Phase 4 repository code relies on them.

## Acceptance for next phase (DB)
Re-run this sidecar's checks after any Rust schema-touching change; md5 of real DB must remain `d1a3404d…` until an approved M1 window. Any mismatch = STOP.
