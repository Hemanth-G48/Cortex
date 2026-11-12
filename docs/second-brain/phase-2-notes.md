# Second Brain — Phase 2 Implementation Notes

What was actually built for each milestone of the [Phase 2 plan](./phase-2-plan.md), how it was verified, and what is left.

## M1 — Knowledge Base page refactor

Status: **done** (2026-11-11). Frontend only; no backend or API change.

### Structure

`pages/KnowledgeBase.tsx` went from 1,535 lines to 175 and now only composes hooks and components.

| Layer | Files | Role |
|---|---|---|
| Page | `pages/KnowledgeBase.tsx` | Composition |
| Hooks (all API calls) | `hooks/kb/useKbLibrary.ts` | Sources, stats, jobs, document list, all polling, upload, import, reindex, delete |
| | `hooks/kb/useKbFilters.ts` | `source`, `status`, `q`, `doc` in the URL |
| | `hooks/kb/useKbSources.ts` | Source actions, sync status, path pre-check |
| | `hooks/kb/useKbMaintenance.ts` | Near-duplicates, automation jobs |
| | `hooks/kb/useKbDocumentDetail.ts` | Drawer data and actions; `useActiveDocument` |
| | `hooks/kb/useNotice.ts`, `hooks/usePolling.ts` | Status message; visibility-aware interval |
| Components (no API calls) | `components/kb/library/SourcesSection.tsx`, `DocumentsSection.tsx`, `MaintenanceSections.tsx`, `StatsStrip.tsx` | Page sections |
| | `DocumentDrawer.tsx`, `DocumentTagsEditor.tsx`, `DocumentLinksPanel.tsx` | Drawer |
| | `LibraryModals.tsx` | Add source, upload, import paper |
| | `primitives.tsx`, `format.ts` | `Modal`, `Chip`, `InlineError`; colours and formatters |

`DocumentDrawer` is the one component that calls a hook that fetches (`useKbDocumentDetail`); it is mounted with `key={doc.id}` so each document starts clean. `LibraryModals` uses `useSourcePathCheck`. Everything else receives data and callbacks.

### Behaviour changes

Every change below fixes a defect listed in the plan (F1–F13) or one found while testing. Nothing else about the page's behaviour was changed.

| Change | Defect |
|---|---|
| While a job runs, only `GET /kb/jobs` is polled; the sources grid no longer flickers to "Loading…" | F1 |
| One 60 s background refresh, paused while the tab is hidden | F2 |
| Near-duplicates fetched once on mount | F3 |
| Failed requests show an error with Retry, not an empty state | F4 |
| "Showing 100 of 1,567 documents" when the list is cut off | F5 |
| `source`, `status`, `q` are kept in the URL; opening the drawer sets `doc`, closing removes it | F6 |
| Search honours the source filter, lists each document once, shows the matching passage, and opens the real document | F7 |
| A late response for a document that is no longer open is discarded | F8 |
| Toggle or remove source, delete or reindex document, restore version: failures are reported | F9 |
| One scan button per source ("Scan now", or "Scan folder" when a folder is typed); duplicates button is "Scan for duplicates" | F10 |
| Duplicate count updates after a scan; "showing first 10 of N" | F11 |
| Dialogs: role, label, Escape, focus in, focus trapped, focus restored. Titles are buttons. Icon buttons have names. Labels are tied to inputs. Messages are announced | F12 |
| "● live" only on enabled sources; "○ paused" otherwise | F13 |
| The status filter is disabled during a search, because search results are not filtered by index status | new |
| A job's error text is shown, not just "⚠ error" | new |

Two defects were found by testing in a browser, not by reading the code:

1. **Stale rows under a new label.** After submitting a search, the old list stayed on screen under "N documents match …" until the results arrived. The list now shows a loading state whenever a filter or search change is in flight.
2. **Search history spam.** `POST /kb/search` records every request as a search event. The old page re-ran an open search every 60 s, writing a duplicate history row each minute. Background refreshes now skip the list while a search is shown.

### Verification

