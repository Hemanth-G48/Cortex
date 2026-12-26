# Final DB verification — live safety + Second Brain state (READ-ONLY + copies)

Date: 2026-12-13 · Workspace: `/mnt/DataSSD/projects/cortex/productivity_app`
Real DB: `backend/student_os.db` · Baseline: `migrations/20261212000000_baseline.sql`
Scratch (all writes): `~/.hermes/cache/scratch/db-final-verify/` (`live_copy.db`, `fresh.db`, `nofts.db`, `fts_test.db`, `backup_copy.db`, `via_backup.db`, `read_ro.py/out`)
Tools: `sqlite3 3.51.1 (ENABLE_FTS5)`, Python 3.14.8 `mode=ro` · **No M1/M2/M3 run, no VACUUM on real DB.**

## Safety headline

| Check | Result |
|---|---|
| Real DB md5 before **and** after every step | **`d1a3404dd8d43244366bf2e0b9fba07a` (unchanged)** |
| Size / mtime | 181,653,504 B · `2026-11-11 15:23:47 +0530` (unchanged) |
| Baseline md5 / sha256 | `48c0ff37322e9e303a92d8a19790e4b2` / `6a96fbc3794a41519b79e50467c570893314cbb8baa5e13e549e1ca7ac756cab` (73,489 B, 2,268 lines, 119 `CREATE TABLE`, 3 triggers, **no** `CREATE VIRTUAL TABLE`) |
| `PRAGMA integrity_check` (live, ro) | **`ok`** (also `quick_check=ok`) |
| `user_version` / journal / FK enforcement | `0` / `wal` / `0` (off) — matches Python + Rust (`foreign_keys(false)`) |
| Pages | 44,349 total · 26,005 freelist (58.6%) · page_size 4096, UTF-8 |
| `sqlite_master` | 471 objects: 126 tables, 342 indexes, 3 triggers, 0 views |

## (a) Integrity + FK violations

- `integrity_check = ok`.
- **`foreign_key_check` total = 4,357** (unchanged from Phase 1). Per-table, exhaustive (only 2 offenders):

| Table | Violations | FK | Detail |
|---|---:|---|---|
| `document_tags` | **4,350** | `document_id → kb_documents.id` (fkid 1) | 549 distinct orphan `document_id`s; top groups 501×14, 117×13, 492×13, 533×13. Live `kb_documents` ids are 3139–4710, so orphans are pre-rebuild ids (stale-tag/id-reuse pattern). Out of 18,920 `document_tags` rows. |
| `kb_citations` | **7** | `document_id → kb_documents.id` (fkid 0) | All 7 rows (`id` 1–7) point to missing `document_id=116`. |

Implication unchanged: **FK enforcement must stay OFF**; enabling it breaks deletes. Orphans neither deleted nor remapped here (M2 decision pending).

## (b) Second Brain / KB row counts + embeddings

Business total (119 tables, excl. `kb_fts` family + `sqlite_stat1`): **80,249 rows**; 38 empty, 81 non-empty (list matches Phase 1 sidecar).

