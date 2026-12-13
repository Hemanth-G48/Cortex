# Database sidecar — independent verification of audit §13

**Scope:** `docs/RUST_MIGRATION_AUDIT.md` §13 claims only (schema drift, row counts, FK violations, baseline behaviour), plus the `kb_jobs.dedup_key` contradiction between §11 (and §5) and §13.
**Live file:** `backend/student_os.db` (181,653,504 bytes, sha256 `7d798d36…f513a1`, mtime 2026-11-11 15:23:47 +0530 — unchanged before/after; see safety note).
**Method:** live DB opened `mode=ro` only. All writes on copies under `/home/hemanth/.hermes/cache/scratch/cortex-db-sidecar/exp/` (`fresh.db`, `live_copy.db`, `vacuumed.db`, `dedup_probe.db`). Declared schema from SQLAlchemy `Base.metadata` (app venv, `PYTHONPATH=backend`). `docs/RUST_MIGRATION_AUDIT.md` and the real DB were never modified.
**Scripts:** `verify.py`, `verify2.py`, `verify_declared.py`, `verify_baseline.py`, `verify_extra.py`, `verify_table13.py`, `verify_dedup_probe.py` in the scratch dir above; outputs `part*.out`.

## Verdict summary

| # | §13 claim | Verdict |
|---|---|---|
| 1 | 120 declared tables / 1,115 declared cols | **VERIFIED** |
| 2 | 119 business tables live; `kb_embedding_spaces` (18 cols) missing; `kb_fts` + 5 shadows undeclared | **VERIFIED** |
| 3 | 80,249 rows (119 biz), 38 empty, 81 non-empty, 13 one-row | **VERIFIED** |
| 4 | 1,093 live vs 1,115 model cols (1,097 on shared); exactly 4 missing cols | **VERIFIED** |
| 5 | 342 index objects (310 explicit `origin='c'` + 32 `origin='u'`); 330 declared; 16 declared absent on existing tables | **VERIFIED** (see counting notes) |
| 6 | 162/179 FKs (17 absent, 0 live-only); 161 NO ACTION + 1 CASCADE | **VERIFIED** |
| 7 | 4,357 FK violations (4,350 `document_tags` + 7 `kb_citations`) | **VERIFIED** |
| 8 | 58.6% freelist | **VERIFIED** |
| 9 | Baseline sha `6a96fbc3…` reproduces live exactly on empty + no-op on copy | **VERIFIED** |
| 10 | `kb_chunks` insert fails without `kb_fts` | **VERIFIED** |
| 11 | `kb_jobs.dedup_key` missing (vs §11/§5 describing it as live behaviour) | **§13 VERIFIED; §11/§5 INCORRECT as live-DB statements** (see dedicated section) |
| 12 | Rows incl. `kb_fts`+shadows = 100,229 | **INCORRECT (off by 6)** — see below |
| 13 | Secondary §13.8/§13.11 spot-checks (vector TEXT/384, datetime shapes, type census, stat1, no CHECK/AUTOINCREMENT, `user_version` 0, no `_sqlx_migrations`) | **VERIFIED** |

No claim was UNABLE: every §13 headline was re-derived from the file/metadata/baseline directly.

## Evidence per claim

### 1–2. Tables (120 declared / 119 live business)
- `Base.metadata`: **120 tables, 1,115 cols, 179 FK edges, 330 index objects, 35 UniqueConstraints, 0 CHECKs** (`verify_declared.py`). Type census matches §13.11 exactly (INTEGER 467, TEXT 128, DATETIME 124, VARCHAR(20) 64, … BIGINT 2, VARCHAR(260) 1).
- Live `sqlite_master`: **126 tables, 342 indexes, 3 triggers (`kb_fts_ai/ad/au`), 0 views** (471 objects).
- Business tables (126 − 6 `kb_fts` family − `sqlite_stat1`) = **119**; declared-minus-live = `[kb_embedding_spaces]` only; live-business-minus-declared = `[]`; live-all-minus-declared = `kb_fts` + 5 shadows + `sqlite_stat1`. `kb_embedding_spaces` declared 18 cols / 5 indexes (3 plain + uniques `uq_kb_embedding_spaces_one_active(user_id)`, `uq_kb_embedding_spaces_user_key(user_id,space_key)`) / 1 FK → `users.id` — matches §13.5.
- §13.3 table re-parsed: 119 rows present; per-table live cols/FKs/explicit-index counts and row counts all match (0 mismatches).

