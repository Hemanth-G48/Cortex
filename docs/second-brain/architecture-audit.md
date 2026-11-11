# Second Brain — Architecture Audit

Audit date: 2026-11-11. Branch audited: `pre-cleanup-snapshot` (`8cf6b2e`).

Everything here was read from the source or measured. Database figures come from read-only queries (`sqlite3 "file:student_os.db?mode=ro"`) against the live database `backend/student_os.db`; nothing in it was modified. Where a finding is a design weakness rather than an observed defect, it says so.

Related: [target architecture](./target-architecture.md) · [implementation roadmap](./implementation-roadmap.md) · [decisions](./decisions/)

## 1. Summary

The Second Brain is large (about 31,000 lines of services, 54 routers, 53 models) and its core path is better built than its size suggests: retrieval goes through one class, ingestion is hash-based and idempotent, tests are hermetic. The serious problems are not structural. They are **data-integrity defects in the index**, most of them invisible from the UI:

- **35% of the stored embeddings are wrong.** 1,999 of 5,764 vectors, across 627 of 1,572 notes, belong to different text than the chunk they are attached to.
- **Edited notes drop out of semantic search permanently**, because a content change deletes the note's vectors and nothing schedules new ones.
- **The knowledge graph holds 345,884 duplicate-edges** for 1,572 documents, almost all derived from the wrong vectors above.
- **AI answers are grounded on 24-word fragments**, or on empty text, instead of the retrieved chunk.

None of these needs a rewrite. Each has a contained fix, and the first three need a one-time repair of existing data.

## 2. Current implementation

### 2.1 Inventory

| Layer | Location | Size |
|---|---|---|
| Routers | `backend/app/routers/kb_*.py`, `vault.py`, `braindumps.py` | 54 files, ~7,050 lines |
| Services | `backend/app/services/kb/` | 111 modules, ~31,200 lines |
| Shared services | `backend/app/services/{embeddings,vector_store*,text_extractor,ingestion,ai_client,ai_providers}.py` | — |
| Models | `backend/app/models/kb/` | 53 files, ~2,360 lines |
| Schemas | `backend/app/schemas/kb.py` | 1 file, 442 lines |
| CLI | `backend/app/cli/kb.py` | reindex, backfill, stats, rebuild-fts, eval |
| Tests | `backend/tests/test_kb_*.py` and related | 105 files |
| Frontend pages | `KnowledgeBase.tsx` (1,530 lines), `KbInsights.tsx`, `KnowledgeGraph.tsx`, `VaultSearch.tsx`, `VaultDashboard.tsx` | — |
| Frontend components | `frontend/src/components/kb/` | 17 files |
| Frontend API | `frontend/src/services/api/endpoints/`, `types/kb.ts` (852 lines) | — |

### 2.2 Core data model

| Table | Role | Notes |
|---|---|---|
| `kb_sources` | A watched folder (vault root) | Holds scan counters and a `duplicate_map_json` of known duplicate paths |
| `kb_documents` | One row per file | Single-row aggregate: identity, extracted text, metadata, processing flags. Unique on `(user_id, content_hash)` |
| `kb_chunks` | Heading-aware chunks with char offsets | FTS5 table `kb_fts` kept in sync by triggers |
| `kb_embeddings` | One vector per chunk, JSON-encoded | `content_hash` of the chunk text is the cache key |
| `kb_versions` | Content snapshots, capped at `KB_MAX_VERSIONS` | Large snapshots spill to disk |
| `kb_edges` | Graph edges, document→document or document→concept | Relations: WIKILINK, BACKLINK, MENTIONS, RELATED, SHARES_CONCEPT, DUPLICATE_OF, … |
| `kb_concepts` | Canonical concepts with aliases | Unique on `(user_id, canonical_name)` |
| `kb_jobs` | Scan / ingest / reindex job state | Statuses: queued, running, done, failed, interrupted |