| Table | Rows | Split |
|---|---:|---|
| `kb_documents` | 1,572 | status: `unchanged` 1,567 · `draft` 3 · `failed` 2. Dirty: `embedding_dirty=0` 1,572; `graph_dirty=0` 1,572; `tags_dirty=0` 1,572; **`summary_dirty=1` 1,569** / `0` 3 |
| `kb_chunks` | 5,772 | = embeddings = FTS (full coverage, see below) |
| `kb_embeddings` | 5,772 | see norms block |
| `kb_edges` | 23,358 | relation: MENTIONS 8,230 · BACKLINK 6,914 · WIKILINK 6,914 · DUPLICATE_OF 685 · SHARES_CONCEPT 565 · RELATED 50. status: active 23,335 · pending 23. provenance: rule 14,402 · ai 8,221 · auto 735. target_type: document 15,128 · concept 8,230 |
| `kb_concepts` | 10,661 | — |
| `kb_jobs` | 118 | status: `done` 112 · `failed` 6. job_type: auto 59 · reindex 32 · scan 27 |
| `kb_tags` | 8,644 | — |
| `document_tags` | 18,920 | 4,350 FK-orphaned (above) |
| `kb_sources` / `kb_folders` | 1 / 11 | — |
| `kb_citations` / `kb_summaries` / `kb_versions` | 7 / 7 / 3 | citations all orphaned (above) |
| `kb_eval_runs` | 2 | both `sample/keyword`, 3 queries, recall=precision=mrr=0.0 (2026-08-06) |
| `kb_search_events` / `kb_generation_logs` | 44 / 39 | — |
| `kb_flashcard_candidates`, `kb_quality_suggestions`, `kb_context_overrides`, `categorize_suggestions`, `kb_quiz_links` | 0 each | present, unused |

**Embeddings (`kb_embeddings`, TEXT JSON vectors):**

- `model`: **`fastembed` × 5,772 (100%)**. `dim` column: **384 × 5,772**; parsed vector length **384 × 5,772** (0 mismatches, 0 nulls, 0 parse failures).
- `vector` storage length: min 5,762 · max 5,965 · avg 5,878.5 chars. Sample ids 7415+ → chunk_ids 20689+.
- **Element type: JSON array of *strings*** (e.g. `["0.01959845", "0.0010689606", …]`) — all 5,772 rows. ⚠️ Rust must parse `String→f64`; a naive `Vec<f64>` serde decode will fail.
- Norms (after `float()` conversion, full scan): min 0.99999991 · max 1.00000012 · mean 1.00000001 · median 1.00000001 · p5 0.99999994 · p95 1.00000007 · pstdev 4e-8. **5,772/5,772 within 1e-6 of 1.0** (unit-normalized).
- Coverage: chunks without embedding **0**; orphan embeddings **0**; `kb_fts` rows **5,772** (= chunks).

**Schema columns (live):**
`kb_embeddings(id,user_id,chunk_id,model,dim,content_hash,vector,created_at)` ·
`kb_jobs(id,user_id,job_type,status,total_items,processed_items,error,created_at,finished_at,ref_type,ref_id,ref_ids_json,summary_json)` ·
`kb_eval_runs(id,user_id,golden_set,mode,queries,recall_at_k,precision_at_k,mrr,faithfulness,created_at)` ·
`kb_chunks(id,user_id,document_id,seq,content,char_start,char_end,heading_path,token_estimate)` ·
`kb_edges(…,provenance,target_type,target_concept_id,status)` ·
`users`: 3 rows (1 Alex · 2 Demo Teacher · 3 `<owner-handle>`; owner = id 1).

## (c) Schema drift vs baseline / declared models

| Item | Live DB | Baseline SQL | Verdict |
|---|---|---|---|
| `kb_embeddings.space VARCHAR(200)` | **MISSING** | absent | Drift confirmed (M1) |
| `kb_eval_runs.config_json`, `kb_eval_runs.metrics_json` (TEXT) | **MISSING** (both) | absent | Drift confirmed (M1) |
| `kb_jobs.dedup_key VARCHAR(64)` | **MISSING** (13 cols, ends `summary_json`) | absent | Drift confirmed (M1) |
| `kb_embedding_spaces` table | **MISSING** (`SELECT … name='kb_embedding_spaces'` = 0) | absent | Drift confirmed (M1) |
| `kb_fts` FTS5 | **PRESENT**: virtual table `fts5(content, user_id UNINDEXED, document_id UNINDEXED, chunk_id UNINDEXED, seq UNINDEXED, tokenize='porter unicode61')` + 5 shadows (`_data/_idx/_content/_docsize/_config`) + 3 triggers (`kb_fts_ai/ad/au` on `kb_chunks`); 5,772 rows | **Excluded by design** (triggers shipped, virtual table not) | Live OK; baseline gap = M1(e) |
| `_sqlx_migrations` | absent (0) | n/a (SQLx runner creates it) | Expected pre-SQLx-run |

