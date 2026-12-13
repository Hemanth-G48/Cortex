# Cortex — Rust Sidecar Audit (Phase 1): Workspace Completeness vs Python

Measured: 2026-12-12 ~20:04–20:07 +05:30 (independent sidecar audit; no Rust source modified)
Workspace: `/mnt/DataSSD/projects/cortex/productivity_app`
Toolchain: `rustc 1.100.1 (20ddd0171 2026-11-25)` / `cargo 1.100.1 (3acc79c0c 2026-11-05)` (`~/.cargo/bin`)
Python sources compared: `backend/main.py` (health), `backend/app/routers/tasks.py`,
`backend/app/routers/courses.py`, `backend/app/schemas/task.py`, `backend/app/schemas/course.py`
(plus `backend/app/models/{task,course}.py`, `backend/app/services/users.py`,
`backend/app/services/kb/gap_history.py`, `backend/app/config.py` where noted).
Rust sources: `crates/{core,database,productivity,academics,api}` + `migrations/20261212000000_baseline.sql`.
HEAD `675d2a1` predates the workspace (all Rust is untracked); hashes below are of the working tree audited.

## 1. Exact command results (verbatim exit codes)

All commands run from the workspace root with `PATH="$HOME/.cargo/bin:$PATH"`.
No `cargo fmt` (write mode), `cargo fix`, or source edits were performed.

### 1.1 `cargo build --workspace` → exit 0

```text
2026-12-12T20:04:07+05:30
rustc 1.100.1 (20ddd0171 2026-11-25)
cargo 1.100.1 (3acc79c0c 2026-11-05)
=== cargo build --workspace ===
warning: unused field `description` in `workspace.package`
  --> Cargo.toml:15:1
   |
15 | description = "Cortex — Student Life OS Rust backend (incremental migration from FastAPI)"
   | ^^^^^^^^^^^
   = note: `cargo::unused_workspace_package_fields` is set to `warn` by default
help: consider removing the field `workspace.package.description`
warning: workspace (manifest) generated 1 warning
    Finished `dev` profile [unoptimized + debuginfo] target(s) in 0.22s
BUILD_EXIT:0
```

(Incremental: `target/` pre-existed; the warning is manifest-only, zero code warnings on build.)

### 1.2 `cargo test --workspace` → exit 0 (7 passed, 0 failed)

```text
=== cargo test --workspace ===
warning: unused field `description` in `workspace.package`  (Cargo.toml:15:1, as above)
warning: unused import: `sqlx::sqlite::SqliteConnectOptions`  --> crates/api/tests/api_compat.rs:12:5
warning: unused import: `sqlx::SqlitePool`                     --> crates/api/tests/api_compat.rs:13:5
warning: unused import: `std::str::FromStr`                    --> crates/api/tests/api_compat.rs:14:5
warning: function `body_json` is never used                    --> crates/api/tests/api_compat.rs:45:10
warning: `cortex-api` (test "api_compat") generated 4 warnings
    Finished `test` profile [unoptimized + debuginfo] target(s) in 0.06s
     Running unittests src/lib.rs (cortex-academics)  → running 0 tests → ok. 0 passed
     Running unittests src/lib.rs (cortex-api)        → running 0 tests → ok. 0 passed
     Running unittests src/main.rs (cortex-api)       → running 0 tests → ok. 0 passed
     Running tests/api_compat.rs (cortex-api)
running 7 tests
test unmigrated_course_subroutes_return_explicit_501 ... ok
test baseline_migration_is_idempotent_and_preserves_seed ... ok
test task_create_list_update_delete_roundtrip ... ok
test health_matches_python_payload ... ok
test task_create_without_user_id_is_422_like_pydantic ... ok
test reminder_roundtrip ... ok
test course_derived_counters_and_owner_scoping ... ok
test result: ok. 7 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.17s
     Running unittests (cortex-core / cortex-database / cortex-productivity) → 0 tests each → ok
   Doc-tests (academics/api/core/database/productivity) → 0 tests each → ok
TEST_EXIT:0
```

Coverage note: all 7 tests live in `crates/api/tests/api_compat.rs` (311 lines);
unit/doc tests are empty. Tests use throwaway temp SQLite DBs from the embedded
baseline migration — the real `student_os.db` is never touched.

### 1.3 `cargo fmt --all -- --check` → exit 0 (clean)

```text
=== cargo fmt --all -- --check ===
(no output)
FMT_EXIT:0
```

