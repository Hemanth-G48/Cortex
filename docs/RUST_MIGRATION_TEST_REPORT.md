# Cortex — Rust Migration Test Report

Date: 2026-12-12 · Scope: Phases 1–3a (foundation, productivity, courses CRUD)

## Rust unit/integration tests

Command: `cargo test --workspace` (Rust 1.100.1, user-local toolchain)

Result: **all passing** — `crates/api/tests/api_compat.rs`:

| # | Test | Guarantee | Result |
|---|---|---|---|
| 1 | `health_matches_python_payload` | `GET /api/health` = `{status:"ok", app, version}` | PASS |
| 2 | `task_create_list_update_delete_roundtrip` | POST→200, fields roundtrip, partial PUT, DELETE `{"ok":true}`, re-DELETE 404 `Task not found` | PASS |
| 3 | `task_create_without_user_id_is_422_like_pydantic` | Missing `user_id` → 422 with `detail` list (frontend-readable) | PASS |
| 4 | `reminder_roundtrip` | reminder create + presence-aware PUT | PASS |
| 5 | `course_derived_counters_and_owner_scoping` | derived counters 0→(2 total,1 done)→50.0%, trailing-slash list, owner immutable, delete cascades gaps | PASS |
| 6 | `unmigrated_course_subroutes_return_explicit_501` | `sync-status` → 501 (not id-parse 404) | PASS |
| 7 | `baseline_migration_is_idempotent_and_preserves_seed` | second MIGRATOR.run OK, seed row intact | PASS |

Initial RED (recorded for TDD evidence): first run failed 6/7 — shared temp
DB path collided across parallel tests (`UNIQUE constraint failed:
_sqlx_migrations.version`); fixed with per-test temp dirs. Compile REDs
(orphan rules, missing `chrono` sqlx feature) resolved via `db_err` helper,
`ApiErr` newtype, and `chrono` feature enablement.

## Live parity run (database copy, never the real file)

- Copied `backend/student_os.db` → scratch `parity.db`; ran `./target/debug/cortex-api` on `:8011`.
- `GET /api/health` → `{"app":"Student Life OS","status":"ok","version":"0.1.0"}`.
- `GET /api/tasks` → real 15 rows with correct fields/dates. `GET /api/reminders` → 3 rows.
- `GET /api/courses/` → real courses with derived counters (e.g. id 1: total 3, done 2, progress 66.7).
- `GET /api/courses/999999` → 404 `{"detail":"Course not found"}`; `PUT /api/tasks/999999` → 404 `{"detail":"Task not found"}`.
- `POST /api/tasks` on the copy → id 17, list grew to 16 (copy only).
- **Real DB untouched:** `student_os.db` mtime `2026-11-11 15:23:47 +0530`,
  size 181,653,504 unchanged; read-only count still 15 tasks; probe title absent.
- Graceful shutdown verified (SIGTERM → "shutdown signal received; draining connections").

## Lint/format

- `cargo fmt --all` applied. `cargo clippy --workspace --all-targets`:
  warnings only (pedantic style: redundant closures, doc-backtick nits,
  i64→f64 casts in progress calculation — same arithmetic as Python's
  `round(x,1)`; no correctness errors). Zero `unwrap/expect` in production
  paths except static-origin parsing and signal-handler install.

## Not yet run (explicit gaps — no claims made)

- Python baseline pytest: dispatched to Kanban worker `t_ec826b7c` (hermetic suite; real-DB mtime check included). Results append here when it lands.
- Frontend vitest + Vite-proxy end-to-end (Rust on `:8011` ← Vite) — Phase 3b.
- Performance comparison — Phase 6, with measurements, per brief (no speedup claimed).
- Embedding/search parity — Phase 4 gate.
