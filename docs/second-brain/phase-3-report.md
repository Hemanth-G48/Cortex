# Second Brain — Phase 3 Report: Safe Embedding Migration

Date: 2026-11-12

Legend used throughout: **Implemented** = the code exists. **Tested** = an automated test or a recorded manual run exercised it. **Partial** = built, with a stated gap. **Unverified** = not exercised; stated so rather than assumed.

## 1. Objective and final status

**Objective.** Move the Second Brain from one embedding model to another without risking the vectors in use: build the new model's vectors beside the old ones, validate them, switch atomically, keep the old ones for rollback, and delete them only on explicit, confirmed request.

**Final status: implemented and tested end to end on scratch data, with the limits in section 12.** Nothing was run against the live database. Nothing is committed or pushed.

| Completion criterion (from the brief) | Status |
|---|---|
| Side-by-side embedding generation works | Implemented, tested (including two real sentence models) |
| Migration can resume after interruption | Implemented, tested (simulated restart, and a real `kill -9` on a scratch copy of the live database) |
| Candidate validation works | Implemented, tested |
| Activation is atomic | Implemented, tested; atomicity rests on SQLite's single-writer lock (section 3) |
| Search consistently uses the active space | Implemented, tested (four threads searching while the space is switched seven times) |
| Rollback works | Implemented, tested |
| Explicit cleanup is safe | Implemented, tested |
| Existing Second Brain functionality passes regression tests | Tested: full backend suite, 1,798 passed, 0 failed (section 9) |
| Limitations and unverified scenarios documented | Section 12 |

One finding during this phase changes how a model switch behaves: the search relevance floor was calibrated for one model and would have silently dropped correct results from another. It is fixed (section 3, "Relevance floor"), but a floor for any other model still has to be measured by someone who can judge relevance. No claim is made that either model retrieves better than the other.

## 2. What was implemented

**Embedding-space registry.** A new table, `kb_embedding_spaces`, with one row per model a user's vectors were built with. Each row records provider, model, dimension, status, creation and activation times, vector and document counts, the migration job, the last error, the last validation report, and which space it replaced.

**Lifecycle.** `building → ready → active → retired → purged`, with `failed` for stopped builds. Exactly one `active` space per user, enforced by the database itself.

**Side-by-side build.** A migration job (`embed_migrate`) embeds every passage into the new space while the active space is neither read from nor written to by it. The job can be run any number of times; each pass embeds only what is still missing.

**Validation.** Eight checks, stored on the space and shown in the UI. A failed check blocks activation.

**Activation and rollback.** One transaction swaps the active space. The previous space is kept. Rollback is the same swap in reverse, followed by a catch-up for notes written meanwhile.

**Cleanup.** Purge deletes one retired or failed space's vectors, only when the space's key is typed exactly, and shows what it will delete first.

**Every vector reader moved to the active space:** semantic and hybrid search (and so Tutor and RAG), near-duplicate detection, related notes, automatic linking, integrity audit and repair, health and statistics, the legacy vector-store sync, and ingestion itself.

**Interfaces.** REST endpoints under `/api/kb/embedding-spaces`, `embedding-space` commands in the existing CLI, and an "Embedding model" card on the Knowledge Health page.

**Relevance floor made model-specific** (a defect this migration exposed).

## 3. Architecture and important design decisions

**Space identity is `provider:model:dim`** (for example `fastembed:BAAI/bge-small-en-v1.5:384`). Dimension alone is never used: the two models exercised here are both 384-dimensional, so only the recorded space tells their vectors apart.

**One vector per chunk per space.** The old rule was a unique index on `chunk_id`. It is replaced by a unique index on `(chunk_id, coalesce(space, ''))`, so a chunk can hold one vector in each space and never two in the same one. This is also what makes the migration job safe to repeat or run twice by mistake: a second writer cannot create a duplicate.

