# Cortex — Phase 1 Verification: Repository Baseline Manifest

Measured: 2026-12-12 (coordinator, independent of Phase 0 workers)
Branch: `pre-cleanup-snapshot` · HEAD: `675d2a1 Remove dead code; fix upload reads, weekly-report week, DB settings and tests`

## Git state (preserved — nothing reset/cleaned/committed)

- Modified (22): `.gitignore`, `backend/app/cli/kb.py`, `backend/app/config.py`, `backend/app/database.py`, `backend/app/models/kb/eval_run.py`, `backend/app/routers/kb_edges.py`, `backend/app/routers/kb_search.py`, `backend/app/schemas/kb.py`, `backend/app/services/kb/eval_harness.py`, `backend/app/services/kb/eval_metrics.py`, `backend/app/services/kb/graph.py`, `backend/app/services/kb/search.py`, `backend/requirements.txt`, `backend/tests/conftest.py`, `frontend/src/components/kb/CitationResultCard.tsx`, `frontend/src/components/kb/library/DocumentDrawer.tsx`, `frontend/src/components/kb/library/DocumentLinksPanel.tsx`, `frontend/src/hooks/kb/useKbDocumentDetail.ts`, `frontend/src/pages/KnowledgeBase.tsx`, `frontend/src/services/api/endpoints/index.ts`, `frontend/src/services/api/types/index.ts`, `frontend/src/services/api/types/kb.ts` (555 insertions, 46 deletions).
- Untracked pre-existing: `backend/app/mcp_server.py`, `backend/tests/fixtures/kb_eval_real/`, `backend/tests/test_kb_eval_graded.py`, `backend/tests/test_kb_mcp_backlinks.py`, `frontend/src/test/linksPanelBacklinks.test.tsx`, `docs/second-brain/phase-4-report.md`, `docs/second-brain/phase-5-report.md`.
- Untracked migration artifacts (this migration, additive): `Cargo.toml`, `Cargo.lock`, `crates/` (5 crates, 1,496 LOC lib + 311 LOC tests), `migrations/20261212000000_baseline.sql` (2,268 lines), `docs/RUST_MIGRATION_AUDIT.md`, `docs/RUST_TARGET_ARCHITECTURE.md`, `docs/RUST_MIGRATION_PLAN.md`, `docs/RUST_MIGRATION_PROGRESS.md`, `docs/API_COMPATIBILITY.md`, `docs/DATABASE_MIGRATION.md`, `docs/PYTHON_DEPENDENCY_REGISTER.md`, `docs/RUST_MIGRATION_TEST_REPORT.md`, `docs/_routes_tmp.txt`, `docs/_audit_preamble.md`, `docs/_audit_worker_sections.bak.md`.
- Ignored: `/target/` (verified `git check-ignore`). No committed Rust code yet — HEAD predates the workspace.

## File hashes (sha256 unless noted)

| File | Hash |
|---|---|
| `Cargo.toml` | `d0001f1a51c66c5bff26f937fbd5f9b6104a2dbe4a…` |
| `Cargo.lock` | `1464048ab88dce070e5da304f9255bf41ed26fc49004…` |
| `migrations/20261212000000_baseline.sql` | `6a96fbc3794a41519b79e50467c570893314cbb8baa5…` |
| `docs/RUST_MIGRATION_AUDIT.md` | `c72a2278f6da669b0938c1745a55032dcdc5da5ccee5…` |
| `docs/PYTHON_DEPENDENCY_REGISTER.md` | `71326ece51f9287507a07664c8c5a5a8d2f8ea30afb2…` |
| `backend/requirements.txt` | `5fc17d5a6c4c4eea10b14628dbad4ee1bad486932d52…` |
| `backend/student_os.db` (md5) | `d1a3404dd8d43244366bf2e0b9fba07a` — 181,653,504 bytes, mtime `2026-11-11 15:23:47 +0530` (unchanged all session) |

## Toolchain + build verification (coordinator, 2026-12-12)

- `rustc 1.100.1` / `cargo 1.100.1` (user-local `~/.cargo`).
- `cargo build --workspace` — exit 0.
- `cargo test --workspace` — exit 0; **7 passed** (`api_compat`), 0 failed.
- `cargo fmt --all -- --check` — exit 0 (clean).
- `cargo clippy --workspace --all-targets` — 42 warning lines counted (pedantic style only; no errors). Exact breakdown in `_rust_sidecar.md` (subagent, pending).

## Overlap analysis

Phase 0 baseline was measured against this exact dirty tree (22M+7U at audit start; the same set now, plus migration files). Python baseline pytest (§10) is therefore a dirty-tree baseline, not HEAD. No migration worker modified overlapping implementation files: Rust crates are new files; the only shared-file incident was `docs/RUST_MIGRATION_AUDIT.md` (clobbered twice, recovered hash-guarded; see audit §13.14/§14). Phase 1 uses per-section sidecars under `docs/phase1/` to prevent recurrence.

## Coordinator spot-checks (independent, this session)

- Live `kb_jobs` columns (13): NO `dedup_key`. Live `kb_embeddings` (8): NO `space`. `kb_embedding_spaces` table: absent (0). FK violations: **4,357**. `kb_documents` 1,572 / `kb_chunks` 5,772 / `kb_embeddings` 5,772, sole model `fastembed`, vector lengths ~5,861–5,903 (384 dims). FTS tables present (6) + triggers `kb_fts_ad/ai/au`.
- `dedup_key` contradiction resolved: audit line 1727 (§11 service prose) describes the *model feature*; §13 (lines 2733/2762/2771/2868) correctly states it is absent live and unapplied. §11 wording is misleading, §13 is right. Correction recorded in `RUST_MIGRATION_AUDIT_REVIEW.md`, original audit untouched.
- Rust `courses_not_yet_migrated` returns explicit 501 for 9 subroutes (sync-status, resources, documents, content, gaps, gaps/analyze, gaps/history, resync, sync-kb) — honest stubs, not silent gaps.
