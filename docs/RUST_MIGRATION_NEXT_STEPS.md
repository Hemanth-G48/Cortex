# Cortex — Rust Migration Next Steps (Phase 1 Revised Plan)

Date: 2026-12-12 · Basis: independent verification (`docs/phase1/_*_sidecar.md`, `RUST_MIGRATION_AUDIT_REVIEW.md`). Supersedes Phase 0 plan ordering where noted; original plan file is kept for history.

## Recommendation: GO for Phase 3b implementation. NO-GO for cutover/M1/production traffic.

## Module matrix

| Status | Modules |
|---|---|
| **Already migrated (verified)** | Health; tasks+reminders (7/7 Python routes); courses CRUD (5 core routes) |
| **Ready next (contracts known)** | Productivity remainder (habits/pomodoro/daily_*); projects/goals cluster; profile/analytics reads |
| **Blocked on contracts/fixtures** | Courses subroutes (need KB read path); AI routes (provider parity + budget semantics need golden capture); Second Brain write paths |
| **Blocked on Phase 4 gates** | Embeddings/rerank/search/graph (neural parity unexecuted); PDF extraction (B-class quality metric unrun); OCR (deps absent even in Python) |
| **DB-blocked** | Anything needing dedup_key/space columns → M1 (proposed, unapproved, unrun) |

## Ownership rule (hard)
One owner per module at a time. Parallel workers investigate independently into **per-section sidecar files** (`docs/phase1/_<slice>.md` pattern); nobody appends to a shared report. Coordinator assembles. (Phase 0 clobber lesson.)

## Sequence + acceptance criteria

**3b-0 Divergence fixes (TDD, first):** reminder `time` validation; courses PUT `{}` 422 parity; 422 field-list shape. Accept: new RED→GREEN tests, existing 7 stay green, clippy no new warnings.

**3b-1 Compatibility harness + productivity remainder:** golden fixtures per `RUST_API_COMPATIBILITY_PLAN.md`. Accept: fixtures replay green on disposable DBs; side effects asserted; real-DB md5 unchanged; Python 1,788-baseline still green (subset re-run per group is acceptable if full suite cost is noted).

**3b-2 Projects crate:** mirror projects/missions/quests Python behaviour; fixtures first. Accept as 3b-1.

**3b-3 Academics subroutes:** only after KB read path exists (documents/content/gaps depend on it). Accept as 3b-1 + sync-status diagnostics parity.

**4-0 Hash embedder in-repo test:** port proven scratch parity as a committed Rust↔Python digest test (12 cases). Accept: test green in CI-from-clean-checkout.

**4-1 Neural parity gate (blocking):** BGE cosine ≥0.9999 per-vector vs stored 5,772 (sampled + full), rerank per-query top-10 equivalence on the 61-query graded set (NOT mean-nDCG ±0.01 — false-fail 54.5%), CPU-fallback loudness, PDF page-threshold metric on disposable docs. Accept: measured numbers in test report; sidecar contingency only if gate fails.

**5 Workers/integrations:** job-runner parity (dedup semantics need M1 columns — sequence explicitly), watcher poll parity. Accept: kill/resume/idempotency tests on copies.

**6 Cutover:** full parity checklist, perf measured (no claims without numbers), rollback runbook exercised. Python removal only here.

## Risks carried forward
Dirty-tree baseline (Python fixes may shift contracts — re-capture fixtures per group); FK orphan disposition undecided (M2 gated); CUDA driver floor (Rust ort needs ≥13.2-class driver; this host 13.2 ✅); `requirements.txt:49` line-join breaks literal pytest (use Run-B ignore until user fixes); D-1/D-2 frontend bugs (separate fixes, not Rust parity).

## Python dependency outlook
Removable only at Phase 6 per-module (FastAPI/SQLAlchemy/Pydantic already replaced for migrated slices). fastembed-gpu stack (24 transitive, 3.45 GB) removable only after 4-1 gate passes. Nothing removed this phase.
