# Cortex — API Compatibility Contract

Date: 2026-12-12 · Scope: routes migrated to Rust so far. Unmigrated routes
return `501 {"detail": "Not yet migrated to Rust — …"}` from the Rust binary
(they remain served by Python during the overlap).

## Global rules (verified against FastAPI behaviour + frontend `core.ts`)

| Rule | Python (FastAPI) | Rust (Axum) |
|---|---|---|
| Success status on POST | **200** (default) | 200 ✅ |
| Error envelope | `{"detail": "…"}` or `{"detail": [{loc,msg,type}]}` | identical ✅ |
| Validation failure | 422 + detail list | 422 + detail list ✅ |
| Missing row | 404 + `"<X> not found"` | identical ✅ |
| Delete success | `{"ok": true}` | identical ✅ |
| Auth | none (tokenless single-user; `Authorization` ignored) | none ✅ |
| CORS | `localhost:5173`/`127.0.0.1:5173` + credentials | identical ✅ |
| Health | `GET /api/health` → `{status, app, version}` | identical ✅ |

Frontend error path (`frontend/src/services/api/core.ts`): reads
`detail ?? error ?? message`, unwrapping `detail[0].msg` for lists — both
Rust shapes above render correctly there.

## Migrated routes

### Productivity — tasks/reminders (`backend/app/routers/tasks.py`)

| Route | Behaviour notes |
|---|---|
| `GET /api/tasks` | All rows (Python does **not** owner-scope this list — preserved). |
| `POST /api/tasks` | `user_id` required (missing → 422 list). `status` defaults `"Not started"`. |
| `PUT /api/tasks/{id}` | Presence-aware partial update; explicit `null` clears nullable fields. |
| `DELETE /api/tasks/{id}` | `{"ok": true}`; missing → 404 `"Task not found"`. |
| `GET/POST /api/reminders`, `PUT /api/reminders/{id}` | Same patterns; `404 "Reminder not found"`. |

Wire fields (Task): `id, title, subject_tag, priority_tag, priority_quadrant, due_date (YYYY-MM-DD|null), status, user_id, project_id`. Reminder: `id, title, time (HH:MM:SS|null), date, is_completed`.

### Academics — courses CRUD (`backend/app/routers/courses.py`, core routes)

| Route | Behaviour notes |
|---|---|
| `GET /api/courses/` and `GET /api/courses` | Owner-scoped; counters **derived** from `assignments` (stored counters ignored); `progress_percentage` 1-decimal. |
| `GET /api/courses/{id}` | 404 `"Course not found"` (also for other owners' rows). |
| `POST /api/courses/` + `/api/courses` | `user_id` assigned server-side (body value ignored). |
| `PUT /api/courses/{id}` | Presence-aware; `user_id` immutable. |
| `DELETE /api/courses/{id}` | Deletes course + saved gap analysis + gap history (transaction). |
| `GET /api/courses/sync-status`, `/resources`, `/{id}/documents|content|gaps`, `POST …/gaps/analyze`, `GET …/gaps/history`, `POST …/resync`, `POST /sync-kb` | **501 stub** (Phase 3b/4) — registered before `/{id}` so literals never parse as ids, exactly like Python. |

Wire fields (Course): `id, title, image_url, current_assignment*, total_assignments*, next_exam, total_exams, status, user_id, progress_percentage*, source_type, kb_tag_id, kb_source_id, kb_folder_path, google_id, classroom_url, kb_document_count, description, color, curriculum_subject_id` (`*` = derived).

## Tests pinning this contract

`crates/api/tests/api_compat.rs` (7 tests): health payload, task roundtrip +
404 copy, missing-`user_id` 422 list shape, reminder roundtrip, derived
counters (0/0 → 50.0% after seeding assignments), trailing-slash parity,
owner immutability, 501 stubs, baseline idempotence. Plus a live parity run
against a copy of the real DB (see `RUST_MIGRATION_TEST_REPORT.md`).
