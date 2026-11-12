# Second Brain — Phase 2 Report

Date: 2026-11-11

**Status: implemented, not committed.** Phase 2 had three objectives, delivered as three milestones. The Knowledge Base page refactor is complete. Automatic refresh after an edit works but is narrower than planned. Embedding model versioning is a first increment: detection and separation are in place, side-by-side reindexing is not. The live database and its backup were not touched.

Related documents: [Phase 1 report](./phase-1-report.md) · [Phase 2 plan](./phase-2-plan.md) · [implementation notes](./phase-2-notes.md) · [roadmap](./implementation-roadmap.md) · decisions [0006](./decisions/0006-automatic-refresh-derives-only-what-notes-state.md) and [0007](./decisions/0007-vectors-record-their-embedding-space.md)

## Goal

1. Split the 1,535-line Knowledge Base page into maintainable parts, cut its polling, and fix its states and keyboard access.
2. Refresh tags and graph links automatically after a note is edited, without unnecessary LLM calls and without losing existing data.
3. Record which embedding model produced each vector, detect a model change, and never mix vectors of different models.

## Milestone summary

| Milestone | Status | Scope |
|---|---|---|
| M1 — Knowledge Base page | Done | Frontend only |
| M2 — Automatic index lifecycle | Done, narrower than planned | Backend |
| M3 — Embedding model versioning | First increment done | Backend, one line on the integrity card |

## M1 — Knowledge Base page

### What was found

| Problem | Effect |
|---|---|
| While a job ran, sources, stats and jobs were reloaded every 1.5 s, and each reload showed "Loading…" in place of the sources | The sources section flickered for the whole job |
| Three timers ran even with the tab hidden | Needless requests |
| A failed request looked like an empty vault | Errors were invisible |
| The list showed at most 100 documents without saying so | A vault of 1,567 looked like 100 |
| Filters and search lived only in component state | Lost on reload |
| Search ignored the source filter and opened a made-up document | Misleading drawer |
| Dialogs had no role, no Escape and no focus handling; rows were clickable `div`s; icon buttons had no names | Not usable by keyboard or screen reader |
| "Scan now" and "Update from folder" did the same thing | Duplicate controls |

### What changed

- `KnowledgeBase.tsx` went from 1,535 lines to 175. API calls live in hooks under `hooks/kb/`; markup in `components/kb/library/`.
- While a job runs, only the jobs endpoint is polled. Everything refreshes once when the job finishes. One 60-second background refresh remains and pauses while the tab is hidden.
- `source`, `status` and `q` are kept in the URL. `?doc=` works as before; nine other pages link to it.
- Failed requests show an error with Retry. Empty states say whether the vault is empty, the filters match nothing or the search matches nothing. The list says "Showing 100 of 1,567" when it is cut off.
- One scan button per source. Dialogs close on Escape, keep focus inside and return it afterwards. Titles are buttons. Icon buttons and inputs have accessible names.

### Found by testing in a browser

1. After submitting a search, the previous list stayed on screen under the new search's label until results arrived. Fixed.
2. An open search was re-run every 60 seconds, and each run wrote a duplicate row to the search history. This predates Phase 2. Fixed.

## M2 — Automatic refresh after an edit

### What was found

| Finding | Consequence |
|---|---|
| The tag and concept stages call an LLM when one is configured, and guess with TF-IDF otherwise | Automating them as they were would spend budget or add guesses on every edit |
| No stage ever removed a tag or an edge | A deleted `[[wikilink]]` stayed in the graph for good |
| The graph stage cleared its flag before the wikilink edges were built | A failure after that point was never retried |
| The edge upsert relabelled a manual edge as automatic | A user's link could later be treated as machine-made |
| Each wikilink was resolved by loading every document, text included | Slow |
| Rule tags are written by five features with the same provenance | Tags a note no longer contains cannot be removed safely |

### What changed

- After a scan or an upload, a background job refreshes the changed notes: inline `#tags`, wikilink and backlink edges, and mentions of concepts that already exist. It makes no model call.
- Edges of wikilinks that were removed from a note are deleted. New edges are written first, old ones deleted next, the flag cleared last, in one commit.
- Jobs do not pile up: a queued job absorbs new documents, a started job is left alone, and reindex jobs run one at a time.
- Interrupted jobs resume. At startup, notes that are still flagged and that no job covers are picked up.
- Manual edges are never removed or relabelled.
- New settings: `KB_AUTO_REFRESH` (on), `KB_AUTO_REFRESH_LLM` (off), `KB_AUTO_REFRESH_GLOBAL_THRESHOLD` (25).

### Narrower than planned

- **No guessing in automatic jobs.** The first version let them use the TF-IDF fallback. Existing tests caught it: a note headed "Title" produced the concept "title" and the flashcard candidate "What is title?". Automatic jobs now derive only what a note states. New concepts and tag suggestions still need a manual reindex, or `KB_AUTO_REFRESH_LLM`.
- **No tag removal.** See the last finding above.

## M3 — Embedding model versioning

### What was found

- `kb_embeddings.model` held a marker (`fastembed`, `local`), not the model. Changing to another model of the same dimension was undetectable.
- Four modules read stored vectors independently: search, near-duplicates, related notes and auto-link.