### 3. Row counts (80,249 / 38 empty)
- `COUNT(*)` per table over `mode=ro`: **business total 80,249**, empty **38** (agent_runs, attendance, book_gap_topics, capture_xp_grants, categorize_suggestions, episodic_memory, folder_gap_analysis, interview_sessions, kb_context_overrides, kb_flashcard_candidates, kb_quality_suggestions, kb_quiz_links, labs, learning_events, micro_sessions, missing_note_suggestions, mistake_analyses, mock_test_attempts, mock_tests, notifications, outdated_notes, portswigger_sessions, practice_adaptive_state, practice_questions, prompt_versions, quiz_attempts, quizzes, revision_schedule, roadmaps, subject_profiles, summaries, topic_dependencies, topics, tutor_messages, tutor_sessions, user_memory, user_preferences, user_skills), one-row **13**, non-empty **81**. Top tables match §13.3/§13.4 (kb_edges 23,358; document_tags 18,920; kb_concepts 10,661; kb_tags 8,644; kb_chunks/kb_embeddings 5,772; kb_documents 1,572; kb_jobs 118 done 112/failed 6).
- §13.4 arithmetic: top-4 sum 61,583 (76.7%); remainder after the 11 listed tables = 1,113 over 108 tables. Both VERIFIED.

### 4. Columns (1,093 live vs 1,115; 4 missing)
- Live biz cols **1,093**; declared on shared tables **1,097**. Missing exactly: `kb_embeddings.space VARCHAR(200)`, `kb_eval_runs.config_json TEXT`, `kb_eval_runs.metrics_json TEXT`, `kb_jobs.dedup_key VARCHAR(64)`. Live-only cols: **0**.
- Nullability: only `quizzes.questions` + `quizzes.difficulty` relaxations (non-PK). (`kb_edges.id`/`quizzes.id` show `notnull=0` in `PRAGMA table_info` but are INTEGER PRIMARY KEY rowid aliases — §13 correctly excludes them.)

### 5. Indexes (342 / 310+32; 330 declared; 16 absent)
- `sqlite_master` index rows **342**; `PRAGMA index_list` over biz tables: **310 `origin='c'` + 32 `origin='u'`**. Caveat for reproducers: a naive `PRAGMA index_list` loop over *all* 126 tables yields 344 names (310c+32u+2pk) because FTS5 shadow tables `kb_fts_config`/`kb_fts_idx` expose PK-origin autoindexes absent from `sqlite_master`. §13's 342 is the `sqlite_master` count and is correct under its stated convention.
- Declared index objects (metadata `.indexes`): **330**. Name-based missing on existing tables: the 16 listed in §13.7 (incl. `ix_kb_jobs_dedup_key`, `ix_kb_embeddings_space`, `uq_kb_embeddings_chunk_space`). Counting the absent `kb_embedding_spaces` table's 5 gives 21 name-missing total (16 on existing + 5 on missing table) — consistent with §13.7's "all on existing tables" framing.
- Unique column-sets: declared-not-live = `ai_insights(user_id)`, `courses(user_id,kb_source_id,kb_folder_path)`, `courses(user_id,kb_tag_id)` (+ absent table). 35 declared uniques, 32 enforced live. `summaries` double-unique (`ix_summaries_key` c + `sqlite_autoindex_summaries_1` u on `key`) VERIFIED. 41 tables with decl-vs-live index-name-set diff VERIFIED. No partial indexes (`PRAGMA` flag 0).
- Extra (ro duplicate pre-check §13.13 left unverified): `ai_insights` — no dup (1 row). `courses` uniques **do** have duplicate groups, but only with NULL components (`(1,NULL,NULL)×44`; `(1,NULL)×40`, `(3,NULL)×20`) — SQLite treats NULLs as distinct, so `CREATE UNIQUE INDEX` would still succeed. §13's "may block" caution stands as written; the NULL caveat is new.