**The active space is recorded, not inferred from settings.** Reading never writes: if no registry row exists yet, the active space is inferred from the stored vectors; the row is created on the first write. After that, editing the model setting does not change what search uses; only a completed migration does. The integrity audit reports when the setting differs from the active space.

**Nothing is stored under a name it does not belong to.** `embedding_space.embed` raises `EmbeddingUnavailable` if the space's own model cannot answer, instead of falling back to another embedder. Behaviour change from before this phase: when the active model is unavailable, ingestion leaves the note `embedding_dirty` for a later retry, and semantic search returns nothing while keyword search still answers. Previously a fallback embedder silently wrote different vectors under the same marker.

**One index per space, one space per search.** The in-memory vector index is cached per `(engine, user, space)`. A search reads the active space once and uses that for both the query vector and the index, so one search never straddles two models, even if the switch happens during it. The cache signature is recomputed from the database on every search, so a switch made by another process is seen on its next search.

**Activation is one transaction.** The outgoing space is written first. In SQLite that takes the database's write lock, so ingestion cannot slip a write in before the commit; the partial unique index guarantees there is never a moment with two active rows. Inside the transaction, completeness is checked again: if a note arrived after validation, nothing changes and the error says how many passages are missing.

**Candidates are kept in step.** After a note is ingested, any space being built is topped up with it (best effort). If that fails, validation and the check inside activation catch the gap. Edited notes are replaced in each space; deleted notes take their vectors in every space with them (they share the document delete path).

**Validation checks** (all must pass): every passage has a vector; vector lengths match the model, both as recorded and as stored; no chunk has two vectors in the space; no vector without a passage; no vector marked with another model; every stored hash matches the current text; the space's own index contains exactly its vectors; and a retrieval test.

*What the retrieval test is:* up to 50 passages evenly spread over the vault are embedded as queries and searched in the candidate's own index; each must find a passage with the same text in the top five (threshold 98%). It shows the index is searchable and the vectors belong to the model. It does not measure how well the model answers questions.

**Relevance floor.** The semantic floor (`KB_SEMANTIC_MIN_SCORE` = 0.6) was measured on `BAAI/bge-small-en-v1.5`. On a scratch copy of the live database, the same four queries gave these best scores:

| Query | bge-small-en-v1.5 | all-MiniLM-L6-v2 |
|---|---|---|
| plants making sugar from light (on-topic, paraphrased) | 0.615 | 0.324 |
| stateful firewall packets (on-topic) | 0.816 | 0.738 |
| what is a subnet mask (on-topic) | 0.851 | 0.649 |
| recipe for chocolate cake (off-topic) | 0.554 | 0.206 |

Four queries is not a calibration; it shows that scores are not comparable between models and that a floor of 0.6 would drop the first MiniLM result. The floor now applies only to the model named in the new setting `KB_SEMANTIC_MIN_SCORE_MODEL` (default `BAAI/bge-small-en-v1.5`); the hash fallback keeps its own; any other model has no floor. Consequence: for a model without a measured floor, a question the vault cannot answer returns its nearest passages instead of nothing.

**Purge is narrow by construction.** It deletes rows of `kb_embeddings` whose user and space match exactly, in batches that are each committed, so an interrupted purge is finished by running it again. It never touches documents, chunks, tags, graph edges or another space. It refuses the active space, a space being built, and a space with a running job.

**Repair never overwrites another space.** The integrity repair used to re-embed in place. It now re-embeds only into the active space, and registers vectors that belong to no registered space as `retired` so they can be inspected and purged on purpose.

**Decisions not recorded as separate decision files.** The brief allows one documentation deliverable, so these are recorded here only. Decision 0007 from Phase 2 and the roadmap still say side-by-side reindexing is not built; they are out of date on that point.

## 4. Database and schema changes

