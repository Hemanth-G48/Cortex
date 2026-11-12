# Second Brain — Phase 2 Plan

Date: 2026-11-11. Follows the [Phase 1 report](./phase-1-report.md). Progress is tracked in the [Phase 2 implementation notes](./phase-2-notes.md).

Phase 2 has three objectives, delivered as three separate milestones in this order. A milestone starts only when the one before it is stable (typecheck clean, its tests passing, full suites no worse than before).

| Milestone | Objective | Touches |
|---|---|---|
| M1 | Knowledge Base page refactor | Frontend only |
| M2 | Automatic index lifecycle | Backend, one small frontend indicator |
| M3 | Embedding model versioning | Backend, integrity card |

Rules for all three: isolated test databases only, the live database and `student_os.db.bak_pre_integrity_repair_20261111` are not touched, no new dependencies, existing API responses only gain fields.

---

## M1 — Knowledge Base page refactor

### What is there now

`frontend/src/pages/KnowledgeBase.tsx` is one 1,535-line component with 40 `useState` calls. It mixes API calls, polling, URL handling and markup for eight areas: toolbar, stats, sources, documents, duplicates, automation, jobs, the document drawer and three modals.

Defects found while reading it:

| # | Defect | Effect |
|---|---|---|
| F1 | While a job runs, the page reloads sources, stats and jobs every 1.5 s, and each reload sets `loading`, which replaces the sources grid with "Loading…" | The sources section flickers for the whole length of a job |
| F2 | Three independent timers (documents 60 s, overview 60 s, jobs 1.5 s) run even when the tab is hidden | Needless requests |
| F3 | Near-duplicates are fetched twice on mount | Needless request |
| F4 | A failed document request shows "No documents"; a failed overview request shows nothing | Errors look like an empty vault |
| F5 | The list silently shows at most 100 documents | A vault of 1,572 looks like 100 |
| F6 | Source, status and search filters live only in component state | Lost on reload; cannot be linked |
| F7 | Search ignores the source filter, and a search result opens the drawer with a made-up document (no hash, wrong size) | Misleading drawer |
| F8 | Opening two documents quickly can show the first one's details under the second one's title | Wrong data shown |
| F9 | Several actions have no error handling (toggle or remove a source, remove or reindex a document, restore a version) | Unhandled promise rejections, no feedback |
| F10 | "Scan now" and "Update from folder" with an empty folder do the same thing; two different buttons are both labelled "Scan now" | Duplicate controls |
| F11 | After a near-duplicate scan the heading count is not updated | Stale count |
| F12 | Document rows are clickable `div`s; modals have no dialog role, no Escape, no focus handling; icon-only buttons have no accessible name; form labels are not associated with inputs; the notice is not announced | Not usable by keyboard or screen reader |
| F13 | Every source shows "● live" whether or not it is enabled | Misleading |

### Target structure

API calls move into hooks. Components receive data and callbacks and render.

```
pages/KnowledgeBase.tsx                 composition only

hooks/usePolling.ts                     interval that pauses while the tab is hidden
hooks/kb/useNotice.ts                   transient status message
hooks/kb/useKbFilters.ts                source, status, q, doc  <->  URL
hooks/kb/useKbLibrary.ts                sources, stats, jobs, documents; all polling
hooks/kb/useKbSources.ts                source actions, sync status, path validation
hooks/kb/useKbMaintenance.ts            near-duplicates, automation jobs
hooks/kb/useKbDocumentDetail.ts         drawer data and actions

components/kb/library/primitives.tsx    Chip, Modal, InlineError, formatters
components/kb/library/StatsStrip.tsx
components/kb/library/SourcesSection.tsx
components/kb/library/DocumentsSection.tsx
components/kb/library/MaintenanceSections.tsx   duplicates, automation, jobs
components/kb/library/DocumentDrawer.tsx
components/kb/library/DocumentTagsEditor.tsx
components/kb/library/DocumentLinksPanel.tsx    connect, links, citations
components/kb/library/LibraryModals.tsx         add source, upload, import paper
```

### Polling

| Data | Before | After |
|---|---|---|
| Jobs | Reloaded with sources and stats every 1.5 s while a job is active | Only `GET /kb/jobs`, every 1.5 s, only while a job is queued or running |
| When the last job finishes | Nothing specific | Sources, stats and documents refresh once |
| Background refresh | Two 60 s timers | One 60 s timer, paused while the tab is hidden, with one refresh when it becomes visible again |
| `loading` | Set on every reload | Set only for the first load |

