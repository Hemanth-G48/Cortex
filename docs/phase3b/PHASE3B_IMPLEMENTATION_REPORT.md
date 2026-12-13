# Cortex — Phase 3b Implementation Report

Date: 2026-12-13 · Branch `pre-cleanup-snapshot` @ `675d2a1` (HEAD unchanged; dirty tree preserved; all migration files untracked-new). Real DB md5 `d1a3404d…` unchanged throughout.

## Decision: **CONDITIONAL GO — Phase 3c may begin**

Conditions: (1) Phase 3c starts with the productivity remainder golden harness (habits/pomodoro/daily) reusing this pattern; (2) KB-dependent course routes stay 501 until the Phase 4 read path + gap engine land — no partial fakes; (3) M1/cutover/Python-removal remain separate approvals. No blockers found in scope.

## Implemented and independently verified (golden + tests + review)

### 3b.0 Compatibility fixes (TDD, RED→GREEN recorded)
- Reminder `time`: full Pydantic parity (HH:MM[:SS[.ffffff]][±HH:MM|Z], numeric seconds, exact `time_parsing` reasons; missing/null accepted).
- Course PUT: title-required 422 (`missing`) incl. null; empty-string title accepted; POST/PUT echo **stored** counters (97→99 golden), GET derives. Spurious min-length title validators removed.
- Evidence: `docs/phase3b/compatibility_fixes.md`, `crates/api/tests/phase3b_fixes.rs` (13).

### 3b.2 Academics subroutes (3 of 9)
SYS: `GET /api/courses/sync-status`, `GET /api/courses/resources`, `GET /api/courses/{id}/gaps/history` — read-only derivations, golden-exact (incl. empty-DB sync-status, default resource cards with `code/code` github fix, NULL-doc_type Counter merge).
Blocked (explicit 501): documents, content, gaps, gaps/analyze, resync, sync-kb.
Detail: `docs/phase3b/academics_migration.md`.

### 3b.3 Projects crate (`crates/projects`, new)
10/10 Python routes: list/create/full-replace-PUT/delete projects, tasks CRUD (partial PUT), summary + batch summaries. Orphan-on-delete parity pinned. Detail: `docs/phase3b/projects_migration.md`.

### Golden harness (3b.1)
`docs/phase3b/capture_golden.py` → `fixtures/python_golden.json` (30 cases: reminder×9, course-PUT×6, academics×4, projects×11). Independently re-executed byte-identical (md5 `2da89cfd…`). Difference classes used: compatibility defect (fixed) / accepted residual (documented) / non-semantic (none observed).

## Verification summary
- Rust: build 0, **43/43 tests pass**, fmt clean, clippy 0 errors (pedantic warnings only), zero prod unwrap/panic on request paths.
- Python: **1,788 passed** (exact baseline, independent re-run); goldens 30/30 byte-identical.
- Frontend: vitest **206/206 passed** (2 pre-existing unhandled errors noted).
- DB: real file untouched (md5 verified); all experiments disposable/copy DBs.
Detail: `docs/phase3b/test_evidence.md`.

## Independent review outcome (read-only reviewers)
- Code review (`_review_code.md`): **0 BLOCKER, 6 IMPORTANT, 13 NIT**. I-1..I-5 fixed with tests; I-6 accepted residual (documented). Reviewer re-ran cargo test 33/33 pre-fix-round and confirmed golden behaviours.
- Python review (`_review_python.md`): baseline exact, goldens faithful, frontend green.

## Partially implemented / not implemented / blocked
- Partially: google `connected` (no token refresh — Phase 5); 422 lists (single-field except missing/time_parsing); partial-update null edges (Python 500 vs Rust forgiving).
- Not implemented: 6 KB-dependent course routes (501 stubs); productivity remainder; everything else (~580 routes) — by design.
- Blocked: M1 (dedup_key/space/FTS bootstrap), neural parity — separate gates, untouched.

## Files changed (all new/untracked; no Python source modified)
Rust: `crates/core/src/{error,config}.rs`, `crates/productivity/src/lib.rs`, `crates/academics/src/lib.rs`, `crates/projects/` (new), `crates/api/src/{lib,main}.rs`, workspace/api/academics/productivity/projects Cargo.tomls, tests `phase3b_{fixes,academics,projects,review_fixes}.rs` (+1 corrected assertion in `api_compat.rs`). Docs: `docs/phase3b/` (this set + fixtures + capture script + review sidecars).

**CONDITIONAL GO for Phase 3c.** Successful Phase 3b does not authorise cutover, DB cleanup, Python removal, or Second Brain migration.
