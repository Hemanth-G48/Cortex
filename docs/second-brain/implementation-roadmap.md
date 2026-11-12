# Second Brain — Implementation Roadmap

Status as of 2026-11-11. Finding ids refer to the [audit](./architecture-audit.md); design to the [target architecture](./target-architecture.md).

## Done in this pass (code changed, tests written and run)

| Finding | Change | Where |
|---|---|---|
| C1 | Integrity audit and explicit repair (API, CLI) | `services/kb/integrity.py`, `routers/kb_health.py`, `cli/kb.py` |
| C2 | Content change marks embedding/graph/tags dirty | `pipeline.re_chunk` |
| C3 | Scan and upload embed what they ingest | `scanner.scan_and_ingest`, `embedder.embed_after_ingest`, upload route |
| H1 | `record_duplicate` no longer multiplies self-loops; repair removes false pairs | `services/kb/__init__.py`, `integrity.py` |
| H2 | One document delete path that removes edges | `KbService.delete_document` |
| H3, M8 | Shared grounding from full chunk text | `services/kb/grounding.py`, `tutor.py`, `rag.py`, `explain.py` |
| H4 | Rerank crash, citation mapping, double retrieval fixed | `rag.py` |
| H5 | Deleted documents excluded when hits are resolved | `search._resolve_chunks` |
| H6 | Watcher debounces events, one scan at a time, ignores noise, watches new sources | `watcher.py` |
| H7 | Failure reason stored (`kb_documents.last_error`); watcher does not retry failed documents | `pipeline.py`, `scanner.py`, `database.py` |
| H8 | Cached in-process vector index; bad rows skipped individually | `services/kb/vector_index.py` |
| M1 | Jobs no longer run inline when AI is disabled | `jobs.sync_mode` |
| M3 (part) | Queries embedded the same way as documents; real vector length recorded | `embeddings.query_embed`, `embedder.py` |
| M4 | Search filters: folder, type, source, tag | `search.SearchFilters`, search route and schema |
| M7 (part), M10 | Upload dedupes before writing; files hashed in blocks | upload route, `KbService.file_hash` |
| — | Relevance floor for semantic hits (`KB_SEMANTIC_MIN_SCORE`, default 0.6, measured) | `search.py`, `config.py` |

New settings: `KB_EMBED_ON_INGEST`, `KB_JOBS_SYNC`, `KB_SEMANTIC_MIN_SCORE`, `KB_SEMANTIC_MIN_SCORE_FALLBACK`.

## Live database repair (done 2026-11-11, at the owner's request)

```bash
cd backend
python -m app.cli.kb integrity                                # read-only report
python -m app.cli.kb integrity --repair --rescan-duplicates   # fix
```

Result on `backend/student_os.db`: 2,007 chunks re-embedded, edges 377,193 → 23,358, every chunk has a vector (5,772 of 5,772), all checks pass, all 1,572 documents kept. The pre-repair state is in `backend/student_os.db.bak_pre_integrity_repair_20261111` (git-ignored); delete it once the repaired index has been used for a while.

The first attempt on the live database exposed two defects that the run on the copy had hidden, both now fixed and tested:

- The CLI did not apply pending column migrations (the copy had been opened by the app first, which adds them at startup), so repair crashed on the missing `kb_documents.last_error` column after cleaning edges and before embedding. Write commands in `cli/kb.py` now call `migrate_schema()` first; the read-only report does not.
- A rerun after an interrupted repair skipped documents the first run had already flagged, leaving 8 chunks without vectors. `repair` now also embeds flagged documents that have chunks without vectors.

## Test status

- **Backend, full suite on the final code:** 1,698 passed, 1 skipped, 0 failed (`cd backend && .venv/bin/python -m pytest tests -q`, about 7 minutes). Before this work: 1,632 passed, 1 failed.
  - That one earlier failure, `test_kb_observability::test_report_aggregates`, is not fixed, only dormant. It compares the local date with UTC timestamps and fails when the two fall on different days (for example shortly after local midnight).
  - 65 of the new tests are in `tests/test_kb_integrity.py`. Three existing test files were updated to follow changed signatures or the embed-on-scan behaviour; no assertion was weakened.
- **Frontend:** `tsc -b` clean. The three Second Brain test files pass (10 tests, one new for search filters). `src/test/vaultSearch.test.tsx` was failing before this work because its API mock lacked `kb.stats`; that is fixed.
  - The whole frontend suite still has 21 failures in seven files outside the Second Brain (analytics, browse, fitness hub, grades, habit tracker, today, unit). They were not touched.
- **End to end:** the app was started against a repaired copy of the live database and the integrity, search (with a folder filter), off-topic search and tutor endpoints were exercised over HTTP. No browser testing was done.

## Frontend changes in this pass

| Change | Where |
|---|---|
| Failed documents show why they failed | `pages/KnowledgeBase.tsx` |
| Index integrity card: check on demand, repair with confirmation | `components/kb/IndexIntegrityCard.tsx`, mounted in `pages/KbInsights.tsx` |
| Folder and type filters on vault search, deep-linkable | `pages/VaultSearch.tsx` |
| Semantic results now have a preview (backend change) | — |

## Phase 2 (2026-11-11)

Plan: [phase-2-plan.md](./phase-2-plan.md). What was built and how it was verified: [phase-2-notes.md](./phase-2-notes.md).

| Milestone | Status | Decision |
|---|---|---|
| M1 — Knowledge Base page split into hooks and components; jobs-only polling; URL filters; error, empty and loading states; keyboard access | Done | — |
| M2 — Automatic refresh of tags and wikilink edges after an edit, deduplicated and resumable, with no model call by default | Done, with the limits listed in the notes | [0006](./decisions/0006-automatic-refresh-derives-only-what-notes-state.md) |
| M3 — Vectors record provider, model and dimension; another model's vectors are never compared; explicit repair re-embeds them | First increment done; side-by-side reindex not started | [0007](./decisions/0007-vectors-record-their-embedding-space.md) |

## Not started

| Priority | Item | Finding |
|---|---|---|
| High | Build a new embedding index beside the old one, switch atomically, keep the old one for rollback | M3, decision 0007 |
| Medium | A separate "discovery" flag, so notes refreshed automatically still get new concepts and tag suggestions on the next reindex | decision 0006 |
| Medium | Record which feature wrote each rule tag, so tags removed from a note can be removed from the index | decision 0006 |
| Medium | Page the document list beyond the first 100; review the drawer's child panels | Phase 2 M1 |
| Medium | Flag truncated documents; raise `MAX_EXTRACTED_CHARS` deliberately | M5 |
| Medium | Schema version and a migration tool before any non-additive change | M6 |
| Medium | Stream uploads with a size limit | M7 |
| Medium | Retire `sync_index` and the unused vector-store backends | M2 |
| Low | Move modules into packages one layer at a time; extend import-linter contracts | L2, decision 0004 |
| Low | Purge long-deleted documents; consolidate the three `second_brain/` directories | L5 |