The 60 s refresh stays because the folder watcher changes data without the page asking.

### URL

`?doc=<id>` keeps working exactly as before; nine other pages link to it. Added: `source`, `status` and `q`, written with `replace` so the back button is not filled with filter changes. Opening the drawer sets `doc`; closing it removes it.

### States

- First load: a labelled loading state.
- Overview or documents request fails: an inline error with Retry, in place of an empty state.
- No documents: three different messages for an empty vault, filters that match nothing (with Clear filters) and a search that matches nothing (with Clear search).
- A "showing N of M" line when the list is cut off.
- Drawer: loading and error states for the detail request; a late response for a document that is no longer open is discarded.

### Controls and keyboard

- One scan button per source. With the folder box empty it scans the whole source; with a folder typed it scans that folder.
- The near-duplicate button is labelled "Scan for duplicates".
- A shared `Modal`: `role="dialog"`, labelled by its title, Escape closes, focus moves in on open, stays inside while open and returns to the opener on close.
- Document titles are buttons. Icon-only buttons get accessible names. Labels are associated with inputs. The notice is a polite live region.
- Search becomes a form with a submit button and a clear button; Enter still works.

### Tests

Existing `knowledgeBase.test.tsx` must pass unchanged. New tests: jobs-only polling while a job is active and none when idle; filters restored from the URL and written back; `?doc=` deep link; error state with retry; Escape closes the drawer; keyboard opens a document.

### Not in M1

Pagination or virtualisation of the document list, restyling, and changes to the drawer's child panels (`SummaryPanel`, `ExplainPanel`, and so on).

---

## M2 — Automatic index lifecycle

### What is there now

- Editing a note re-chunks it and sets `embedding_dirty`, `tags_dirty` and `graph_dirty` (Phase 1). The scan re-embeds at once with the local model. Tags and graph stay dirty until someone presses Reindex.
- `reindex.run_document_stages` already runs stages in order and clears a flag only after its stage succeeds, so a rerun resumes. `KbJob` already has `queued / running / done / failed / interrupted`, and `resume_interrupted_jobs` re-dispatches at startup.
- Gaps:
  1. Nothing schedules the tag and graph stages.
  2. Nothing stops two reindex jobs for the same documents from being queued.
  3. A reindex job ends with whole-vault passes (shared concepts, near-duplicate scan, index sync) even for one edited note.
  4. The tag stage can call an LLM. Whether it does for an unchanged note has to be verified before it is automated.
  5. Whether the tag and graph stages delete old rows before the new ones exist has to be verified; the requirement is that old data survives a failed refresh.

### Design

**Trigger.** After a scan or upload leaves documents with `tags_dirty` or `graph_dirty`, the scanner asks a new coordinator, `services/kb/lifecycle.py`, to schedule a refresh. The coordinator is the only caller that queues automatic reindex jobs.

**Debounce and dedup.** One pending automatic job per user. If a `queued` automatic reindex job exists, new document ids are merged into it. If one is `running`, a single follow-up is queued. A persistent `dedup_key` column on `kb_jobs` (nullable, additive) makes this survive restarts; the check and insert happen in one transaction.

**Avoiding LLM calls.**
- A per-document `derived_hash` (nullable, additive) records the content hash the tags and graph were last derived from. If a document is dirty but its content hash equals `derived_hash`, the stages are skipped and the flags cleared.
- Automatic refreshes run the deterministic parts (rule tags, wikilinks, mentions of known concepts). The LLM tag proposal stays behind the explicit "Suggest with AI" button unless `KB_AUTO_REFRESH_LLM` is turned on, and then only within the existing daily budget (`services/kb/budget.py`). When the budget is exhausted the document stays dirty and the job records why.
- Automatic jobs skip the whole-vault passes unless enough documents changed (`KB_AUTO_REFRESH_GLOBAL_THRESHOLD`), in which case they run once at the end.

**Replace, do not delete.** Each stage computes the new rows first, then swaps them for the old ones inside one transaction (delete old auto rows, insert new, clear flag, commit). An exception rolls back and leaves the old rows and the flag. Manual tags and manual edges are never touched. This is verified with a test that makes the stage fail midway.

**Recovery.** Per-document progress is already implied by the flags, so a resumed job reprocesses only documents that are still dirty. Add: an `attempts` counter and a `last_stage_error` on the job summary, and a cap so a document that fails three times stops being retried automatically and is reported by the integrity audit instead.

