# Phase 3b — Independent Python Regression Review (read-only)

Date: 2026-12-13T14:04+05:30. Workspace: `/mnt/DataSSD/projects/cortex/productivity_app`.
Scope honoured: no Rust/Python/app source edited; no write to `backend/student_os.db`;
no `backend/benchmark_gpu.py` run. This file is the only repo output.

## 1. Python baseline — PASS, exact Phase 0 count

Command (clean env, literal `--ignore` form):
`env -i PATH=/usr/bin:/bin HOME=/home/hemanth backend/.venv/bin/python -m pytest -q --ignore=backend/tests/test_kb_mcp_backlinks.py`

Result: **`1788 passed, 1 skipped, 6 deselected, 79 warnings in 411.23s (0:06:51)`**, exit 0.
Matches Phase 0 §10 expectation (~1788) exactly. The 6 deselected are conftest-marked as usual; the `--ignore` excludes only the mcp-backlinks file (known `requirements.txt:49` collection artefact).

DB guard: `md5sum backend/student_os.db` = `d1a3404dd8d43244366bf2e0b9fba07a` **before, between, and after** both the full suite and the golden replay. Unchanged.

Note: the first poll preview showed a stray conda error banner in the piped tail — that was shell/test-output noise from a subprocess, not a pytest failure; final summary line above is from the completed run (process exit 0).

## 2. Golden capture — INDEPENDENTLY RE-EXECUTED, byte-identical

Method: copied `docs/phase3b/capture_golden.py` to scratch (`~/.hermes/cache/scratch/replay_3b.py`), repointed only its `OUT` path to scratch so the committed fixture was never overwritten, ran it under the same clean env. It uses a disposable temp DB + `StaticPool` in-memory engine + `seed_database` — never `student_os.db`.

Result: 30/30 cases, statuses and bodies identical to committed `docs/phase3b/fixtures/python_golden.json`:
- `db_counts_end` identical: `{tasks:13, reminders:7, courses:6, projects:4, project_tasks:13}`.
- Parsed dicts equal (`a == b` → True); `diff` empty; md5 of both files `2da89cfd70e5f95721b3a252f63dc298`.

So the golden is faithful, not hand-edited. The 5 required spot-checks were **executed** (stronger than source-only) and also source-verified:

| Case | Executed result | Source justification |
|---|---|---|
| reminder time (`09:00`→200 `"09:00:00"`, `9:00:00`→422 time_parsing, `25:00:00`→422, missing/null→200 null, `""`→422) | PASS ×9 reminder cases | `backend/app/schemas/task.py:41,52` `time: Optional[datetime.time]` — pydantic strict HH:MM[:SS], hour 0–23; serialises `:00` seconds. |
| course PUT (`{}`→422 missing title; `{title:"Renamed"}`→200 echoing stored 99/99 counters; `""`→200) | PASS (all 6 incl. derived GET 1/2, 50%) | `backend/app/routers/courses.py:141` PUT takes `CourseCreate` whose `CourseBase.title: str` is required (`schemas/course.py:6`, empty string is a valid `str`); PUT returns stored counters, while GET `_attach_progress` (courses.py:33-65) recomputes 1/2. |
| projects PUT full-replace (`{name,user_id}`→200 resets description/status/deadline to defaults) | PASS | `routers/projects.py:32` PUT takes `ProjectCreate` and loops `model_dump()` (no `exclude_unset`) — omitted fields reset to `ProjectBase` defaults (`schemas/project.py:8-15`). Contrast project-task PUT (`:63`, `exclude_unset=True`, partial) — golden `completed:true`-only case passes. |
| sync-status (empty DB → all-zero counts, `last_sync:null`, google unconfigured) | PASS | `routers/courses.py:79-87` → `course_derivation.course_sync_status` (services/course_derivation.py:545) counts + `google_oauth.status`; route registered before `/{course_id}`. |
| gaps-history (missing course → 404 "Course not found"; existing → `{"history":[]}`) | PASS | `routers/courses.py:319-333`: `_course_or_404` then `list_gap_history`. |

Also executed-pass: resources default 4 cards, project create/summary/batch/delete/task cases (30 total). No mismatch found.

Caveat (not a golden defect): golden `project_summaries_batch` bakes `days_to_go: 30 / 7 / -3` from seed deadlines relative to capture date — replay matched today because the fixture was captured the same day; a replay on another date would drift those three values. Rust tests should assert structure/status strings, not those absolute day counts, or compute relative to today.

## 3. Frontend unit tests — PASS

`frontend/package.json` script: `"test": "vitest run"` (vitest ^4.1.10, jsdom, `vitest.config.ts`).

Ran `npm test` in `frontend/`: **Test Files 42 passed (42); Tests 206 passed (206); Duration 8.81s**, exit 0 — despite exit code 0, vitest reported **2 unhandled errors** (pre-existing, unrelated to Phase 3b): `TypeError: endpoints.kb.stats is not a function` at `src/hooks/useVaultStatus.ts:38`, surfaced during `src/test/knowledgeGraph.test.tsx` ("shows empty state when no data" / "does not crash when the payload omits nodes/edges"). All 206 tests still pass; flagging because vitest warns these may cause false positives. No frontend source was changed by this review.

## Issues encountered

- Scratch replay first failed on my own patch (`pathlib` not imported in the copy) — fixed in the scratch copy only; committed `capture_golden.py` untouched (verified via golden md5 + suite still green).
- `git status` shows many pre-existing modified/untracked files (KB eval, MCP, Rust crates, docs/phase3b/) that predate this review; this review added only this sidecar (plus scratch files outside the repo).

## Verdict

Python side did not regress (1788 passed = baseline), DB untouched, golden faithful (independent byte-identical replay of all 30 cases), frontend green (206/206). Cleared from the Python-evidence side.
