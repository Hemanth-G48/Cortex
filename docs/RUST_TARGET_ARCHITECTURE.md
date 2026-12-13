# Cortex — Rust Target Architecture

Date: 2026-12-12 · Status: Phase 1 implemented (foundation + first domain groups)

## Principles

- **Axum + Tokio + SQLx/SQLite + Serde + validator** — no framework swap on the frontend (React 19 stays exactly as-is; Vite proxy unchanged).
- **Handlers never touch SQL.** Domain crates own repositories; the API crate owns routing, CORS, tracing and the FastAPI-compatible error envelope.
- **No empty crates.** A crate exists only when it has a real responsibility and tests. The brief's proposed tree is adopted only where the code demands it.
- **Wire compatibility is a contract**, pinned by tests (`crates/api/tests/api_compat.rs`) and by `docs/API_COMPATIBILITY.md`: POST returns 200, errors are `{"detail": …}`, 422 bodies are `[{"loc": ["body", …], "msg": …}]`, course counters are derived on read, tasks list is unscoped, deletes return `{"ok": true}`.
- **Data safety over speed:** migrations run only with `RUN_MIGRATIONS=1`; FK enforcement stays off (4,357 pre-existing violations); the real DB is only ever copied or opened read-only during development.

## Workspace (implemented)

```text
Cargo.toml                     workspace root (pinned deps, clippy pedantic)
migrations/
  20261212000000_baseline.sql  live-schema snapshot, IF NOT EXISTS (no-op on real DB)
crates/
  core/        config (env), ApiError/ErrorBody (FastAPI envelope), owner helpers
  database/    SQLx pool (WAL, busy 30s, FK off), embedded migrator, current_owner_id
  productivity/  tasks + reminders  (routers/tasks.py → Rust, behaviour-identical)
  academics/     courses CRUD + derived counters + gap-cleanup delete
  api/           Axum binary: /api/health, tasks, reminders, courses (+ explicit 501 stubs)
tests/ (crate integration tests in crates/api/tests/)
docs/          this set of migration documents
```

Planned crates (created only when their group migrates, per brief §3):

```text
crates/projects/     projects, missions, quests, characters, rewards, leaderboard
crates/learning/     study plans, flashcards (FSRS), quizzes, summaries
crates/wellness/     fitness, journal, mood, sleep, habits, life areas
crates/knowledge/    Second Brain: scanner, chunker, graph, FTS, search fusion
crates/embeddings/   provider trait (local ONNX via ort/fastembed-rs, remote API,
                     hash fallback) + Python sidecar fallback if needed
crates/ai/           provider-independent chat/embeddings clients (reqwest)
crates/workers/      job runner, watcher, scheduler (Tokio tasks, graceful drain)
crates/integrations/ Google OAuth/Classroom/Gmail/Calendar, arXiv, PortSwigger
```

Dependency direction (enforced by crate graph, no cycles):

```text
api ──► productivity ──► database ──► core
  ──► academics ────────► database
  (future domain crates depend on database+core; api depends on domains)
```

## Key decisions (ADRs)

1. **Embedded baseline migration, generated from live DDL.** Python has no versioned migrations (`user_version=0`); the baseline reproduces all 119 tables + indexes + triggers with `IF NOT EXISTS`, excluding the FTS5 virtual table (recreated in Phase 4). Applying it to the real DB is a no-op besides SQLx bookkeeping.
2. **Hand-written SQL, no ORM.** SQLx `query_as` + `FromRow` mirrors SQLAlchemy column-for-column; compile-time `query!` macros are deferred until a compile-time DATABASE_URL exists (runtime queries keep the binary buildable against any checkout).
3. **Error envelope in `core`.** `ApiError::{NotFound,Validation,Database,Internal}` maps to 404/422/500 with FastAPI-shaped bodies. `From<sqlx::Error>` lives in `database::db_err` (orphan rules) and is applied at every SQLx boundary.
4. **Presence-aware updates.** Python `model_dump(exclude_unset=True)` semantics (explicit `null` clears a column) are reproduced with a `HashSet<String>` of JSON keys passed to repositories.
5. **Graceful shutdown** via `tokio::signal` (Ctrl+C/SIGTERM) + `with_graceful_shutdown`; structured `tracing` logs (env-filtered), no document content logged.
6. **Python sidecar policy.** Inference-only sidecar (embeddings/rerank) behind a stable HTTP interface, retained only if Rust ONNX fails parity against the stored 5,772 vectors. Everything else is Rust. See `docs/PYTHON_DEPENDENCY_REGISTER.md`.
7. **Cutover gate.** The Rust binary serves `/api` in parallel on `:8011` (Vite `VITE_API_PROXY_TARGET`) until parity is proven group-by-group; the Python backend is retired only at Phase 6 with rollback docs.

## Non-goals

- No frontend changes except (if ever needed) documented, tested contract changes.
- No schema redesign during the language migration (FK cleanup, `IF NOT EXISTS` baseline, vector TEXT→BLOB are separate, approved steps).
- No new product features.