**Settings.** `KB_AUTO_REFRESH` (default on), `KB_AUTO_REFRESH_LLM` (default off), `KB_AUTO_REFRESH_GLOBAL_THRESHOLD`.

**Frontend.** The stats strip's "N need reindex" becomes "N refreshing" while an automatic job is active. No new page.

### Steps

1. Read `tagger.auto_tag_document`, `concepts.extract_for_document` and the graph builders; record in the notes which paths call an LLM and which delete before insert. Adjust this design if the findings differ.
2. Additive columns and `lifecycle.schedule_refresh` with dedup. Tests.
3. Skip-by-hash and deterministic-only mode. Tests that count LLM calls.
4. Transactional swap where a stage deletes first. Failure-injection tests.
5. Hook into scanner and upload. Recovery test (job interrupted, restart, finishes).
6. Decision record 0006.

---

## M3 — Embedding model versioning

### What is there now

- `kb_embeddings.model` holds a marker: `fastembed`, `local`, or a provider model name. It does not hold the actual local model (`BAAI/bge-small-en-v1.5`), so changing `EMBEDDINGS_LOCAL_MODEL` to another 384-dimension model is undetectable and silently mixes incompatible vectors.
- `kb_embeddings.dim` holds the real vector length (Phase 1).
- The vector index skips rows whose dimension differs from the majority, and the integrity audit reports mixed markers but cannot repair them.
- Queries are embedded with whatever is configured now, whatever the stored vectors were made with.

### Design

**Identity.** An embedding space is `(provider, model, dim)`, for example `fastembed / BAAI/bge-small-en-v1.5 / 384`. Its short form is the **space id**, `fastembed:BAAI/bge-small-en-v1.5:384`.

**Recording.** Add a nullable `provider` column and store the real model name in `model` for new vectors. Existing rows are not rewritten blindly: a one-time, explicit step labels rows whose marker is `fastembed` with the currently configured local model, only if the owner confirms that the model has not changed since they were made. Unlabelled rows are treated as an unknown space.

**Active space.** A small table `kb_index_state` (one row per user) records the active space id and a `building` space id. Search uses only vectors of the active space, and embeds the query with the active space's model. If the configured model differs from the active space, the system does not switch by itself.

**Detection.** At startup and in the integrity audit: `configured != active` is reported as "embedding model changed — reindex required". Search keeps working on the active space as long as that model can still be loaded; if it cannot, semantic search is disabled with a clear message and keyword search carries on.

**Reindex.** Explicit, as with repair.
1. Vectors for the new space are written beside the old ones. This needs the uniqueness on `chunk_id` to become `(chunk_id, space)`, which is a non-additive change, so it is done by the table-rebuild pattern `database.py` already uses, behind a schema version check, after an automatic backup of the table.
2. The job is resumable: it embeds chunks that have no vector in the new space.
3. When every chunk has one, the active space is switched in one transaction.
4. The old space's vectors are kept until the owner runs a purge, so switching back is one command.

**Never mixed.** The vector index is built per space. A query vector of another space or dimension returns nothing (already true for dimension). Near-duplicate scans and related-note inference read through the same index.

**Tests.** Change of model with same dimension is detected; search does not mix; interrupted reindex resumes; switch is atomic; rollback restores the old space; purge removes only the inactive space.

### Steps

1. Space id, `provider` column, recording on write, audit check. No behaviour change. Tests.
2. `kb_index_state`, active-space filtering in the vector index and query embedding. Tests.
3. Schema change for side-by-side vectors, with backup and schema version. Tests on a copy of a real-shaped database.
4. Reindex, switch, rollback and purge commands (CLI and API). Tests.
5. Integrity card shows the active space and a model-change warning.
6. Decision record 0007.

Step 3 is the riskiest change in Phase 2. If it is not wanted, steps 1 and 2 alone give detection and a refusal to mix, with reindex done in place (search degraded until it finishes).

---

## Risks

| Risk | Mitigation |
|---|---|
| M1 changes behaviour while moving code | Existing test must pass unchanged; logic is moved, not rewritten; behaviour changes are limited to the defects listed above |
| M2 spends LLM budget unexpectedly | Deterministic by default; LLM path opt-in and budget-checked; tests count calls |
| M2 deletes tags or edges and then fails | Swap inside one transaction; failure-injection tests |
| M3 schema change damages vectors | Explicit command, automatic table backup, schema version, tested on a copy first |
| Labelling old vectors with the wrong model | Not automatic; requires the owner's confirmation |