Schema changes are applied at startup by `Base.metadata.create_all` plus a hand-written `COLUMN_MIGRATIONS` table in `app/database.py`. There is no migration tool and no schema version.

### 2.3 Dependency map

```mermaid
flowchart TD
    subgraph Triggers
        W["watcher.py<br/>watchdog observer or 30 s poll"]
        RS["routers: kb_sources (scan)<br/>kb_documents (upload)<br/>kb_reindex (reindex/backfill)"]
        ST["main.py lifespan<br/>resume_interrupted_jobs"]
    end

    subgraph Ingestion
        J["jobs.py<br/>ThreadPoolExecutor(2)"]
        SC["scanner.py<br/>walk · stat fast-path · SHA-256 ·<br/>dedupe · move detection"]
        P["pipeline.py<br/>extract → OCR → snapshot → chunk<br/>→ post-ingest hooks"]
        TX["text_extractor.py · ocr.py<br/>markdown_parser.py · chunker.py"]
    end

    subgraph Indexing
        RX["reindex.py<br/>dirty-flag coordinator"]
        EM["embedder.py → embeddings.py<br/>fastembed (local) · provider · hash"]
        TG["tagger.py · concepts.py<br/>(LLM optional)"]
        GR["graph.py · related.py · neardup.py"]
    end

    subgraph Storage
        DB[("SQLite<br/>kb_documents · kb_chunks · kb_embeddings<br/>kb_edges · kb_concepts · kb_fts")]
        FS[("Vault folder<br/>uploads/ · kb_snapshots/")]
        VS["vector_store.py<br/>in-memory / file index"]
    end

    subgraph Retrieval
        S["search.py KbSearcher<br/>keyword · semantic · hybrid (RRF)"]
        FT["fts.py (FTS5)"]
        Q["query.py expansion"]
    end

    subgraph Consumers
        C1["tutor.py · explain.py · rag.py → research.py"]
        C2["assignment_intel.py · mission_tasks.py<br/>sessions.py · eval_harness.py"]
        C3["kb_search router → VaultSearch / KnowledgeBase UI"]
        C4["course_derivation.py (Academics)"]
    end

    W --> SC
    RS --> J
    ST --> J
    J --> SC --> P --> TX
    J --> RX
    P --> DB
    SC --> FS
    RX --> EM --> DB
    RX --> TG --> DB
    RX --> GR --> DB
    RX -. "sync_index (no reader)" .-> VS
    S --> FT --> DB
    S --> DB
    Q --> S
    C1 --> S
    C2 --> S
    C3 --> S
    J --> C4
    W --> C4
```

Points the diagram makes that the code confirms:

- **Retrieval is centralized.** Every consumer found (`tutor`, `explain`, `rag`, `assignment_intel`, `mission_tasks`, `sessions`, `eval_harness`, the search router) goes through `KbSearcher`. No feature runs its own vector search.
- **Embedding is not part of ingestion.** `scanner` and `pipeline` stop at chunks. Vectors are produced only by `reindex`, which runs only when a user or the CLI asks for it.
- **The vector store is written but never read.** `sync_index` rebuilds `vector_store.get_store()` after each reindex; `semantic_search` reads `kb_embeddings` directly. The only importer of `get_store` in the KB code is `embedder.py`.
- **Academics depends on the Second Brain through one seam**: `course_derivation.derive_courses_from_tags`, called after jobs and watcher scans.

### 2.4 Live data snapshot

| Measure | Value |
|---|---|
| Documents | 1,572 (1,570 Markdown, 2 PDF); 1,567 `unchanged`, 2 `failed`, 3 `draft` |
| Chunks / embeddings | 5,772 / 5,765, all `fastembed`, dim 384 |
| Edges | 377,193 total, of which 345,884 `DUPLICATE_OF` |
| Concepts | 10,661 |
| Database size | 173 MB (`kb_embeddings` 33 MB, `kb_edges` 18 MB plus ~18 MB of its indexes) |
| Vault root | `/home/hemanth/productivity_app/second_brain/notes` (outside this repository) |