### 6–7. FKs (162/179) and violations (4,357)
- Declared edges **179**, live edges **162**, missing-live **17**, live-only **0**. Missing by table: goals 4, users 2, micro_sessions 2, courses 3, learning_tasks 2, habits 1, tasks 1, study_plans 1, kb_embedding_spaces 1 — exactly §13.9. Actions: 161× `NO ACTION/NO ACTION` + 1× `flashcards.deck_id CASCADE`.
- `PRAGMA foreign_key_check`: **4,357** rows — `document_tags→kb_documents` **4,350**, `kb_citations→kb_documents` **7** (all `document_id=116`). Orphan shape VERIFIED: `document_tags` orphan `document_id` ∈ [2, 1569] (549 distinct) vs `kb_documents.id` ∈ [3139, 4710] — id-reuse reading holds. Fresh ro connection: `foreign_keys=0`.

### 8. Freelist 58.6%
- `page_count=44,349`, `page_size=4096` (file 181,653,504 B), `freelist_count=26,005` → **58.64%**. `user_version=0`, `journal_mode=wal`, `quick_check=ok`, `integrity_check=ok`. `sqlite_stat1`: 6 rows, `kb_documents` only. No `AUTOINCREMENT`, no CHECK in any DDL, no `_sqlx_migrations`, no `sqlite_sequence`. (FTS shadows `kb_fts_config`/`kb_fts_idx` are `WITHOUT ROWID` — §13.7's "no WITHOUT ROWID tables" is true for business tables; the two FTS-internal shadows are the exception. Minor wording note, not a headline error.)

### 9–10. Baseline behaviour (sha `6a96fbc3…`)
- File: 73,489 B, 2,268 lines, sha256 `6a96fbc3794a…756cab`. Statements: 119 `CREATE TABLE IF NOT EXISTS`, 310 index stmts (302 `CREATE INDEX` + 8 `CREATE UNIQUE INDEX`), 3 triggers, 0 `CREATE VIRTUAL`. None of `dedup_key`/`space`/`config_json`/`metrics_json`/`kb_embedding_spaces` present.
- Exp1 (empty DB): **119 tables, 0 missing/extra vs live biz, 0 col-def diffs, 0 FK diffs, 310 explicit indexes both sides, same 3 triggers** — reproduces live exactly.
- Exp2 (copy of live): apply OK, **schema identical after apply (tables/cols/FKs/index-shapes/triggers/master-indexes all equal)**, row counts preserved (`kb_documents` 1,572, `document_tags` 18,920, …), `journal_mode` stays `wal`, `foreign_key_check` still 4,357 — true no-op.
- Exp3 (bootstrap gap): fresh-baseline DB has triggers but no `kb_fts`; `INSERT INTO kb_chunks …` → `OperationalError: no such table: main.kb_fts`; after creating the virtual table from live DDL the same insert succeeds. VERIFIED.
- Exp4 (bonus, §13.10): `VACUUM INTO` copy → 72,880,128 B (69.50 MiB), freelist 0, `page_count` 17,793, `quick_check` ok, rows intact. VERIFIED.

### 12. One incorrect §13 number: "100,229 rows including kb_fts and shadows"
- Recomputed: all-tables total **100,235** = 80,249 biz + 19,980 FTS family (`kb_fts` 5,772 + content 5,772 + docsize 5,772 + data 1,396 + idx 1,267 + config 1) + **6 `sqlite_stat1`** rows. §13's 100,229 = 100,235 − 6, i.e. §13 excluded `sqlite_stat1` rows from that sum without saying so (its §13.2 convention excludes stat1 from the 119 but doesn't mention it for this total). Off-by-6; classify the literal figure INCORRECT, substance (FTS-inclusive total ≈100.2k) unaffected. Correct FTS-inclusive figure under §13's own convention: **100,229 biz+FTS (excluding stat1), 100,235 all-tables**.

### 13. Secondary spot-checks (all VERIFIED)
- §13.8: `kb_embeddings` 5,772 rows TEXT vectors, all `[…]`, 384 elems/row, `model='fastembed'`/`dim=384` all rows, payload 33,930,519 B, avg len 5,878.47 (min 5,762/max 5,965), `content_hash` 64×5,772, `created_at` span matches. `kb_fts` rows 5,772 = `kb_chunks` 5,772.
- §13.11: `mood_logs.logged_at` 125×26-char + 2×19-char; `kb_concepts.updated_at` 3,697×26; `kb_documents.updated_at` 1,569×26 / `indexed_at` 1,567×26; `kb_jobs.finished_at` 112×26; DATE cols 10-char (habit_logs 757, due_date 55, daily_logs 56). Declared CHECKs 0.