| Change | Detail |
|---|---|
| New table `kb_embedding_spaces` | `id, user_id, space_key, provider, model, dim, status, created_at, activated_at, retired_at, purged_at, document_count, vector_count, job_id, last_error, validation_json, validated_at, previous_space_id` |
| Unique index `(user_id, space_key)` | A space is registered once |
| Partial unique index `(user_id) WHERE status = 'active'` | The database refuses a second active space |
| `kb_embeddings`: unique `ix_kb_embeddings_chunk_id` → plain index | Rows untouched |
| `kb_embeddings`: new unique index `uq_kb_embeddings_chunk_space` on `(chunk_id, coalesce(space, ''))` | One vector per chunk per space |
| Job type `embed_migrate` in `kb_jobs` | No schema change |

All of this runs idempotently at startup and by `python -m app.cli.kb migrate`. The new index is created before the old unique one is dropped. A `kb_embeddings` table that lacks `chunk_id` or `space` is left alone instead of failing startup (a regression of my own, caught by two existing migration tests and fixed; see section 9).

*Tested:* on a scratch copy of the live database, `migrate` produced the expected indexes, kept all 5,772 vectors, and a second run changed nothing. Three automated tests cover upgrading an old-shaped table, running the upgrade twice, and an unknown table shape.

*Not applied to the live database* (section 11).

## 5. Embedding migration lifecycle

```
                         start
                           │
                           ▼
 ┌─────────── resume ◄── building ──── validate ────► ready ──── activate ────► active
 │                         │  ▲            │ fails       │                        │
 │   job stops / cancel    │  └────────────┘             │ cancel                 │ replaced by the
 ▼                         │                             ▼                        │ next activation
failed ◄───────────────────┴─────────────────────────────┘                        ▼
 │                                                                              retired ◄──┐
 │                                              rollback (swap back) ───────────┘   │     │ rollback
 └──────────────── purge (explicit, typed key) ──────► purged ◄─────── purge ────────┘     │ (swap forward)
```

- **start** registers the target, labels every older unlabelled vector (no vector changes), and queues the job. Refused if the target is already active, or another migration is in progress.
- **The job** repeatedly embeds the passages that have no vector in the target, in batches of 256, and records progress. If a batch fails it is retried passage by passage; if every passage in a batch fails the model is treated as down and the job stops with the error. If at least one passage fails individually the space becomes `failed`, and the others are kept.
- **resume** returns a failed or interrupted space to `building` and queues a new job. A job that a crash left reading "running" needs `--force` (or an app restart, which recovers it).
- **validate** runs the checks and stores the report. All pass: `ready`. Otherwise it stays `building` with the report attached.
- **activate** only from `ready` with a passing report on record.
- **rollback** is available while the previous space is `retired`; it can be repeated to roll forward again.
- **purge** only from `retired` or `failed`, with the confirmation described above. A purged space can be built again from scratch.

## 6. CLI and API usage

All commands are `python -m app.cli.kb embedding-space <action>`; read-only actions (`show`, `list`, `status`) never change the schema. The output below is from the recorded runs on scratch databases.

```
$ python -m app.cli.kb embedding-space list
active: fastembed:BAAI/bge-small-en-v1.5:384
#1   active    fastembed:BAAI/bge-small-en-v1.5:384  vectors=5772 missing=0/5772

$ python -m app.cli.kb embedding-space start --provider fastembed --model sentence-transformers/all-MiniLM-L6-v2
#2   building  fastembed:sentence-transformers/all-MiniLM-L6-v2:384  vectors=5772 missing=0/5772
     job #120 done 5772/5772                       # about 25 s on this machine

$ python -m app.cli.kb embedding-space validate --space 2
  ok   coverage        chunks=5772, missing=0
  ok   dimensions      expected=384, recorded_mismatch=0, unreadable_or_wrong_length=0
  ok   duplicates      count=0
  ok   orphans         count=0
  ok   incompatible    count=0
  ok   stale           count=0
  ok   isolated_index  index_vectors=5772, space_vectors=5772
  ok   retrieval       sample=50, recall_at_1=1.0, recall_at_5=1.0, threshold=0.98
validation passed; the space is ready to activate

$ python -m app.cli.kb embedding-space activate --space 2
$ python -m app.cli.kb embedding-space rollback
$ python -m app.cli.kb embedding-space purge --space 1                 # dry run: reports only
$ python -m app.cli.kb embedding-space purge --space 1 --confirm 'fastembed:BAAI/bge-small-en-v1.5:384'
$ python -m app.cli.kb embedding-space resume --space 2 [--force]      # --force after a crash
$ python -m app.cli.kb embedding-space cancel --space 2
$ python -m app.cli.kb embedding-space status --space 2
```