## 3. Findings

Priorities: **Critical** = wrong or lost data now; **High** = wrong results or unbounded cost in normal use; **Medium** = fragility or missing capability; **Low** = cleanup.

### Critical

#### C1 — A third of the stored embeddings belong to other text

- **Where:** data in `kb_embeddings`; no check in `services/kb/health.py` or anywhere else.
- **Existing behaviour:** each embedding row stores `content_hash`, the SHA-256 of the chunk text it was computed from. Recomputing that hash for every chunk in the live database: **1,999 of 5,764 rows do not match their chunk.** They carry one of only three vectors (shared by 667, 666 and 666 chunks), all stamped `2026-08-08 19:41:57` — 22 seconds *before* the oldest current document was created. They are leftovers from deleted documents whose chunk ids SQLite later reused.
- **Why it is a problem:** 627 notes (40% of the vault) are ranked in semantic and hybrid search by a vector for unrelated text ("Traditional Firewall", "Network Security Devices", an LLM overview). The cause was fixed in code (`models/kb/chunk.py` now cascades embeddings; `pipeline.re_chunk` deletes them), but the existing rows were never repaired, and they never will be: the embedder only looks at documents flagged `embedding_dirty`, and no document is flagged.
- **Impact:** search, related notes, AI tutor grounding and duplicate detection are all computed from wrong vectors for these notes.
- **Recommendation:** add an index-integrity audit that recomputes the hash comparison, plus an explicit repair that flags affected documents for re-embedding. Run the repair once on the live database.

#### C2 — Editing a note removes it from semantic search for good

- **Where:** `services/kb/scanner.py` (`doc.status = "changed"`), `services/kb/pipeline.py` `re_chunk` and `ingest_document`.
- **Existing behaviour:** when a file changes, `re_chunk` deletes the note's chunks and their embeddings and writes new chunks. Nothing sets `embedding_dirty`, `graph_dirty` or `tags_dirty`. The only code that sets `embedding_dirty = True` is `auto_subject_detect.py:346` and the explicit backfill.
- **Why it is a problem:** the reindex coordinator selects on those flags, so the note has no vectors and is never selected to get new ones. Its graph edges and tags also stay as they were before the edit.
- **Impact:** observed in the live database — documents 3199, 4672 and 4691 have chunks, zero embeddings and `embedding_dirty = 0`, last updated 2026-08-12. The number grows with every edit.
- **Recommendation:** mark all three flags dirty whenever content is re-extracted.

#### C3 — New and uploaded documents are not embedded by ingestion

- **Where:** `scanner.scan_and_ingest`, `routers/kb_documents.py` `upload_document`, `watcher._poll_once`.
- **Existing behaviour:** ingestion ends at chunking. The embedding stage runs only inside a reindex job (`routers/kb_reindex.py`, `POST /documents/{id}/reindex`, or the CLI).
- **Why it is a problem:** a note dropped into the vault is found by keyword search within 30 seconds but is absent from semantic search, related notes and the tutor's semantic leg until someone presses Reindex. Nothing in the UI says so.
- **Impact:** "offline semantic search over all your material" is true only after a manual step.
- **Recommendation:** run the local embedding stage directly after ingest. It needs no network and no LLM. Leave tagging and concept extraction (which may call an LLM) in the reindex job.

### High

#### H1 — 345,884 duplicate-edges, almost all false

- **Where:** `services/kb/neardup.py` `scan_duplicates`; `services/kb/__init__.py` `KbService.record_duplicate`.
- **Existing behaviour:** two separate defects.
  1. *False pairs.* 172,938 `DUPLICATE_OF` pairs link 673 documents; 172,914 of them have weight exactly `1.0`. They are the direct product of C1: hundreds of unrelated notes share an identical wrong vector, so every pair among them looks like a perfect duplicate.
  2. *Self-loop multiplication.* `scan_duplicates` calls `record_duplicate` once per pair to bump a counter edge on the canonical document. `record_duplicate` queries for the existing edge first, but the session runs with `autoflush=False`, so an edge added a moment earlier in the same transaction is invisible and a new row is inserted each time. Result: 172,946 self-loop rows for 651 documents (up to 625 rows on one document).