Fresh-DB (baseline-only) vs live: 119 vs 126 tables — difference is exactly `kb_fts` + 5 shadows + `sqlite_stat1`. Index name sets identical (342 objects incl. 32 UNIQUE autoindexes); no fresh-only or live-only indexes.

## (d) Copy-only migration tests

1. **Baseline on live copy = true no-op.** `cp` → md5 identical (`d1a340…07a`); `sqlite3 live_copy.db < migrations/20261212000000_baseline.sql` exit 0 in 0.014s; **md5 still byte-identical after** (sqlite3 CLI path). Schema objects 471 identical (sha256 `cc573e96…b76` both), per-table counts identical (80,249), FK 4,357, FTS 5,772, `integrity_check=ok`. *Note:* via the SQLx runner the only write is `_sqlx_migrations` bookkeeping (`crates/database/src/lib.rs`); no user rows/schema change.
2. **Insert WITHOUT `kb_fts` (fresh baseline DB) = FAILS as expected:** `INSERT INTO kb_chunks…` → `Error: no such table: main.kb_fts` (exit 1), chunk count stays 0. Baseline ships triggers without the virtual table.
3. **Insert WITH `kb_fts` = succeeds:** after FTS creation (below), insert → row present, trigger-synced FTS row found via `MATCH 'linear'`, UPDATE syncs (`MATCH 'clustering'`), DELETE clears FTS (count 0). Also verified on a live-DB copy (probe chunk 999999001 insert→MATCH→delete clean).
4. **SQLx-style FTS creation SQL executes in sqlite3:** no FTS SQL exists in `crates/` yet, so tested the verbatim live DDL in migration form —
   `CREATE VIRTUAL TABLE IF NOT EXISTS kb_fts USING fts5(content, user_id UNINDEXED, document_id UNINDEXED, chunk_id UNINDEXED, seq UNINDEXED, tokenize='porter unicode61');`
   Exit 0, creates `kb_fts` + 5 shadows with identical DDL, and re-running is idempotent (exit 0). This is the M1(d/e) SQL to ship; actual `MIGRATOR.run()` from Rust was **not** executed here (CLI-equivalent only; §13.13 Rust-pool FTS5/chrono validation remains open before Phase 4 relies on it).

## (e) Backup drill (copy only)

- `cp backend/student_os.db backup_copy.db` → md5 identical (`d1a340…07a`, 174M).
- `PRAGMA quick_check` = `ok`, `integrity_check` = `ok` on the copy.
- Per-table counts match live exactly (**80,249**, mismatches `[]`); FTS 5,772; FK violations 4,357.
- `.backup` API drill also verified (`via_backup.db`, quick_check ok, kb_documents 1,572 / kb_chunks 5,772). No VACUUM run anywhere; real DB untouched throughout.

## Verdict for final migration gate

- **Live DB is intact and safe to gate on:** md5 `d1a340…07a` preserved, integrity ok, baseline proven no-op on a copy, backup drill proven.
- Data state for Second Brain migration: 1,572 docs (1,567 unchanged), 5,772 chunks/embeddings/FTS rows, 23,358 edges, 10,661 concepts, 118 jobs (112 done / 6 failed) — ready to migrate as-is.
- **M1 prerequisites before any Rust write path:** add the 4 missing columns + `kb_embedding_spaces` + ship FTS5 creation SQL (tested above); without FTS creation, `kb_chunks` inserts fail on baseline-only DBs.
- **Must-fix awareness:** vector elements are JSON *strings* (parse to f64); FK enforcement stays OFF (4,357 orphans); `summary_dirty=1` on 1,569 docs suggests a pending nightly summary pass — surfaced, not acted on.
