# Cortex — Rust Migration Progress

Last updated: 2026-12-12 (Phase 0–1 + Phase 3a)

| Phase | Status | Evidence |
|---|---|---|
| 0 Baseline & audit | ✅ complete | All slices verified on disk in `RUST_MIGRATION_AUDIT.md` (3,176 lines, sha `c72a2278…`): §1–§9 coordinator, Frontend contracts (`t_a1766d8f`), §10 baseline pytest (`t_ec826b7c`: Run B green 1,788 passed; Run A red only at collection — `requirements.txt:49` `# Pillowmcp` line-join), §11 routes/services (596 ops reconciled), §13 DB schema (`t_17d0f380` + recovery `t_2c991962` ✅ hash-guarded merge, 0 mismatches, DB md5 unchanged), §14 Second Brain/AI deps (`t_5ba28d86`). `PYTHON_DEPENDENCY_REGISTER.md` delivered. |
| 1 Rust foundation | ✅ done | `cargo build` + `cargo test` green (7 compat tests); live parity on DB copy `:8011` |
| 2 Database & core domain | ✅ foundation | WAL/FK-off pool parity, embedded baseline, owner resolution, tx delete |
| 3 Core API migration | ⏳ group (a) done | tasks+reminders ✅, courses CRUD ✅; academics subroutes = explicit 501 stubs (next) |
| 4 Second Brain & AI | ⏳ planned | — |
| 5 Workers & integrations | ⏳ planned | — |
| 6 Verification & cutover | ⏳ planned | — |

## Done in this session

- Installed Rust 1.100.1 user-local; created workspace (`core`, `database`, `productivity`, `academics`, `api`).
- Generated `migrations/20261212000000_baseline.sql` from live `sqlite_master` (119 tables + indexes + triggers, `IF NOT EXISTS`; FTS5 excluded, recreated Phase 4).
- Implemented `GET /api/health`, tasks/reminders CRUD, courses CRUD with Python-parity semantics (200-on-POST, `{"detail": …}` errors, 422 validation lists, derived course counters, presence-aware updates, gap-cleanup delete).
- Fixed along the way: orphan-rule error mapping (`db_err` free fn + `ApiErr` newtype), SQLx `chrono` feature for `NaiveDate`, raw-`Value` create handlers so missing-field 422s are JSON (frontend-readable), per-test temp DB isolation.
- Verified: `cargo test --workspace` 7/7 pass; `cargo fmt` applied; clippy warnings triaged (pedantic suggestions only, no errors); live parity against a *copy* of `student_os.db` on `:8011` (health, tasks ×15 real rows, courses with derived `progress_percentage`, 404 bodies, create-on-copy) — real DB mtime/size/counts verified unchanged.
- Dispatched 4 Kanban audit workers (`t_a1766d8f` frontend contracts, `t_17d0f380` DB schema, `t_5ba28d86` Second Brain/AI deps, `t_ec826b7c` routes/services + baseline pytest).

## Next

1. ✅ Audit complete (§1–§14 all on disk, verified). Next: Phase 3b academics subroutes that don't need KB services (`sync-status` diagnostics first), then projects crate.
2. Phase 4 spike: Rust ONNX embedding parity, using the gate specified in audit §14.7–§14.8 — port the hash embedder against the 12 published digests (already proven in Python↔Rust), then gate bge/rerank on per-query top-10 equivalence rather than a mean-metric tolerance (61 graded queries make a ±0.01 mean gate false-fail a faithful port >50% of the time). Decision point for the conditional Python sidecar.

## Known baseline defects (pre-migration, not Rust regressions)

- 4,357 FK violations in live DB; FK enforcement off in Python by necessity.
  Census (§13): mostly `document_tags` → `kb_documents` (4,350) — id-reuse evidence; disposition (delete vs remap by `path_rel`/`content_hash`) is a product decision gating FK parity.
- 38 empty user tables; `kb_embeddings.space` column referenced by dirty-tree `COLUMN_MIGRATIONS` but absent live.
- 2 failed KB documents, 6 failed KB jobs.
- Working tree dirty at audit start (22 modified, 7 untracked) — Python baseline reflects the dirty tree.

## DB drift findings (§13, `t_17d0f380` — verified, baseline SHA `6a96fbc3…756cab`)