- **Why it is a problem:** the duplicates screen lists 172,938 pairs, of which a few dozen are real. The table and its indexes take about 36 MB.
- **Impact:** the duplicate-review feature is unusable and near-duplicate exclusion in retrieval is working from noise.
- **Recommendation:** flush before the lookup in `record_duplicate`; in the repair, delete `auto` duplicate edges that touch a document whose vectors were invalid and collapse duplicate self-loops, then let the next near-duplicate scan rebuild from correct vectors.

#### H2 — Dangling graph edges

- **Where:** `scanner.py` (`db.delete(doc)` in the changed-file dedupe path); `app/database.py` (no `PRAGMA foreign_keys`).
- **Existing behaviour:** SQLite does not enforce the foreign keys declared on `kb_edges`, and `KbDocument` has no ORM cascade to edges. The two API delete paths remove edges by hand; the scanner's delete does not.
- **Why it is a problem:** 8,640 edges reference a source document that no longer exists and 4,951 reference a missing target.
- **Impact:** graph queries and neighbor lookups carry dead rows; counts are inflated.
- **Recommendation:** one shared delete helper used by every path, plus cleanup of existing dangling rows in the repair.

#### H3 — AI answers are grounded on fragments, not chunks

- **Where:** `search.py` `semantic_search` and `KbSearcher.search`; `fts.py:101`; `tutor.py` `context_blocks`; `rag.py` `_blocks`; `explain.py` `_build_context`.
- **Existing behaviour:** a search item's only text is `snippet`. For keyword hits it is FTS5's `snippet(kb_fts, 0, '<mark>', '</mark>', ' … ', 24)` — at most 24 tokens with HTML highlight tags. For semantic-only hits it is an empty string. All three context builders pass `snippet` to the LLM.
- **Why it is a problem:** the tutor, the explainer and the research pipeline ask the model to answer from a 24-word excerpt containing `<mark>` tags, or from a source path with no text at all. The 1,200-character chunk that was retrieved is never sent.
- **Impact:** grounded answers are far weaker than the retrieval supports; semantic results in the search UI show no preview.
- **Recommendation:** resolve chunk content alongside the hit, use it for LLM context, and derive a plain-text preview for semantic hits.

#### H4 — The RAG pipeline crashes when an LLM is available, and its citation check cannot match

- **Where:** `services/kb/rag.py`.
- **Existing behaviour:**
  - `_llm_rerank` builds its prompt with `for i, item in enumerate(items, start=1)` and then calls `i.get('chunk_id')` on the integer. With an LLM configured and budget available this raises `AttributeError`; `rerank` is not wrapped, so `run_pipeline` — documented as "never raises" — fails.
  - `verify_citations` extracts `[n]` markers, which are block numbers 1..N from `_blocks`, and looks them up as chunk ids. They never match except by coincidence, so `citations` is empty or wrong.
  - `retrieve` runs keyword and semantic retrieval and fusion, discards the result, then calls `searcher.search` to do it all again.
- **Impact:** the research feature (`research.py`, the only caller) fails with an LLM on and reports no citations with it off; every call pays for retrieval twice.
- **Recommendation:** fix the loop variable, map block numbers to items by position, remove the discarded retrieval.

#### H5 — Deleted notes stay in search results

- **Where:** `scanner.py` (sets `status = "deleted"`), `search.py` `_resolve_chunks`.
- **Existing behaviour:** a file removed from the vault keeps its row, chunks, vectors and FTS entries, which is a sound choice (the file may come back). But no retrieval path filters on status.
- **Impact:** search, the tutor and related-note features return content from files that no longer exist.
- **Recommendation:** exclude `deleted` documents when resolving hits.

