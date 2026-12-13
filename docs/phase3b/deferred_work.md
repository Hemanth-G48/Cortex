# Cortex — Phase 3b Deferred Work

## Blocked (explicit 501 in Rust, Python still serves them)
- Courses: `documents`, `content`, `gaps`, `gaps/analyze`, `resync`, `sync-kb` — need KB read path + gap engine + derivation (Phase 4; resync/classroom sync Phase 5).

## Accepted residuals (documented divergences, low/no frontend impact)
- 422 bodies: single-field `value_error` for most serde failures (full Pydantic lists only where pinned: `missing`, `time_parsing`). Frontend reads `detail[0].msg` — shape-compatible.
- Partial-update (exclude_unset) present-`null` on NOT NULL columns: Python 500s at flush; Rust coerces/forgives with 200. Edge-of-edge; no frontend flow sends these.
- `sync_status`: malformed `errors_json` forgiven to `[]` (Python 500s); NULL counters → 0 (Python null); google `connected` without token refresh/validation (Phase 5 integration).
- `gap_history`: malformed snapshot JSON → `{}` (Python 500s).
- Update read-then-write non-transactional (matches Python Session behaviour; single-user app).
- Project summaries N+1 (functional parity; perf nit).
- Course wire: stored NULL counters render 0 (Python would 500) — legacy/manual rows only.

## NITs carried (from `_review_code.md`, none golden-affecting)
- `VERSION` env var (Python) vs `APP_VERSION` (Rust); neither side reads `.env` in Rust.
- Google-config whitespace trim vs Python truthiness.
- Hardcoded `course:` tag prefix vs `COURSE_TAG_PREFIX` env.
- Dead `validate_title` helper in `cortex-core` (uncalled; contradicts Python empty-title validity — delete in cleanup).
- `synced_at` slice guard (non-ASCII DB text could panic; DATETIME column in practice).
- Unused `delete` import; triplicated validation-extraction blocks (refactor later).
- Golden `project_summaries_batch` day-counts are capture-date relative — future replays will drift those values only.

## Process notes
- Single-owner implementation (coordinator); reviewers read-only with isolated sidecars (`_review_*.md`). No shared-file appends.
- Prohibited actions honoured: no cutover, no M1/M2/M3, no schema changes, no Python deletions, no real-DB writes, no KB migration, no neural-parity claims.