### 1.4 `cargo clippy --workspace --all-targets` → exit 0 (warnings only, none denied)

Workspace lints are `warn` (`all` + `pedantic`, Cargo.toml), so exit 0 with warnings is expected.
30 distinct diagnostics (+ lib-test duplicates). Verbatim summary lines:

```text
warning: workspace (manifest) generated 1 warning
warning: `cortex-core` (lib) generated 7 warnings (run `cargo clippy --fix --lib -p cortex-core -- ` to apply 6 suggestions)
warning: `cortex-core` (lib test) generated 7 warnings (7 duplicates)
warning: `cortex-database` (lib) generated 3 warnings (run `cargo clippy --fix --lib -p cortex-database -- ` to apply 3 suggestions)
warning: `cortex-database` (lib test) generated 3 warnings (3 duplicates)
warning: `cortex-productivity` (lib) generated 2 warnings (run `cargo clippy --fix --lib -p cortex-productivity -- ` to apply 1 suggestion)
warning: `cortex-academics` (lib) generated 3 warnings (run `cargo clippy --fix --lib -p cortex-academics -- ` to apply 1 suggestion)
warning: `cortex-academics` (lib test) generated 3 warnings (3 duplicates)
warning: `cortex-productivity` (lib test) generated 2 warnings (2 duplicates)
warning: `cortex-api` (lib) generated 9 warnings (run `cargo clippy --fix --lib -p cortex-api -- ` to apply 7 suggestions)
warning: `cortex-api` (lib test) generated 9 warnings (9 duplicates)
warning: `cortex-api` (test "api_compat") generated 5 warnings (run `cargo clippy --fix --test "api_compat" -p cortex-api -- ` to apply 4 suggestions)
    Finished `dev` profile [unoptimized + debuginfo] target(s) in 0.32s
CLIPPY_EXIT:0
```

Distinct-warning breakdown (location → lint):

| Count | Lint / warning | Locations |
|---|---|---|
| 12 | `clippy::doc-markdown` (missing backticks) | core config.rs:14,24; error.rs:1,15,32; owner.rs:8; database lib.rs:23,26,30; productivity lib.rs:8; academics lib.rs:12; api_tests api_compat.rs:2 |
| 3 | `clippy::redundant-closure-for-method-calls` | api lib.rs:169, 239, 310 |
| 3 | `clippy::map-unwrap-or` (+1 `map(_).unwrap_or_default()`) | api lib.rs:161, 231, 302 (+71) |
| 2 | `clippy::cast-precision-loss` (`i64 as f64`) | academics lib.rs:179 (×2 on one line) |
| 1 | manifest `unused_workspace_package_fields` | Cargo.toml:15 |
| 1 | `clippy::match-same-arms` | core error.rs:83–84 |
| 1 | `clippy::similar-names` (`date` vs `data`) | productivity lib.rs:368 |
| 1 | `clippy::needless-pass-by-value` | api lib.rs:36 (`err_response`) |
| 1 | `clippy::missing-panics-doc` | api lib.rs:77 (points at :82 `expect`) |
| 3+1 | unused imports ×3 + dead `body_json` | api_tests api_compat.rs:12,13,14,45 |

No clippy errors; no `unwrap_used`/`expect_used` denials (not enabled).

## 2. Workspace inventory

| Crate | Role | Key file (lines, sha256[:16]) |
|---|---|---|
| `cortex-core` | config, errors, owner helper | `error.rs` (88, `e3bece9d5dc9b421…`), `config.rs` (74, `18c4e461fa437956…`), `owner.rs`, `lib.rs` |
| `cortex-database` | SQLx pool, migrator, owner resolution | `lib.rs` (104, `34347f066ff83736…`) |
| `cortex-productivity` | tasks/reminders repo | `lib.rs` (391, `755fe0bbaffcb288…`) |
| `cortex-academics` | courses repo + derived counters | `lib.rs` (374, `6e8764ec45317351…`) |
| `cortex-api` | Axum router, binary | `lib.rs` (402, `62a4d016d218e9dc…`), `main.rs` (30, `55662aae64e541d4…`), `tests/api_compat.rs` (311, `968b127650975ea5…`) |

Root `Cargo.toml` (35 lines, workspace deps: tokio/axum 0.8/tower-http/sqlx 0.8/sqlite/serde/
validator 0.20/chrono/thiserror 2; release `lto="thin"`).
Baseline migration `migrations/20261212000000_baseline.sql`: 2,268 lines / 73,489 chars,
`CREATE TABLE IF NOT EXISTS` snapshot; excludes `kb_fts` (documented in file header).
Referenced docs all exist: `docs/RUST_MIGRATION_PLAN.md`, `docs/API_COMPATIBILITY.md`,
`docs/DATABASE_MIGRATION.md`.