### What changed

- Every new vector records its space, `provider:model:dim`, for example `fastembed:BAAI/bge-small-en-v1.5:384`.
- All four readers leave out vectors of another model. The search index is rebuilt when the configured model changes.
- The embedder replaces a vector of another model even when the note's text is unchanged.
- The integrity audit reports the configured model and how many vectors belong to another one. Repair re-embeds them, only when asked.
- New commands: `python -m app.cli.kb embedding-space [--adopt]` and `python -m app.cli.kb migrate`.
- The live database's 5,772 vectors are all `fastembed`, 384 dimensions. They are accepted as they are.

### Not built

Building the new model's index beside the old one, switching atomically and keeping the old one for rollback. Until then, a model change degrades semantic search until repair is run, and repair overwrites the old vectors.

## Verification

| Check | Result |
|---|---|
| Backend, full suite on the final code | 1,751 passed, 1 skipped, 0 failed |
| Backend before Phase 2 | 1,698 passed, 1 skipped |
| New backend tests | 25 in `tests/test_kb_lifecycle.py`, 28 in `tests/test_kb_embedding_space.py` |
| Frontend typecheck and lint of changed files | clean |
| Knowledge Base, insights and vault search tests | 32 passed (was 10); 22 new in `knowledgeBaseLibrary.test.tsx` |
| Whole frontend suite | 21 failed, 166 passed |
| Browser: headless Chromium against an isolated backend on a scratch copy of the database | 22 of 22 checks |
| Browser: a real scan job | Jobs endpoint polled 3 times, one refresh at the end, sources never unmounted, no requests afterwards |

Known test issues:

- The 21 frontend failures are the same 21, in the same seven files, as at the Phase 1 commit (analytics, browse, fitness hub, grades, habit tracker, today, unit). This was checked in a temporary checkout. The Phase 1 report said six files; it has been corrected.
- `test_kb_observability::test_report_aggregates` still depends on the time of day and was not fixed.
- Two existing backend tests were adjusted, with their assertions unchanged: one is pinned to `KB_AUTO_REFRESH=False`, one now plants a vector with the configured embedder's marker.

Not verified:

- The automatic refresh on the real two-worker thread pool. Under test, jobs run inline.
- A real switch between two sentence models. Tests simulate the old model by relabelling rows.
- Anything against the live database, by design.

## Files changed

All uncommitted on `pre-cleanup-snapshot`.

| Area | New | Changed |
|---|---|---|
| Frontend | `hooks/usePolling.ts`, `hooks/kb/` (6 files), `components/kb/library/` (10 files), `test/knowledgeBaseLibrary.test.tsx` | `pages/KnowledgeBase.tsx`, `components/kb/IndexIntegrityCard.tsx`, `services/api/types/kb.ts` |
| Backend | `services/kb/lifecycle.py`, `services/kb/embedding_space.py`, two test files | `jobs.py`, `reindex.py`, `graph.py`, `concepts.py`, `tagger.py` (comment only), `scanner.py`, `embedder.py`, `vector_index.py`, `neardup.py`, `auto_link.py`, `related.py`, `integrity.py`, `cli/kb.py`, `config.py`, `database.py`, `models/kb/job.py`, `models/kb/embedding.py`, `routers/kb_documents.py`, `main.py`, two test files |
| Docs | Phase 1 and Phase 2 reports, Phase 2 plan and notes, decisions 0006 and 0007 | roadmap, decisions index |

## On first start after this change

- Two nullable columns are added: `kb_jobs.dedup_key` and `kb_embeddings.space`.
- If any note is flagged for a tag or graph refresh, one automatic job is queued. The live database had none when last checked.
- No vector is re-embedded and no edge is removed unless a note is edited.

## Open actions

1. **Commit.** Nothing is committed. The three milestones can be committed separately; they share only `database.py`, `cli/kb.py` and `integrity.py`.
2. **Revoke the GitHub token** from Phase 1, if not done yet.
3. **Optional:** run `python -m app.cli.kb embedding-space --adopt` once to label the existing vectors with the current model. Only do this if the embedding model has not been changed since they were made.

## Remaining weaknesses

- After an automatic refresh, a source reindex skips the note, so new concepts for it need "Reindex All".
- Tags and concept mentions removed from a note stay in the index.
- A model change degrades semantic search until an explicit repair, and the repair overwrites the old vectors.
- A past change between two local models of the same dimension cannot be detected in old rows.
- The document list still loads only the first 100.
- The Knowledge Base page has no automated browser test in the repository.
- The drawer's child panels were not reviewed.

## Proposed for Phase 3

In priority order:

1. Side-by-side embedding reindex: build, switch, rollback and purge. It needs the only non-additive schema change so far, so it should be done alone, on a copy first.
2. A separate "discovery" flag, so automatically refreshed notes still get new concepts on the next reindex.
3. Record which feature wrote each rule tag, so removed tags can be removed.
4. Page the document list; review the drawer's child panels; add a browser test for the page.
5. From Phase 1: flag truncated documents, add a schema version, stream uploads, fix the date-boundary test and the 21 unrelated frontend failures.
