# Cortex — Phase 3b Academics Subroutes (3b.2)

Classification of the 9 stubbed subroutes (Python deps inspected):

| Route | Python deps | KB-dependent? | Disposition |
|---|---|---|---|
| `GET /api/courses/sync-status` | `course_sync_status` (counts + sync log + google status) | Read-only counts only | **IMPLEMENTED** |
| `GET /api/courses/resources` | `list_course_resources` (sources + classroom + defaults) | Read-only | **IMPLEMENTED** |
| `GET /api/courses/{id}/gaps/history` | `_course_or_404` + `list_gap_history` (snapshot_json) | Read-only | **IMPLEMENTED** |
| `GET /api/courses/{id}/documents` | `course_documents` (KB docs by subject) | Yes — Second Brain retrieval | **BLOCKED (501)** Phase 4 |
| `GET /api/courses/{id}/content` | `course_content` (KB docs/topics/graph + Classroom) | Yes | **BLOCKED (501)** Phase 4 |
| `GET /api/courses/{id}/gaps` | `course_gaps` compute + cache save | Yes — gap engine over KB | **BLOCKED (501)** Phase 4 |
| `POST /api/courses/{id}/gaps/analyze` | recompute + save + history | Yes | **BLOCKED (501)** Phase 4 |
| `POST /api/courses/{id}/resync` | KB derivation + Classroom sync + content | Yes — write sync | **BLOCKED (501)** Phase 4/5 |
| `POST /api/courses/sync-kb` | `derive_courses_from_tags` (669-line derivation) | Yes — write sync | **BLOCKED (501)** Phase 4 |

## Implemented routes (golden-verified, `phase3b_academics.rs` 7 tests)

- `GET /api/courses/sync-status` — sources/documents/course_tags (`LIKE 'course:%'`)/course_folders counts, last-sync log (errors JSON parsed, `synced_at` space→`T`), google {configured(env), connected(token row + configured; no refresh — Phase 5 gap), email}. Empty-DB golden reproduced exactly.
- `GET /api/courses/resources` — enabled sources (dominant doc_type with NULL→md Counter merge, I-5) + classroom courses; 4 default cards when empty (github `code/code`, I-1).
- `GET /api/courses/{id}/gaps/history` — owner-scoped 404 first, snapshots oldest→newest.

## Blocked routes
Six routes remain explicit `501 {"detail":"Not yet migrated…"}` — no fake success.
They need the KB read path + gap engine (Phase 4). `sync_status` google
`connected` without token refresh is a documented residual (see deferred_work).

Tests: `crates/api/tests/phase3b_academics.rs` (7 passed) + google branches in `phase3b_review_fixes.rs`.
DB effects: read-only (no writes on any of the three routes) — verified by golden replay on disposable DBs.