## 3. Route parity (Python → Rust)

### 3.1 Health — GENUINELY COMPLETE (exact payload)

| | Python (`backend/main.py:226-228`) | Rust (`crates/api/src/lib.rs:90,124-130`) |
|---|---|---|
| Route | `GET /api/health` | `GET /api/health` |
| Body | `{"status":"ok","app":settings.APP_NAME,"version":settings.VERSION}` | `{"status":"ok","app":s.app_name,"version":s.version}` |
| Defaults | `Student Life OS` / `0.1.0` (`backend/app/config.py`) | same defaults (`main.rs:25-26`) |

Test `health_matches_python_payload` asserts all three fields. Caveat: env override
name differs — Python/pydantic-settings reads `VERSION`, Rust reads `APP_VERSION`
(`APP_NAME` matches). Invisible at defaults; diverges only if an operator sets `VERSION`.

### 3.2 Tasks + reminders — GENUINELY COMPLETE for the Python surface

Python (`routers/tasks.py`, prefix `/api`) has exactly 7 routes; Rust registers the same 7
(`api/lib.rs:92-95`), same methods, FastAPI-default **200 on POST** (not 201), DELETE `{"ok":true}`:

| Route | Python | Rust | Verdict |
|---|---|---|---|
| `GET /api/tasks` | all rows, no owner filter, no ORDER BY | all rows `ORDER BY id` | Parity (ordering equivalent in practice) |
| `POST /api/tasks` | `TaskCreate` (`user_id` required) | `TaskCreate.user_id: i64` required; missing → 422 | Parity (status + list-shaped detail; see §4) |
| `PUT /api/tasks/{id}` | `exclude_unset` partial; 404 `"Task not found"` | presence-set partial; same 404 copy | Parity (null-edge see §4) |
| `DELETE /api/tasks/{id}` | 404 or `{"ok":true}` | same | Parity (tested incl. second-delete 404) |
| `GET /api/reminders` | all rows | all rows `ORDER BY id` | Parity |
| `POST /api/reminders` | `ReminderCreate` | same fields | Parity except `time` validation (§4) |
| `PUT /api/reminders/{id}` | `exclude_unset`; 404 `"Reminder not found"` | same | Parity (null-date edge §4) |

Correctly absent in both: `GET /api/tasks/{id}`, `GET /api/reminders/{id}`,
`DELETE /api/reminders/{id}` (Python has none; Rust repo helpers `get_task`/`get_reminder`
exist but are not routed). `Schedule*` schemas (`schemas/task.py:63-77`) have no Python
router and no Rust counterpart — parity by absence.

Field parity: `Task` serializes `id,title,subject_tag,priority_tag,priority_quadrant,
due_date(YYYY-MM-DD),status,user_id,project_id` = `TaskResponse`; `Reminder` =
`ReminderResponse` (with `is_completed` bool from 0/1).
One permissiveness gap: Rust `Task.user_id: Option<i64>` emits `null` for NULL rows;
Python `TaskResponse.user_id: int` would fail response validation on such rows.

### 3.3 Courses CRUD — GENUINELY COMPLETE, with one POST/PUT counter divergence

Python prefix `/api/courses` (`routers/courses.py`); Rust registers both `/api/courses`
and `/api/courses/` for list/create (`api/lib.rs:112-113`) plus `/{id}` get/put/delete.

| Route | Python | Rust | Verdict |
|---|---|---|---|
| `GET /api/courses/` (+ no-slash) | owner-scoped list + `_attach_progress` | owner-scoped (`current_owner_id`) + `attach_progress` | Parity on reads |
| `GET /api/courses/{id}` | owner-scoped; 404 `"Course not found"` | same | Parity |
| `POST /api/courses/` | `user_id` forced server-side; returns stored counters, `progress_percentage=0.0` | owner forced; returns **derived** counters via `get_course` | **Divergence (benign)** — see below |
| `PUT /api/courses/{id}` | `exclude_unset`, `user_id` popped; returns stored counters | presence-set, `user_id` ignored; returns **derived** | **Divergence (benign)** + title-required gap (§4) |
| `DELETE /api/courses/{id}` | drops `course_gap_analysis` + gap history, then course | same deletes, single transaction | Parity (Rust atomic; Python commits stepwise — same end state) |

