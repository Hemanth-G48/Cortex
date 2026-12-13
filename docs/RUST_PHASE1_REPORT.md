# Cortex — Rust Migration Phase 1 Report (Audit Review & Baseline Verification)

Date: 2026-12-12 · Branch `pre-cleanup-snapshot` @ `675d2a1` (dirty tree preserved; see `docs/phase1/_manifest.md`)
Scope: independent verification only. No production cutover, no schema changes, no Python deletions, original audit untouched (`docs/RUST_MIGRATION_AUDIT.md` sha256 `c72a2278…`, unchanged).

## GO / NO-GO: **GO for next implementation phase** (Phase 3b: academics subroutes + projects crate)

Conditions: (1) fix the two Rust divergences found (reminder `time` validation, courses PUT `{}` 422 parity) with tests first; (2) keep single-owner module rule + sidecar files (no shared-report appends); (3) BGE/rerank neural parity remains a Phase 4 gate — do not claim it until executed. **NO-GO for production cutover / M1 / traffic switch** — unchanged from Phase 0.

## 1. Repository state (verified)

HEAD predates all Rust code (workspace is untracked-new). 22 modified + pre-existing untracked WIP preserved. Migration artifacts: 5 crates (1,496 LOC lib + 311 LOC tests), 1 baseline migration (2,268 lines), 8 Phase 0 docs. Hashes in manifest. Real DB md5 `d1a3404d…` identical at start/end; every experiment ran on copies/read-only connections.
Evidence: `docs/phase1/_manifest.md`.

## 2. Independent verification verdicts

| Claim | Verdict | Evidence |
|---|---|---|
| 596 served paths (595 + health), GET261/POST231/PUT49/DELETE52/PATCH2 | **VERIFIED** (AST=regex=OpenAPI-diff-empty, 486 distinct paths, 0 duplicates) | `_routes_sidecar.md` §1 |
| 536 sites / 527 pairs / 522 matched / 73 uncalled | **VERIFIED** (531/536 sites matched) | `_routes_sidecar.md` §2 |
| 96 dead client fns | **VERIFIED-FROM-SOURCE** (96 reproduces in-scope; strict recount 98) | `_routes_sidecar.md` |
| D-1 double-`/api` (kb.ts:11/31/33/58) | **VERIFIED** | `_routes_sidecar.md` §3 |
| D-2 backup-export GET vs POST-only | **VERIFIED** | `_routes_sidecar.md` §3 |
| DB: 119 tables / 80,249 rows / 38 empty / 1,093 vs 1,115 cols / 342 idx / 162-179 FKs / 4,357 violations / 58.6% freelist | **VERIFIED** (119/119 rows re-matched) | `_database_sidecar.md` |
| Baseline reproduces live, no-op on copy, kb_chunks fails w/o kb_fts | **VERIFIED** (executed on copies) | `_database_sidecar.md` |
| “100,229 rows incl FTS” | **INCORRECT (minor)** — 100,229 excl. sqlite_stat1; 100,235 all-tables | `_database_sidecar.md` |
| Python deps 17A/3B/1C; requirements line-join; watchdog/OCR absent | **VERIFIED** | `_ai_sidecar.md` |
| CUDA cliff (silent CPU w/o preload) | **VERIFIED mechanism** (tiny ONNX); 14.5×/11.6× ratios **NOT re-measured** (prior scratch bench) | `_ai_sidecar.md` |
| Hash embedder 12/12 bit-identical | **VERIFIED Python-half re-executed** (11/11 published + pair); Rust half = prior scratch crate, **not in repo** | `_ai_sidecar.md` |
| BGE/rerank neural parity | **NOT EXECUTED — spec only.** Stored vectors verified (5,772, fastembed/384, norms 1.0, 1:1 chunks); no Rust inference exists yet. Hash ≠ neural. | `_ai_sidecar.md` |
| Rust tests 7/7 green; build/fmt clean | **VERIFIED** (coordinator + subagent both ran) | `_rust_sidecar.md` §1 |

Full tables: `docs/RUST_MIGRATION_AUDIT_REVIEW.md`.

## 3. Inconsistencies resolved (detail in AUDIT_REVIEW)

