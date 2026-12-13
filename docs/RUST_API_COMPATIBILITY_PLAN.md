# Cortex — Rust API Compatibility Plan (Phase 1)

Date: 2026-12-12 · Evidence: `_routes_sidecar.md` (522 matched pairs), `_rust_sidecar.md` §4 (divergences).

## Principle
Pydantic does not fully describe responses (337/595 routes lack `response_model`; schemas carry only 11 constrained fields). The contract = TS types + Python handler behaviour + captured responses. Golden fixtures come from **Python**, never hand-written from Rust.

## Harness (to build in Phase 3b, tests-first)
For each migrated group, in order:
1. **Capture**: run Python (hermetic TestClient / copy-DB on :8000) against disposable DBs; record for each frontend-used route: method/path, representative requests (happy + empty-title + missing-row + wrong-owner), status, body JSON, DB side effects (row counts before/after).
2. **Store**: `crates/api/tests/fixtures/<group>/<case>.json` = {request, python_status, python_body, side_effects}. Redact nothing (disposable data only; never capture from the real DB/vault).
3. **Diff**: Rust tests replay each fixture against a baseline-migrated disposable DB and compare: status exact, body field-set exact, derived fields exact, error `{"detail"}` shapes exact, side-effect counts exact. Body value-exactness for deterministic routes; field+status exactness where ids/timestamps legitimately vary (assert pattern, not value).
4. **Gate**: group is “migrated” only when all its fixtures pass + existing Rust tests stay green + Python suite still green (overlap regression).

## Priority order (522 matched pairs)
1. Productivity remainder (habits, pomodoro, daily_logs/schedule) — extends proven task patterns.
2. Academics subroutes (sync-status/resources/documents/content/gaps*) — replaces 501 stubs; needs KB read services (sequence with Phase 4 read path).
3. Projects/goals cluster → schedule/planning → learning/study → wellness/fitness → profile/analytics → AI provider routes (health first).
4. Second Brain routes (largest; uploads/downloads, multipart 7, browser-GET downloads 4 — capture multipart boundaries + download headers explicitly).

## Known mismatches (do not “fix” in Rust)
- D-1 double-`/api` (4 calls): Rust serves correct single-`/api` routes; frontend fix is a separate, tested change. Compatibility tests must assert the *correct* route works, and record D-1 as a frontend defect.
- D-2 backup-export GET-vs-POST: Rust implements POST (Python parity); frontend GET fix tracked separately. Rust test pins POST→200/stream, GET→405.
- Rust divergences to close first (see `_rust_sidecar.md` §4): reminder `time` validation; courses PUT `{}` → 422 parity; 422 body full field list; CORS credentials decision; trailing-slash canonicalisation.

## Non-goals
No production-traffic capture, no real-vault fixtures, no contract changes without doc+test+frontend verification (brief §8).
## Acceptance (per group)
Fixtures committed, replay green, side effects verified on copy DB, `API_COMPATIBILITY.md` updated, progress doc updated. Group without fixtures = not migrated, whatever the code says.