| Check | Result |
|---|---|
| `tsc -b` | clean |
| `oxlint` on the new and changed files | clean |
| `knowledgeBase.test.tsx` (existing, unchanged) | 3 passed |
| `knowledgeBaseLibrary.test.tsx` (new) | 22 passed |
| All five Second Brain frontend test files | pass |
| Whole frontend suite | 21 failed, 166 passed. The same 21 tests in the same 7 files fail at the Phase 1 commit (checked in a temporary checkout): analytics, browse, fitness hub, grades, habit tracker, today, unit |
| Browser (headless Chromium, isolated backend on a scratch copy of the database) | 22 of 22 checks passed |
| Browser, real scan job | Jobs endpoint polled 3 times during the job, sources and documents refreshed once at the end, sources grid never unmounted, no requests in the following 4 s |

The browser checks covered: rendering real data, filters restored from and written to the URL, no requests while idle, search, opening a hit with Enter and Space, dialog focus and focus trap over 80 Tab presses, Escape, focus return, the `?doc=` deep link, the Add Source path check, and no console errors.

Correction to the Phase 1 report: the 21 pre-existing frontend failures are in seven files, not six. `unit.test.tsx` was missed.

### Left for later

- The list still loads only the first 100 documents. It now says so, but there is no paging.
- Inline styles were moved, not replaced with classes.
- The drawer's child panels (`SummaryPanel`, `ExplainPanel`, `MindMapView`, `QualityPanel`, `NoteActions`, `Phase10Panel`) were not reviewed.
- No automated browser test is kept in the repository; the browser checks were a one-off script.

## M2 — Automatic index lifecycle

Status: **done, narrower than first planned** (2026-11-11). Decision: [0006](./decisions/0006-automatic-refresh-derives-only-what-notes-state.md).

### What reading the code showed

| Finding | Consequence |
|---|---|
| The tag and concept stages call an LLM when one is configured, and fall back to TF-IDF guesses otherwise | Automating them as they are spends budget or adds guesses on every edit |
| No stage ever removes a tag or an edge | Existing data is safe during a refresh, but a deleted `[[wikilink]]` stayed in the graph for good |
| `extract_for_document` cleared `graph_dirty` and committed before the wikilink edges were built | A failure after that point was never retried |
| The edge upsert overwrote a manual edge's provenance with `rule` | A user's link could later be treated as machine-made |
| Each wikilink was resolved by loading every document row, text included | Slow, and worse once it runs on every edit |
| Rule tags have five producers with the same provenance | Tags a note no longer contains cannot be removed safely |

### What was built

- `services/kb/lifecycle.py`: `schedule_refresh` (called after every scan and upload), `schedule_pending` (startup catch-up), `pending_document_ids`.
- `kb_jobs.dedup_key` (nullable, additive). A queued automatic job absorbs new documents through an update conditional on `status = 'queued'`; a started job is never changed and gets one follow-up.
- Reindex jobs run one at a time (`jobs._reindex_lock`).
- `reindex.run_document_stages(discover=, embed=)`. An automatic job runs with `discover=False`: inline tags, wikilink edges, mentions of existing concepts. No model call, no guessed concepts or tag suggestions.
- `graph.build_wikilink_edges(prune=True)`: current links are written first, then the edges of removed links are deleted, then the flag is cleared, all in one commit. Only `rule` wikilink and backlink edges are ever deleted.
- `graph.add_edge` keeps `manual` provenance.
- `graph.wikilink_targets` resolves links from one three-column query.
- The graph stage clears `graph_dirty` last.
- Settings: `KB_AUTO_REFRESH` (on), `KB_AUTO_REFRESH_LLM` (off), `KB_AUTO_REFRESH_GLOBAL_THRESHOLD` (25).

### What changed from the plan, and why

- **No TF-IDF in automatic refreshes.** The first version let automatic jobs use the deterministic fallback. The existing tests caught the result: a note headed "Title" produced the concept "title" and the flashcard candidate "What is title?", and every upload gained guessed tag suggestions. Automatic jobs now derive only what the note states.
- **No tag removal.** See the last finding above.
- **No per-document content hash and no retry counter.** The dirty flags already say what is owed, and a failing document is only retried when a scan touches it or at startup.
- **No frontend indicator.** The automatic job appears in the existing Jobs list.

### Verification