1. **`kb_jobs.dedup_key`**: §11/§5 describe code; §13 describes live schema — **§13 right**. Live table has 13 cols, no `dedup_key`; model+COLUMN_MIGRATIONS+service code all require it; copy probe fails `no such column` until the 4 adds run. Auto-refresh would fail on this file until Python `migrate_schema()` runs.
2. **Tests vs “migration complete”**: 7 compat tests cover only health+tasks/reminders+courses-CRUD (+1 stub test). Courses subroutes are explicit 501s. Nothing else migrated. No overclaim in code; docs now state scope plainly.
3. **Baseline vs FTS5**: baseline creates triggers but not the virtual table — bootstrap insert fails (verified). M1 item (e), not done.
4. **CUDA**: EP availability verified mechanically; speedup ratios unverified.
5. **Parity tests vs real data**: hash tests use synthetic strings; stored-vector checks are structural only. No neural equivalence evidence exists.
6. **Snapshot consistency**: all Phase 0 numbers measured on the same dirty tree + same DB file (md5 stable end-to-end). One stale snapshot (frontend-only file, fc0f4153) caused the §13 clobber — recovered, process fixed.

## 4. Existing Rust implementation (genuinely complete in migrated scope)

| Python source | Rust | Routes | Genuinely complete? |
|---|---|---|---|
| `main.py` health | `crates/api` `GET /api/health` | 1 | Yes (payload-identical; `APP_VERSION` env rename noted) |
| `routers/tasks.py` + `schemas/task.py` | `crates/productivity` + api handlers | 7/7 (tasks CRUD + reminders GET/POST/PUT*) | Yes, with divergences below (*no reminder DELETE route exists in Python — parity) |
| `routers/courses.py` (core) | `crates/academics` | 5 (list/create/get/update/delete) | CRUD yes; 9 subroutes honest 501 stubs |

Divergences to fix in next phase (TDD): reminder `time` accepts any string (Python validates `time` type); `PUT /api/courses/{id} {}` returns 200 in Rust vs 422 in Python (`title` required on update schema); Rust 422 names a guessed field vs Pydantic full list; course POST/PUT echo derived vs stored counters (benign); no CORS credentials. Safety: zero prod `.unwrap()`, zero TODO/panic. Clippy: 30 diagnostics, pedantic-only. Detail: `_rust_sidecar.md` §4.

## 5. Database safety (copies only)

All §13 numbers re-verified; baseline = exact no-op on copy, exact reproduce on empty DB; FTS bootstrap gap confirmed + fix path verified (create virtual table → insert succeeds); VACUUM copy 72,880,128 B. Missing-unique pre-check: `ai_insights` clean; `courses` duplicates only under NULLs so UNIQUE creation still succeeds. M1/M2/M3 **not run**. Detail: `docs/RUST_DATABASE_VERIFICATION.md`.

## 6. API compatibility preparation

522 matched pairs prioritised; golden-fixture harness specified (Python-baseline capture → Rust diff, status/error/derived-field checks, side-effect assertions) in `docs/RUST_API_COMPATIBILITY_PLAN.md`. No fixtures captured yet — harness + first batch (productivity/academics) is Phase 3b entry work. D-1/D-2 stay frontend bugs; Rust must 404/405 identically (not “fix” silently).

## 7. Dependency / AI verification

Register classifications stand. Pure-Rust verdict for embeddings is a *design* claim (sourced, unexecuted): no embedding crate exists in the workspace. Required tests specified in `RUST_MIGRATION_AUDIT_REVIEW.md` §7 (BGE cosine ≥0.9999 gate on stored chunks, rerank top-10 equivalence, CPU-fallback loudness, PDF extraction page-threshold metric). No Python deps removed.

## 8. Revised execution plan

`docs/RUST_MIGRATION_NEXT_STEPS.md`: migrated / ready / blocked matrix, per-phase acceptance criteria, single-owner rule, regression gates (Rust 7→N tests, Python 1,788 baseline must stay green during overlap, frontend vitest for D-1/D-2 fixes when scheduled).

## Deliverables

- `docs/RUST_MIGRATION_AUDIT_REVIEW.md` — claim-by-claim verdicts + corrections (original audit untouched).
- `docs/RUST_DATABASE_VERIFICATION.md` — copy-based DB verification.
- `docs/RUST_API_COMPATIBILITY_PLAN.md` — golden-fixture strategy for 522 pairs.
- `docs/RUST_MIGRATION_NEXT_STEPS.md` — evidence-backed next-phase plan + acceptance criteria.
- Evidence sidecars: `docs/phase1/_manifest.md`, `_routes_sidecar.md`, `_database_sidecar.md`, `_ai_sidecar.md`, `_rust_sidecar.md`.

**Recommendation: GO for Phase 3b implementation** (academics subroutes that don't need KB, then projects crate), under the three conditions above. NO-GO remains for cutover/M1 until neural parity + golden fixtures pass.