#### H6 — The folder watcher starts a full scan per filesystem event

- **Where:** `services/kb/watcher.py` `_start_watchdog`.
- **Existing behaviour:** `_Handler.on_any_event` starts a new thread running `_poll_once` — a scan of every source — for every event. There is no debounce, no lock, and no filter, so events under `.obsidian/` (which Obsidian rewrites constantly) count. Observers are registered once at startup; when watchdog starts successfully the polling loop is not started at all.
- **Why it is a problem:** saving one note produces several events and therefore several concurrent scans writing the same rows. A source added after startup is never watched until the backend restarts.
- **Impact:** wasted I/O, "database is locked" retries, and a risk of unique-index conflicts between racing scans. `watchdog` 4.0.1 is installed, so this is the active path.
- **Recommendation:** coalesce events into a single pending-scan flag served by one worker, ignore noise directories, and keep a slow poll running as a safety net.

#### H7 — Failed documents are re-processed every 30 seconds, and the reason is discarded

- **Where:** `scanner.scan_and_ingest` (`status.in_(["new", "changed", "failed"])`), `pipeline.ingest_document`.
- **Existing behaviour:** every scan re-ingests every failed document, including on watcher polls. The failure reason is returned in a dict and never stored.
- **Impact:** the two failed documents in the live database (`2026-01-16.md`, `Theory of Computation/ToC.pdf`) are re-extracted on every poll, indefinitely. The UI can show that a document failed but not why.
- **Recommendation:** store the reason on the document; have the watcher retry a failed document only when its file changes, and keep the retry for explicit scans.

#### H8 — Semantic search decodes the whole index on every query and one bad row disables it

- **Where:** `search.py` `semantic_search`.
- **Existing behaviour:** every query selects all of the user's embedding rows and `json.loads` each vector: 33.9 MB and about 210 ms of fetch and decode on this vault before any similarity is computed. `rag.retrieve` does it twice per call, and the tutor's progressive fallback can do it several times per message.
  - If any row's dimension differs from the query's, the function returns `[]` — semantic search is off for the whole vault.
  - If a row fails to decode, it is skipped in `chunk_ids` but still occupies a matrix row, so every later index points at the wrong chunk.
- **Impact:** latency scales with vault size on the hottest path; one malformed row silently degrades or corrupts all results.
- **Recommendation:** an in-process matrix cache keyed by a cheap signature of `kb_embeddings`, built once and invalidated on change, that skips bad rows individually.

### Medium