- `tests/test_kb_lifecycle.py`, 25 tests: refresh after scan and upload; pruning; no model call (a counting fake LLM); model used when switched on and on a manual reindex; queued job absorbs, started job untouched, one follow-up; failure mid-stage keeps the old edges and the flag, next run finishes; interrupted job resumes; startup catch-up; scheduling failure does not fail the scan; manual edges never removed or relabelled.
- One Phase 1 test was pinned to `KB_AUTO_REFRESH=False` because it asserts the flags that the refresh now clears. Its assertions are unchanged.
- Not verified against the live database or with the real job executor: under pytest jobs run inline, so the two-worker thread pool path is covered only by reading the code.

## M3 — Embedding model versioning

Status: **first increment done** (2026-11-11). Decision: [0007](./decisions/0007-vectors-record-their-embedding-space.md).

### What was built

- `services/kb/embedding_space.py`: the space `provider:model:dim`, the configured space, the shared `compatible` / `foreign` conditions, `stamp`, `summary`, `adopt_legacy`.
- `kb_embeddings.space` (nullable, additive), set on every vector the embedder writes.
- The embedder replaces a vector of another space even when the text is unchanged.
- The search index, near-duplicate scan, related notes and auto-link all leave out vectors of another space. The index cache also keys on the configured space.
- Integrity audit: `embedding_space` in the report and a `foreign_space_vectors` check. Repair re-embeds the affected documents and resumes if interrupted.
- CLI: `embedding-space [--adopt]`, `migrate`. The read-only commands still never change the schema; they now say so plainly when the schema is too old.
- Integrity card: names the embedding model and labels the new check.

### What is not built

Side-by-side reindexing: building the new model's vectors beside the old ones, switching atomically and keeping the old ones for rollback. It needs a non-additive schema change (`chunk_id` unique → `(chunk_id, space)`) and was left for a milestone of its own. Until then a model change degrades semantic search until repair finishes, and rollback is by setting the old model back and repairing again.

### Verification

- `tests/test_kb_embedding_space.py`, 28 tests: recording; classification rules and their SQL equivalents; a model change is reported, not searched, and deletes nothing; the index rebuilds when only the configuration changes; near-duplicates are not compared across models; repair, dry run and interrupted repair; unlabelled vectors (accepted, contradicting, unknown origin, adopt); API and CLI.
- One existing test's fixture was changed to use the configured embedder's marker; it planted a `fastembed` vector in an environment configured for the hash embedder.
- Read-only check of the live database: all 5,772 vectors are `fastembed`, 384 dimensions, so they are accepted as they are.
- Not verified: a real switch between two sentence models. The tests simulate the old model by relabelling rows.

## Results for the whole of Phase 2

| Suite | Before Phase 2 | After |
|---|---|---|
| Backend | 1,698 passed, 1 skipped | 1,751 passed, 1 skipped, 0 failed |
| Frontend, Knowledge Base page, insights and vault search test files | 10 passed | 32 passed |
| Frontend, whole suite | 21 failed in 7 unrelated files | the same 21 |
| Frontend typecheck | clean | clean |

Nothing is committed. The three milestones touch separate files, apart from `database.py`, `cli/kb.py` and `integrity.py`.

## On first start after this change

- Two columns are added: `kb_jobs.dedup_key` and `kb_embeddings.space`.
- If any note is flagged `tags_dirty` or `graph_dirty`, one automatic job is queued. The live database had none when last checked.
- No vector is re-embedded and no edge is removed unless a note is edited.

## Remaining risks

| Risk | Where |
|---|---|
| The automatic refresh has only run inline under test, not on the thread pool against a large vault | M2 |
| After an automatic refresh, a source reindex skips the note, so discovery of new concepts needs "Reindex All" | M2 |
| Tags and concept mentions removed from a note stay in the index | M2 |
| A model change degrades semantic search until an explicit repair, and the repair overwrites the old vectors | M3 |
| A past change between two same-dimension local models cannot be detected in old rows | M3 |
| The Knowledge Base page has no automated browser test | M1 |

## Recommended next milestone

Side-by-side embedding reindex (decision 0007): try the schema change on a copy of the live database, then add build, switch, rollback and purge commands. It is the one piece of Phase 2 that needs a non-additive schema change, so it should be done alone and with a fresh backup.