Refusals print their reason and exit 1, for example: `refused: the migration to … is recorded as running; if that process is gone (a crash), restart the app or resume with force`.

API (all under `/api/kb/embedding-spaces`):

| Method and path | Purpose |
|---|---|
| `GET /` | Every space, the active one, rollback target, progress |
| `GET /{id}` | One space |
| `POST /migrate` `{provider, model?, dim?}` | Start building (202) |
| `POST /{id}/resume`, `/cancel` | Continue or stop |
| `POST /{id}/validate` | Run and store the checks |
| `POST /{id}/activate` | Switch (409 with a reason if refused) |
| `POST /rollback` | Switch back |
| `POST /{id}/purge` `{confirm?}` | Dry run without `confirm`; deletes with the exact key |

*Tested:* the whole API lifecycle in one test, including the 409 and 404 cases.

## 7. Validation, activation and rollback behaviour

**A failed validation blocks activation.** Tested for six kinds of damage, each of which fails exactly its own check: a missing vector, a vector of the wrong length, a wrong recorded dimension, a vector marked with another model, a stale hash, an orphaned vector. Also tested: a candidate that fell behind because a note arrived afterwards fails coverage until resumed.

**Activation.** Requires `ready` and a passing stored report. In one transaction: outgoing → `retired`, incoming → `active`, then the completeness re-check; any failure rolls everything back. A failed activation was tested to leave statuses, timestamps and search results unchanged. After a successful one, the previous space's vectors are byte-for-byte unchanged (tested), and new notes are embedded only into the new space.

**Rollback.** Swaps back, then embeds any passages written since into the restored space (tested: two notes written after activation were found after rollback). If catch-up fails, those documents are flagged `embedding_dirty` for the next scan. Rolling back twice rolls forward again. After the previous space is purged, rollback says there is nothing to return to.

**Concurrency.** Four threads, each with its own connection to a file database, searched continuously while one activation and six rollbacks ran. Every search returned the right note, never raised, and used a query vector and an index of the same space; both spaces were searched.

## 8. Files changed

All uncommitted, on `pre-cleanup-snapshot` (HEAD `5cb725c`). Phase 1 and Phase 2 changes are still uncommitted beside these and were preserved. Files marked † were created in Phase 2 and changed again here.

**Backend — new**
- `app/models/kb/embedding_space.py` — registry model and indexes
- `app/services/kb/embedding_migration.py` — start, job, resume, cancel, validate, activate, rollback, purge
- `app/routers/kb_embedding_spaces.py` — REST endpoints
- `tests/test_kb_embedding_migration.py` — 51 tests

**Backend — changed**
- `app/services/kb/embedding_space.py` † — rewritten around the registry (active space, `embed`, `probe`, labelling)
- `app/services/kb/embedder.py` — writes and reuses vectors in the active space; stats and legacy store sync
- `app/services/kb/vector_index.py` † — one cached index per space
- `app/services/kb/search.py` — query embedded in, and searched in, one space; per-model relevance floor
- `app/services/kb/neardup.py`, `related.py`, `auto_link.py`, `health.py` — read the active space
- `app/services/kb/integrity.py` † — checks relative to the active space; repair registers stray spaces instead of overwriting
- `app/services/kb/jobs.py` — runs `embed_migrate` jobs
- `app/services/embeddings.py` — named fastembed models, loaded once each
- `app/models/kb/embedding.py`, `app/models/kb/__init__.py`, `app/models/__init__.py` — index change, new model export
- `app/database.py` — index swap and registry table creation
- `app/cli/kb.py` † — `embedding-space` actions
- `app/config.py` — `KB_SEMANTIC_MIN_SCORE_MODEL`
- `main.py` — router registration
- `tests/test_kb_embedding_space.py` † — rewritten for the active-space model (24 tests)