| ID | Where | Finding | Recommendation |
|---|---|---|---|
| **M1** | `jobs.py` `sync_mode` | Jobs run inline when `AI_ENABLED=false`. A user who turns the LLM off — the local-only configuration — gets scans and reindexes executed inside the HTTP request and startup blocked by job recovery. | Run inline only under tests or an explicit setting. |
| **M2** | `embedder.sync_index`, `vector_store*.py` | The vector store is rebuilt after every reindex and read by nothing. `synced_vectors` in job summaries suggests an index that does not serve queries. | Replace with the cache from H8; retire the unused backends. |
| **M3** | `embeddings.py`, `embedder.py` | Vector provenance is weak. `row.dim` records the configured dimension, not the vector's. The model marker is the literal `fastembed`, so switching `EMBEDDINGS_LOCAL_MODEL` to another 384-dimension model mixes two vector spaces with nothing to detect it. Provider vectors are truncated or zero-padded to fit. Indexing passes `force_local=True` but `query_embed` does not, so with `EMBEDDINGS_BACKEND=auto` queries and documents can come from different models. | Embed queries the same way as documents; record the real model name and dimension; treat a model change as a reindex trigger. |
| **M4** | `schemas/kb.py` `KbSearchRequest` | Search accepts only query, mode and paging. No filter by folder, subject, type or tag. | Optional filters applied when resolving hits. |
| **M5** | `services/ingestion.py` `MAX_EXTRACTED_CHARS = 60_000` | Extracted text is cut at 60,000 characters with no flag. In the live database a 3.2 MB PDF (`injectagent.pdf`) is indexed only up to that point. | Record truncation on the document and show it; raise the cap deliberately. |
| **M6** | `app/database.py` | Migrations are an append-only dict of `ALTER TABLE ADD COLUMN` plus bespoke table rebuilds. No version, no downgrade. | Keep for additive columns; record a schema version; adopt a tool before the next non-additive change. |
| **M7** | `routers/kb_documents.py` `upload_document` | The file is written to disk before the duplicate check, so every duplicate upload leaves an orphan file. The whole upload is read into memory before the size check. | Hash before writing; stream with a size limit. |
| **M8** | `tutor.py`, `rag.py`, `explain.py` | Three separate context builders with the same shape. | One shared builder (done as part of H3). |
| **M9** | `frontend/src/pages/KnowledgeBase.tsx` | 1,530 lines and about 40 `useState` hooks in one component. While any job is active it reloads sources, documents, jobs and stats every 1.5 s. | Split by concern; poll only the job endpoint. |
| **M10** | `scanner.py` | Each file is read fully into memory to hash it. | Hash in blocks. |

### Low

| ID | Where | Finding |
|---|---|---|
| **L1** | `scanner.py` | `canonical.id in seen_hashes.values()` compares an integer with `KbDocument` objects and is always false. The following branches happen to produce the intended result. |
| **L2** | `services/kb/` | 111 modules in one flat package; `KbService` in `__init__.py` is a grab-bag of unrelated helpers. |
| **L3** | `routers/kb_search.py` | `if len(raw) < 1` after an emptiness check is unreachable. |
| **L4** | `models/kb/embedding.py` | Column defaults `text-embedding-3-small` / 1536 describe a provider that is not the configured backend. |
| **L5** | repository | Three `second_brain/` directories (repo root, `backend/`, and the live vault outside the repo). Only the external one is a registered source. It lives inside a second, older checkout of the project at `/home/hemanth/productivity_app` (branch `main`, last commit August), so the active database in this repository indexes notes kept in the other copy. |

## 4. Answers to the audit questions

### A. Ingestion

| Question | Answer |
|---|---|
| Modular? | Partly. Extraction, parsing, chunking are separate modules behind `pipeline.ingest_document`. Embedding and indexing are a separate job, not a stage (C3). |
| Large documents? | Chunking handles them; extraction silently truncates at 60,000 characters (M5). |
| Jobs persistent across restarts? | Yes. `kb_jobs` rows survive; `resume_interrupted_jobs` re-dispatches queued and interrupted jobs at startup. Scans and ingests are idempotent, so replay is safe. |
| Retries and recovery? | Failed documents are retried on every scan with no backoff and no stored reason (H7). |
| Duplicate ingestion prevented? | Yes, by SHA-256 of file bytes with a unique index. |
| Modified files detected? | Yes, by stat fast-path then hash. But modification does not trigger re-embedding (C2). |
| Reprocess one document? | Yes, `POST /api/kb/documents/{id}/reindex`. |
| Partial failures safe? | Per-document failures are isolated. Post-ingest hooks are best-effort. |

### B. Documents and metadata

| Question | Answer |
|---|---|
| Stable identity? | Yes. The row id survives edits and, via move detection, renames. |
| Versions tracked? | Yes, `kb_versions`, capped, snapshot on content change. |
| File hashes? | Yes. |
| Metadata normalized? | Mixed. Tags and concepts are tables; frontmatter, outline and wikilinks are JSON columns on the document. |
| Tags, subjects, domains, folders consistent? | Not assessed in depth; each has its own model and service. Deferred. |
| Originals preserved? | Yes. The vault is read-only to ingestion; uploads are copied. |
| Deleted or moved files reconciled? | Moves yes. Deletes are marked but remain searchable (H5). |

