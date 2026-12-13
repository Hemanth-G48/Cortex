# Cortex — Rust Migration Plan

Date: 2026-12-12 · Companion: `RUST_MIGRATION_AUDIT.md` (Phase 0 baseline)

## Phase 0 — Baseline and audit ⏳ in progress

- [x] Repository inventory: 595 routes, 104 routers, 93 models, 153 services, 34 schemas, 174 test files, 65,975 LOC Python.
- [x] Live DB read-only inventory: 126 tables, row counts, FK violations (4,357), embedding format, job/doc status distributions.
- [x] Toolchain: Rust 1.100.1 installed user-local (`~/.cargo`), `cargo build` green.
- [ ] Kanban slices: frontend contracts (`t_a1766d8f`), DB schema (`t_17d0f380`), Second Brain/AI deps (`t_5ba28d86`), routes/services + baseline pytest (`t_ec826b7c`) → `RUST_MIGRATION_AUDIT.md` §4/§10–§14.
- [ ] Baseline pytest recorded (hermetic; real DB mtime verified unchanged).

Deliverable: `docs/RUST_MIGRATION_AUDIT.md` (this phase).

## Phase 1 — Rust foundation ✅

- [x] Cargo workspace (`core`, `database`, `productivity`, `academics`, `api`), Axum 0.8 + Tokio + SQLx 0.8/SQLite.
- [x] Config via env (`DATABASE_URL`, `BIND_HOST/PORT`, `DATABASE_READ_ONLY`, `RUN_MIGRATIONS`, `VAULT_ROOT`).
- [x] Structured logging (`tracing` + env-filter), graceful shutdown, CORS mirroring Python (explicit Vite origins + credentials).
- [x] Health check `GET /api/health` — byte-identical payload to Python.
- [x] Embedded baseline migration from live schema; idempotent; no-op on real DB.
- [x] API compatibility tests (`crates/api/tests/api_compat.rs`, 7 tests) + live parity run on a DB *copy* (`:8011`): health/tasks/courses/reminders GETs, 404 bodies, create-on-copy — real DB untouched (mtime verified).

Deliverable: running Rust service connecting safely to the existing database.

## Phase 2 — Database and core domain ✅ (foundation) / ⏳ (breadth)

- [x] Owner resolution (`current_owner_id` = first `users` row, create-on-empty) matches `services/users.py`.
- [x] Pool parity: WAL, busy_timeout 30s, 15+20 sizing, FK off.
- [x] Transactions where Python spans tables (course delete: gap analysis + history + course).
- [ ] Repository behaviour tests per group as each group migrates (Phase 3 checklist).

## Phase 3 — Core API migration (group by group)

Order: productivity → academics → projects/goals → schedule → learning → wellness → integrations. Per group: implement → preserve contracts → `cargo test` → DB persistence check on a copy → frontend compatibility spot-check → update `API_COMPATIBILITY.md` + progress.

- [x] **Productivity (a): tasks + reminders** (`routers/tasks.py`): list/create/update/delete, 200-on-POST, `user_id`-required 422, `{"ok": true}` deletes, unscoped task list.
- [x] **Academics (a): courses CRUD** (`routers/courses.py` core): owner-scoped, derived counters/progress, gap-cleanup delete. Subroutes (`sync-status`, `resources`, `documents`, `content`, `gaps*`, `resync`, `sync-kb`) registered as explicit 501 stubs — *next slice*.
- [ ] Academics subroutes (document/content/gap payloads depend on Second Brain services — sequence with Phase 4).
- [ ] Projects/goals, schedule/planning, learning/study, wellness/fitness, profile/analytics/auth-shim endpoints.

## Phase 4 — Second Brain and AI

- Scanner/chunker/graph/FTS/search-fusion → `knowledge` crate; embeddings behind provider trait (`embeddings` crate): Rust ONNX (`ort`/`fastembed-rs`) evaluated against stored vectors, Python sidecar only as fallback; AI provider abstraction (`ai` crate) preserving OmniRoute/Ollama/OpenAI-compatible behaviour, cache and budgets.
- Test the full pipeline on disposable vaults/documents only.

## Phase 5 — Background processing and integrations

Workers crate: job runner parity (dedup keys, resume-on-boot, retries), watcher (30s poll), nightly summaries/revision; Google sync parity.

## Phase 6 — Final verification and cutover

Feature-parity checklist vs `RUST_MIGRATION_AUDIT.md`, full test suites (Rust + frontend vitest + Python regression during overlap), DB integrity (`integrity_check`, FK report unchanged), performance comparison on identical hardware (no speed claims without numbers), rollback runbook. Python retired only here.

## Rollback (until Phase 6 proves stable)

Run Python instead: `./start.sh` (uvicorn `:8000`) + Vite default proxy. The Rust binary is additive (workspace + `migrations/`); removing it touches no Python code and no schema (baseline is `IF NOT EXISTS`).