**Derived counters (audit defect #79):** Python `_attach_progress` (courses.py:33-65)
recomputes `total_assignments`/`current_assignment` from `assignments`
(`status='Completed'` = done) and `progress_percentage = round(done/total*100, 1)`
(`0.0` when total=0) on list/get. Rust `attach_progress` (academics/lib.rs:161-185)
does the identical derivation (`((done/total)*1000).round()/10`, `0.0` when total=0) —
**read parity confirmed and tested** (`50.0%` for 1-of-2). However Python POST/PUT do
*not* call `_attach_progress` (they echo the stored counters the client sent, progress
stays schema-default `0.0`), while Rust POST/PUT call `get_course` and therefore return
derived values. The compat test enshrines the Rust behavior (POST with
`total_assignments=99` → response `0`). Frontend impact: negligible (next GET is
authoritative either way), but strict byte-parity for POST/PUT course responses does
not hold. Stored counters are still written on INSERT/UPDATE in Rust, matching Python.

Owner resolution parity: Rust `current_owner_id` (database/lib.rs:91-104) mirrors
`services/users.py::current_user` exactly (first `users` row; insert `('Owner')` if empty).
Course wire fields match `CourseResponse` field-for-field (incl. `source_type`,
`kb_*`, `google_id`, `classroom_url`, `kb_document_count`, `progress_percentage`);
model-only `credits` column is correctly absent from both wires. Registration order
(literals before `/{id}`, api/lib.rs:96-111) preserves Python's `/sync-status`/
`/resources`-not-an-id requirement.

### 3.4 Courses subroutes — DOCUMENTED STUBS (501), as asked: yes

All 9 unmigrated Python subroutes are registered in Rust *before* `/{id}` and return
explicit `501` via `courses_not_yet_migrated` (api/lib.rs:97-111, 132-139):

```text
GET  /api/courses/sync-status            GET /api/courses/{id}/documents
GET  /api/courses/resources              GET /api/courses/{id}/content
POST /api/courses/sync-kb                GET /api/courses/{id}/gaps
POST /api/courses/{id}/resync            POST /api/courses/{id}/gaps/analyze
                                         GET  /api/courses/{id}/gaps/history
→ 501 {"detail":"Not yet migrated to Rust — see docs/RUST_MIGRATION_PLAN.md Phase 3"}
```

Documented in the module header (api/lib.rs:5-7: "must never silently pretend to serve
them") and covered by test `unmigrated_course_subroutes_return_explicit_501`
(sync-status only). Classification: **intentional stub, not silent breakage** — but
still a functional gap: in Python all 9 work today.

### 3.5 Everything else in Python — NOT MIGRATED (correctly absent)

`backend/main.py` mounts ~100 routers plus `/uploads` static files, lifespan seeding,
KB watcher and FTS setup. None exist in Rust (no fallback handler, no static serving):
unknown paths/methods get Axum defaults (empty-body 404/405) instead of FastAPI's
`{"detail":...}` JSON. The Rust binary is only safe to front the migrated surface.

## 4. Error bodies, status codes, validation — divergences found

Status codes match (200 POSTs, 404 copy-exact `"Task not found"` / `"Reminder not found"`
/ `"Course not found"`, 422 validation, 500 sanitized `"Internal Server Error"` with
server-side logging — `core/error.rs`, `api/lib.rs:36-45`). Envelope is FastAPI-shaped
`{"detail": ...}`. Remaining divergences:

1. **422 detail is single-element, field guessed.** Rust emits one
   `{"loc":["body",field],"msg":...,"type":"value_error"}` entry, with the field
   hard-coded per failure site (`user_id`/`date`/`title`/`body` — api/lib.rs:157,192,227,
   262,298,347) vs Pydantic's full per-field list (with `input`/`url`/`ctx`). Status and
   list-shape parity; message parity approximate. Acceptable for `core.ts`
   (`detail ?? error ?? message`), not byte-parity.
2. **Empty title:** Rust create schemas carry `#[validate(length(min=1))]` → 422 on `""`;
   Python `title: str` has no length constraint → accepts `""`. Rust is stricter on
   creates (tasks, reminders, courses) but does not validate updates at all, so
   `PUT {title:""}` writes empty in both. Inconsistent create/update split in Rust.
3. **Course PUT title not required in Rust.** Python reuses `CourseCreate` for PUT
   (`title` required by schema, then `exclude_unset` applied), so `PUT /api/courses/{id}`
   with `{}` → 422 in Python. Rust `CourseCreate` derives `Default` (`title=""`) and
   presence-checks skip it, so `{}` is a successful no-op. Most concrete wire divergence
   after the counter one.
4. **Reminder `time` unvalidated in Rust:** Python `datetime.time` (422 + normalization);
   Rust `Option<String>` stored verbatim (`productivity/lib.rs:100`).
5. **Null-clear edges:** `PUT task {title:null}` → Rust `""` (`unwrap_or_default`),
   Python sets `None` → NOT-NULL DB failure. `PUT reminder {date:null}` → Rust keeps
   current date, Python sets `None` → DB failure. Rust is more forgiving; Python would 500.
6. **Trailing slash / redirects:** Python relies on FastAPI `redirect_slashes` (307);
   Rust serves `/api/courses` and `/api/courses/` both 200 (tested) but `/api/tasks/`
   404s (no redirect). Malformed JSON / wrong content-type → Axum extractor defaults,
   not FastAPI 422 JSON.
7. **CORS credentials:** Python `allow_credentials=True` (main.py:113-119); Rust
   `CorsLayer` sets origins/methods/headers but never `allow_credentials(true)` —
   credentialed cross-origin calls from :5173 will fail preflight against Rust only.
8. **Config defaults:** `DATABASE_URL` default `sqlite://backend/student_os.db?mode=rwc`
   (Rust) vs `sqlite:///./student_os.db` (Python) — launch-directory sensitive;
   `VERSION` vs `APP_VERSION` (see §3.1). `BIND_HOST/BIND_PORT` default `127.0.0.1:8000` matches uvicorn convention.
9. **DB-layer parity (good):** WAL + 30s busy timeout + FK enforcement OFF
   (database/lib.rs:44-58) matches Python (`database.py` never enables FKs);
   migrations gated behind `RUN_MIGRATIONS`, read-only pool option available.
   Baseline re-apply is idempotent (tested).

## 5. unwrap/expect/TODO audit

Grep over all `crates/**/*.rs` for `unwrap|expect|panic!|todo!|unimplemented!|unreachable!|TODO|FIXME|XXX`:

- **Production code: zero `.unwrap()` on data.** Only four `.expect()`s, all startup/shutdown
  with literal infallible inputs: static CORS origins (api/lib.rs:82-83), Ctrl+C handler
  (:386), SIGTERM handler (:391). Everything else uses `unwrap_or*`/`ok_or_else`/
  `map_err` fallbacks. Clippy flags only the missing `# Panics` doc (api/lib.rs:77).
- **Tests:** ~25 `.expect()`s in `api_compat.rs` — appropriate test assertions.
- **TODO/FIXME/`todo!`/`unimplemented!`/`unreachable!`/`panic!`:** none anywhere in `crates/`.
- Dead code worth noting (not stub behavior): `ApiErr` newtype (api/lib.rs:48-61) is
  defined but no handler returns it (handlers use `(StatusCode, Json<ErrorBody>)` tuples);
  `validate_title` (core/owner.rs:13, re-exported) is never called (validation is via
  `validator` derives); test helper `body_json` unused (api_compat.rs:45) — hence the
  test-file warnings. No `#[allow]` suppressions hide real issues beyond the pedantic set.

## 6. Classification

**Genuinely complete** (for the migrated scope — health, tasks/reminders, courses CRUD,
plus pool/migrations/owner infra): real SQLx repositories, real derived counters on reads,
owner scoping, gap-cleanup on course delete, FastAPI-shaped errors, 7 passing compat tests,
clean build/fmt, warnings-only clippy. Divergences in §4 are edge/parity nits, not stubs.

**Intentional documented stubs:** the 9 course subroutes → explicit 501 (Phase 3 pointer).

**Not migrated (out of scope, absent):** every other Python router (~100), `/uploads`,
seeding/watcher/FTS lifespan work. Pointing the frontend's full traffic at the Rust binary
today would 404/501 outside the migrated surface — by design, per the module docs.

## 7. Reproduce

```bash
export PATH="$HOME/.cargo/bin:$PATH"
cargo build --workspace
cargo test --workspace
cargo fmt --all -- --check
cargo clippy --workspace --all-targets
```

No Rust source, shared Phase-1 reports, or Python files were modified by this audit;
the only artifact written is this file (`docs/phase1/_rust_sidecar.md`).