**Frontend — new**
- `src/components/kb/EmbeddingSpacesCard.tsx` — the "Embedding model" card
- `src/test/embeddingSpacesCard.test.tsx` — 14 tests

**Frontend — changed**
- `src/pages/KbInsights.tsx` — mounts the card
- `src/services/api/endpoints/index.ts`, `src/services/api/types/kb.ts` — endpoints and types

**Documentation:** this file only. No other documentation file was created or edited by this phase.

**Found, not caused by this phase:** at the end of Phase 3, `git status` showed ten tracked files deleted from the working tree: `SIDEBAR.md`, `Cortex_Workflows_and_Product_Spec.md`, and under `docs/`: `CORTEX_AUDIT_REPORT.md`, `CORTEX_REPAIR_CHECKLIST.md`, `DASHBOARD_AUDIT_REPORT.md`, `SECURITY.md`, `WORKFLOW_DEFECTS_99_DYNAMIC_AUDIT.md`, `architecture-notes.md`, `architecture-review-findings.md`, `code-audit-report.md`. They were not deleted at the end of Phase 2, and I did not delete them; the `docs/` directory was last modified at 22:16 on 2026-11-11. I do not know whether it was intentional, so they were left as found. All ten are in the Phase 1 snapshot commit `5cb725c`; `git restore <path>` brings any of them back. Committing without checking this would record the deletions.

## 9. Tests executed and exact results

**Backend, full suite, final tree:** `cd backend && .venv/bin/python -m pytest tests -q` → **1,798 passed, 1 skipped, 0 failed** in 7 min 23 s (6 tests are deselected by the project's own configuration). Phase 2 ended at 1,751 passed; Phase 1 at 1,698. The skipped test was already skipped before this phase. `test_kb_observability::test_report_aggregates`, the time-of-day test, passed this time; it is not fixed and can fail again near local midnight.

**Frontend (final tree):** `tsc -b` clean; `oxlint` on the changed files clean; `vitest run`: 41 files, 201 tests, **180 passed, 21 failed**. The 21 failures are the same ones, in the same seven files (analytics, browse, fitness hub, grades, habit tracker, today, unit), that failed at the Phase 1 commit; none are in Second Brain code.

**New backend tests, by requested scenario** (all in `tests/test_kb_embedding_migration.py` unless noted):

| # | Scenario | Tests |
|---|---|---|
| 1 | Model A → Model B | hash 384 → hash 256 (`TestSideBySide`); real `BAAI/bge-small-en-v1.5` → `sentence-transformers/all-MiniLM-L6-v2` (`TestRealModels`) |
| 2 | Two spaces at once | `TestSideBySide`; the real-model test asserts the first model's rows are unchanged and the second's differ |
| 3 | Interrupted migration and resume | `test_a_job_cut_off_by_a_restart_…`, `test_a_job_left_running_by_a_crash_…` |
| 4 | Partial embedding failures | `test_a_chunk_that_cannot_be_embedded_…`, `test_when_the_model_is_unavailable_…`, `TestModelUnavailable` |
| 5 | Duplicate prevention | database refuses a second vector per chunk and space; running the job again adds nothing |
| 6–8 | Notes created, edited, deleted during migration | `TestNotesChangeDuringMigration` |
| 9 | Validation failures | six parametrized kinds of damage, plus a candidate that fell behind |
| 10–11 | Activation, atomic switching | `TestActivation`, including a failed activation that changes nothing |
| 12 | Concurrent searches during activation | `TestConcurrentSearch` |
| 13 | Rollback | catch-up, roll forward, refusal without a previous space |
| 14–15 | Cleanup, protection of the active space | `TestPurge` (exact key, dry run, interrupted purge, failed candidate, stray spaces) |
| 16 | Single-model compatibility | `TestSingleSpace` and every pre-existing Second Brain test |
| 17 | Restart during migration | startup recovery in a test; real `kill -9` below |
| — | Every vector reader follows the active space | `test_every_vector_dependent_feature_follows_the_active_space` (hybrid search, Tutor, RAG, related notes, auto-link; the spaces differ in dimension, so a wrong read would fail outright) |
| — | Relevance floor, schema upgrade | `TestRelevanceFloor`, `TestSchemaUpgrade` |

**Real models.** `TestRealModels` (3 tests) uses two genuinely different sentence models of the same dimension and ran, not skipped. It checks the two models give unrelated coordinates for the same sentence, that migrate → validate → activate → note written → rollback works, and that a query is never scored against the other model's vectors (one index of the active model's vectors although twice as many 384-dimensional vectors are stored). The other migration tests use the deterministic hash embedder at two dimensions; none relabel rows to imitate another model, apart from `test_kb_embedding_space.py`, which tests the labelling rules for vectors written before spaces were recorded.