### C. Embedding and retrieval

| Question | Answer |
|---|---|
| Embedding independent of LLM? | Yes. `force_local=True` routes indexing through fastembed. |
| Model configurable? | Yes (`EMBEDDINGS_LOCAL_MODEL`), guarded by a dimension check for known models. |
| Dimensions and model versions tracked? | Nominally; not reliably (M3). |
| Vector storage persistent? | Yes, `kb_embeddings` in SQLite is the source of truth. |
| Re-index strategy on model change? | Manual backfill only; nothing detects the change (M3). |
| Results relevant? | Not for 40% of the vault until C1 is repaired. |
| Metadata filtering? | No (M4). |
| Hybrid search worth introducing? | Already present: FTS5 plus cosine, fused with RRF. |
| Reranking needed? | A term-overlap reranker exists in `rag.py`; the LLM reranker is broken (H4). Not a priority until C1–C3 and H3 are fixed. |
| Citations preserved? | Hits carry document id, path, heading and char offsets. The citation verifier does not work (H4). |

### D. Knowledge graph

| Question | Answer |
|---|---|
| Concept extraction? | `concepts.py`: rule-based with an optional LLM pass under a daily budget. |
| Relationships? | `kb_edges` with a relation vocabulary, weight, provenance and review status. |
| Persisted? | Yes. |
| Duplicate concepts? | Canonical name plus aliases, unique per user. |
| Traceable to sources? | Every edge has a source document; concept mentions are document→concept edges. |
| Scales? | The duplicate pass is quadratic in near-identical documents (H1). Graph responses are capped at 200 nodes. |
| Incremental? | Designed to be, via `graph_dirty`; in practice the flag is never set again after the first pass (C2). |
| Visualizations from stored edges? | Yes, `build_graph` reads `kb_edges`. |

### E. AI and RAG

| Question | Answer |
|---|---|
| Shared retrieval? | Yes, all through `KbSearcher`. |
| Context construction centralized? | No, three copies (M8). |
| Chunks traceable? | Yes, by chunk id and path. |
| Prompt management? | Prompts in `services/prompts.py`; a `prompt_version` model exists. |
| Providers abstracted? | Yes, `ai_client` and `ai_providers`. |
| Local models without external APIs? | Yes for embeddings. Generation works with Ollama or LM Studio through the OpenAI-compatible endpoint. |
| Retrieval and generation failures independent? | Mostly: retrieval degrades to empty and generation to a deterministic fallback. The reranker crash (H4) is the exception. |

### F. Frontend

| Question | Answer |
|---|---|
| Modular components? | The components folder is; the main page is not (M9). |
| API calls centralized? | Yes. No KB page or component calls `fetch` directly. |
| State management consistent? | Local `useState` throughout, no shared store. |
| Loading and error states? | Present but uneven; ingestion failures show no reason (H7). |
| Progress visible? | Job list with counts, polled. |
| Search responsive? | Bounded by H8 on the backend. |
| Graph usable at scale? | Capped at 200 nodes server-side. |
| Duplication? | Not assessed in depth. Deferred to the frontend phase. |

## 5. What is sound and should be kept

- **Hermetic tests.** `tests/conftest.py` redirects the database and upload directory before the app is imported; the suite never touches real data.
- **One retrieval entry point.** `KbSearcher` is already the seam a shared knowledge platform needs.
- **Idempotent scanning** with a stat fast-path, content hashing, move detection and a persistent duplicate map.
- **SQLite as the source of truth for vectors.** At this scale (thousands of chunks) an exact cosine scan over a cached matrix is fast and needs no vector database.
- **Local-first embedding** with a deterministic hash fallback that keeps tests offline.
- **Path-traversal and LIKE-escape defenses** in the scanner and upload paths.