## SPECIAL: `kb_jobs.dedup_key` contradiction — resolution

**§13 is right; §11.7 (and the §5 diagram) describe code behaviour as if the column existed, but against this live file it does not. The runtime consequence is real: the auto-refresh path cannot run on this DB copy.**

Evidence chain (all four sources checked):

1. **Model declares it** — `backend/app/models/kb/job.py:31`: `dedup_key = Column(String(64), nullable=True, index=True)` (committed at HEAD since `655f1fa`; working tree clean for this file). Declared table has 14 cols.
2. **Migration registers it** — `backend/app/database.py:187` in `COLUMN_MIGRATIONS["kb_jobs"]` (`("dedup_key", "VARCHAR(64)")`, alongside `ref_type/ref_id/ref_ids_json/summary_json` — the latter four *are* live, proving `migrate_schema()` ran at some point but stopped before `dedup_key` was added, or ran before the dedup feature landed). `migrate_schema()` (database.py:285-296) adds any missing registered column on startup.
3. **Live file lacks it** — `PRAGMA table_info(kb_jobs)` = 13 cols ending `…, ref_type, ref_id, ref_ids_json, summary_json` — **no `dedup_key`**; live DDL confirms; no `ix_kb_jobs_dedup_key` index. Baseline SQL also lacks it (generated from live). §13.3 (`kb_jobs 14→13`), §13.6, §13.7, §13.10-M1 all consistent.
4. **Service code requires it** — `backend/app/services/kb/lifecycle.py:98` filters `KbJob.dedup_key == AUTO_REFRESH_KEY` and `:129` constructs `KbJob(..., dedup_key=AUTO_REFRESH_KEY)` (`AUTO_REFRESH_KEY="auto-refresh"`, `jobs.py:33`); `jobs.py:115` reads `job.dedup_key` to detect automatic jobs. §11.7's bullet ("Job rows live in `kb_jobs` with a `dedup_key` (the reindex events are deduped as `auto-refresh`)") and §5's diagram ("jobs (kb_jobs: dedup_key, …)") faithfully describe this code — but present it as live behaviour ("verified by grep" — grep verifies code, not the file).

**Runtime probe on a copy** (`dedup_probe.db`, live-shaped): `SELECT … WHERE dedup_key='auto-refresh'` → `OperationalError: no such column: dedup_key`; `INSERT … dedup_key` → `OperationalError: table kb_jobs has no column named dedup_key`. Same class of failure for `kb_embeddings.space` / `kb_eval_runs.config_json` selects. After applying the four `COLUMN_MIGRATIONS` adds on the copy, the dedup insert succeeds. So on the real file, `lifecycle.schedule_refresh` would raise on first use (its `schedule_pending` caller swallows/logs at startup) until `migrate_schema()` runs — §13.6's "would add the four on the next backend start; it has not run on this copy" is exactly right.

**Resolution:** no contradiction in the facts — model + `COLUMN_MIGRATIONS` + service code all agree the column *should* exist; the file (and baseline) agree it *doesn't yet*. §13's classification (missing, M1 work) is VERIFIED. §11.7/§5 wording should be read as code-path description, not live-schema fact; if the parent wants one-word hygiene, those two spots are the ones that overstate. Same pattern as the other three missing columns (eval `config_json`/`metrics_json` are uncommitted WIP in the dirty tree — `git diff` shows both the model cols and the `COLUMN_MIGRATIONS` entry uncommitted — whereas `dedup_key` model+migration are committed, so its absence is purely "migration not yet run on this file").

## Safety / reproduction
- Live sha256 identical before/after every step (`7d798d36…f513a1`); size/mtime unchanged. Only side effect: read-only WAL opens may touch `-shm`/`-wal` sidecars (checkpointed, 0-byte wal) — the DB file itself untouched.
- Reproduce: `python3 verify.py verify2.py verify_extra.py verify_table13.py verify_baseline.py verify_dedup_probe.py` and `PYTHONPATH=backend backend/.venv/bin/python verify_declared.py` (note: ambient `PYTHONPATH` in this shell points at a py3.14 site-packages and breaks the venv import unless overridden — §13.14's bare `$PY declared_models.py` would hit the same trap here).
- Copies retained in scratch `exp/` for inspection; real DB and audit doc untouched (`git status` shows audit doc untracked as before, no modification by this task).