**Manual runs on scratch copies of the live database** (copies in `/tmp/claude-1000/-mnt-DataSSD-projects-cortex-productivity-app/c68879c3-d1d7-46cb-95b7-186946687a7d/scratchpad/phase3/`), with the real models:
- `migrate` upgraded the schema; `embedding-space start` built 5,772 vectors for MiniLM in about 25 s; validation passed 8 of 8.
- A real `kill -9` of the CLI process during a build left 512 of 5,772 vectors and a job reading "running". `resume` was refused without `--force`; with it, a new job finished the remaining 5,260, the old job was closed as interrupted, validation passed, and there were exactly 5,772 vectors per space with 5,772 distinct chunks in each (no duplicates).

**Failures seen and fixed during the phase** (stated for honesty):
- A full run showed 3 failures. Two were a regression of mine: the schema upgrade assumed `kb_embeddings` always has `chunk_id` and `space`. Fixed, and three upgrade tests added. The third is the known time-of-day test `test_kb_observability::test_report_aggregates`, which compares a local date with UTC and was not touched.
- Activating the second real model on the 1,572-note copy returned no semantic results for a paraphrased query: the relevance-floor defect in section 3. Found by the browser run, fixed, re-run.

## 10. Browser verification

Headless Chromium at 1440×900, driven over the DevTools protocol, against an isolated backend (port 8011) and dev server (port 5183) on a scratch copy of the live database; the real server thread pool ran the build. **28 of 28 checks passed** on the final run. Before it, I checked that nothing else was using these ports or the test database.

- The card names the model search uses (`BAAI/bge-small-en-v1.5 (384 dimensions, 5,772 vectors)`).
- A finished build shows as "Building" with a Check button and no switch button; after Check it shows "all 8 checks passed", "Ready", and a Switch button.
- Switching asks for confirmation that says the current model's vectors are kept; the feedback says the previous model is kept and can be switched back to; the summary line changes; semantic search returns 20 hits in the new space.
- No delete button on the model in use; "Switch back to this model" appears once, on the previous model only. Rolling back reports how many passages were added to it.
- Deleting vectors needs the exact key typed: the button is disabled when empty or wrong and enabled on the exact key. After deleting, documents, chunks, active vectors and edges are unchanged (1,572, 5,772, 5,772, 23,358 before and after).
- Starting a build from the card with the real model showed a progress bar rising 0 → 93% in 16 steps, the model in use unchanged throughout, and "Start building" disabled while a candidate exists.
- A refused request returned 409 with `unknown provider 'nope' (use 'fastembed' or 'hash')`.
- The Knowledge Base page still lists documents with the URL filter and returns hybrid search results; the integrity card is still present; no console errors or uncaught exceptions.

I looked at one screenshot of the card (title, summary line, "IN USE" and "READY" rows, legible at that width). The script to capture a second screenshot of the whole card broke and I did not repeat it, so the layout of the build-progress and delete-confirmation states was checked through the page's text and controls, not by eye.

