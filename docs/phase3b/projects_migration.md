# Cortex — Phase 3b Projects Crate (3b.3)

New crate `crates/projects` (`ProjectRepository`), handlers in `crates/api`.
Python source: `backend/app/routers/projects.py` (10 routes), `schemas/project.py`,
`models/project.py` (`projects`, `project_tasks` tables — reused as-is, no schema change).

## Routes implemented (golden-verified, `phase3b_projects.rs` 6 tests)

| Route | Python | Rust notes |
|---|---|---|
| `GET /api/projects` | all rows, unscoped | ✓ |
| `POST /api/projects` | `ProjectCreate` (user_id required) | ✓ 422 `missing user_id` exact body |
| `PUT /api/projects/{id}` | **full replace** (`model_dump()`) | ✓ omitted fields reset to defaults; body validated before 404 |
| `DELETE /api/projects/{id}` | `{ok:true}`, no cascade | ✓ tasks orphaned (pinned: count stays 2) |
| `GET /api/projects/{id}/tasks` | tasks of project (no 404 for missing project) | ✓ |
| `POST /api/project-tasks` | create | ✓ |
| `PUT /api/project-tasks/{id}` | partial (`exclude_unset`) | ✓ presence-aware |
| `DELETE /api/project-tasks/{id}` | `{ok:true}` | ✓ |
| `GET /api/projects/{id}/summary` | totals + deadline_status | ✓ (Completed > Overdue > 7-days > N-days > No deadline) |
| `GET /api/projects/summaries` | batch map by str(id) | ✓ literal registered before `{id}` |

404 copy: `"Project not found"` / `"Project task not found"`. POST = 200.

## Semantics verified against golden
- Full-replace PUT resets description→null, status→`"Not started"`, deadline→null (golden `project_put_full_replace`).
- Summary branch coverage: golden empty-deadline case pinned exactly (`No deadline`, days null); other branches source-verified (review `_review_code.md` Checked-OK) — date-relative batch counts are capture-date dependent (reviewer caveat), so Rust tests assert structure + the deterministic no-deadline case.
- No `GET /api/projects/{id}` route exists in Python — none added in Rust (parity by absence).

## Not migrated (out of scope, correctly absent)
Quests/missions/characters/rewards/leaderboard (separate Python routers) — not touched.