- Frozen baseline reproduces the live file exactly (0 column/FK diffs on empty DB; true no-op on a copy) — but the file itself is drifted from the models: 4 columns never applied (`kb_embeddings.space`, `kb_eval_runs.config_json`, `kb_eval_runs.metrics_json`, `kb_jobs.dedup_key`), table `kb_embedding_spaces` missing entirely, 17 FKs / 16 indexes / 3 uniques absent (ALTER ADD COLUMN cannot carry them).
- Baseline-only bootstrap cannot insert into `kb_chunks` (3 FTS triggers created, `kb_fts` virtual table omitted) — confirmed gap, fixed in planned M1, not yet implemented.
- File is 58.6% free pages (101.58 MiB reclaimable via offline `VACUUM INTO`); `sqlite_stat1` covers only `kb_documents`.
- Plan adopted: freeze baseline as M0; one additive model-parity migration M1 (4 columns + `kb_embedding_spaces` + indexes/uniques + FTS5); defer FK parity (M2) behind orphan cleanup; VACUUM (M3) offline only. Never auto-run against the real DB.

## Second Brain / AI dependency findings (§14, `t_5ba28d86` — measured, read-only)

- **Classification: 21 in-slice Python deps → 17 A / 3 B / 1 C**; `fastembed-gpu` alone drags in **24 transitive packages** (8 native `nvidia-*-cu12` blobs, `tokenizers`, `hf-hub` stack, `protobuf`/`flatbuffers`, `lxml`, `pillow`). Full table: `docs/PYTHON_DEPENDENCY_REGISTER.md`.
- **Verdict on the sidecar: none.** Rust `fastembed` 7.8.2 defaults to the *same* model (`BAAI/bge-small-en-v1.5`), and `TextRerank::try_new_from_user_defined` reuses the existing ms-marco ONNX files — so parity is a numeric test, not an architectural one. The sidecar stays specified as a contingency only (triggers listed in audit §14.4).
- **The CUDA path is a trap:** measured 14.5× embed / 11.6× rerank speedup *only* with the ctypes preload of 22 pip `nvidia/*/lib` `.so` files; without it ORT logs one warning and silently runs CPU. Rust `ort` 2.0.0-rc.15 ships prebuilt CUDA ≥13.2 binaries (driver here is CUDA 13.2) and `error_on_failure()` makes the failure loud.
- **The hardest port is already proven:** deterministic hash embedder is **12/12 bit-identical** Python↔Rust (SHA-256 of f32 vectors), with three traps documented (`\w+` absorbs combining marks/Join_Control; `(text or " ")` empty-string quirk; the exact `[\p{Alphabetic}\p{Nd}_]+` pattern).
- **Eval-gate statistics:** the 61-query graded set cannot support a ±0.01 mean-nDCG tolerance — Monte Carlo puts the false-fail rate at a faithful port at **54.5%** (ρ=0.95). Ports gate on per-query equivalence; aggregate metrics gate intentional changes at ≥0.03.
- **New defects (not Rust regressions):** `mcp` requirement is commented out by a line-join (`# Pillowmcp>=1.26,<2`) and absent from the venv; `watchdog` imported but neither declared nor installed (so the 30 s **polling** loop is the only live watch path); `pytesseract`/`pdf2image` absent → **OCR cannot run at all** here; `backend/benchmark_gpu.py` **deletes user 1's KB rows** if executed (not run).

## Frontend contract findings (`t_a1766d8f` — 536 sites, 527 pairs)

- 522/527 distinct (method,path) pairs match a backend route exactly; 5 do not. 73 backend routes have no client; 96/536 client functions have no app caller; no WebSocket/SSE anywhere; uploads = 7 multipart endpoints (list in audit).
- **D-1 (high, pre-existing bug):** four KB calls in `frontend/src/services/api/endpoints/kb.ts` double-prefix to `/api/api/...` and always 404 — 2 live (Tutor search, QuestCard capture-xp), 2 dead wrappers. Rust must *not* replicate the bug; fix belongs to the frontend (separate change).
- **D-2 (high, pre-existing bug):** `endpoints.kb.backup.export` sends GET; server is POST-only (`kb_backup.py:20`) → Settings export button fails today.
- **D-3 (medium):** 337/595 routes have no `response_model` (454 no return annotation) — the TS types are the only contract, so Rust ports must be verified against TS + handler behaviour, not schemas alone.
- §13 recovery: researcher slice's `cp` clobbered the shared audit file (frontend section survived; §13 lost). Re-append running as `t_2c991962` from surviving evidence in the data-architect scratch dir. Lesson recorded: concurrent slices must not share one output file without an append protocol.