## 11. Live database and backup status

- **Live database `backend/student_os.db`: not modified by this phase.** Last modified 2026-11-11 15:23:47 (the Phase 1 repair). Opened read-only only. It still has no `space` column, no `kb_embedding_spaces` table, and its original unique index on `chunk_id`; 5,772 vectors and 1,572 documents. All migration experiments used copies.
- **Phase 1 backup `backend/student_os.db.bak_pre_integrity_repair_20261111`: not touched** (last modified 2026-11-11 15:19:13).
- **What will happen on the next start of the app on the live database:** the registry table is created and the index swap runs; no vector is changed. The first ingestion or search creates the registry row for the existing `fastembed:BAAI/bge-small-en-v1.5:384` space. This sequence was run on a copy, not on the live file.
- **To migrate the live database later** (not done): back up `student_os.db` first and stop the app; run `python -m app.cli.kb migrate`; `embedding-space start --provider fastembed --model <name>`; `validate`; `activate`; keep the old space until satisfied; `purge` only then.

## 12. Known limitations and unverified scenarios

**Not measured: retrieval quality.** Validation proves a candidate is complete, consistent and searchable. It does not show that a new model answers questions better or worse. The only score comparison made is the four-query table in section 3, which shows why a floor cannot be shared, not which model is better.

**Relevance floor for new models.** Only `BAAI/bge-small-en-v1.5` has a measured floor. After a switch to another model, off-topic questions return their nearest passages until a floor is measured on a labelled set of questions and both settings are updated.

**Behaviour change to be aware of.** If the active model cannot load, notes stay `embedding_dirty` and semantic search returns nothing (keyword search continues), instead of silently using fallback vectors.

**Unverified or partly verified:**
- Restart of the real server during a build. Recovery was tested by calling the startup routine in a test and by killing a CLI process; the server was not killed and restarted mid-build.
- Activation from the CLI while the server is running (cross-process). The server re-reads the active space from the database on every search, and the concurrency test uses separate connections, but two processes were not run together.
- Concurrency was tested with four threads on a file database in one process, not under production load. It shows consistent results, not that no interleaving can go wrong.
- A search already in flight when a retired space is purged is not specifically handled; a search that began just before a switch finishes on the old space, which is still present until purged.
- Two users migrating independently: the registry is per user, but only one user was used in migration tests.
- Providers other than local models. Documents are embedded locally, so only `fastembed` models and the `hash` embedder can be targets; API-hosted embedding models are refused with a message.
- The 50-passage validation sample and 98% threshold are my choices, not tuned.
- One migration at a time; there is no queueing or scheduling.
- A passage that fails individually fails the space (resumable), rather than being skipped.
- Visual layout was not reviewed beyond one screenshot (section 10).

**Documentation:** the roadmap, decision 0007 and the Phase 2 notes and report still describe side-by-side reindexing as not built. They were not edited because this phase's brief allows only this file.

## 13. Remaining work and recommended next steps

1. **Measure a relevance floor for the model you intend to use**, from a labelled set of questions, before switching the live vault. This is the one step that decides whether a switch is safe in practice.
2. **Compare the candidate with the active model on those same questions** before activating, if the goal is better retrieval. The validation step cannot answer that.
3. **Back up the live database and run the migration on it** following section 11, keeping the old space until the new one has been used for a while.
4. **Commit.** Phases 1 to 3 are uncommitted together; Phase 3 shares files with Phase 2 (`embedding_space.py`, `integrity.py`, `vector_index.py`, `cli/kb.py`), so they are best committed in order.
5. **Update the roadmap and decision 0007**, and decide whether the floor and per-space calibration should be stored on the registry row.
6. **Exercise a real server restart and a CLI activation against a running server** in a disposable environment.
7. **Carried over:** the time-of-day test, the 21 unrelated frontend failures, paging the document list, and the Phase 1 items (truncation flag, schema version, streamed uploads).
