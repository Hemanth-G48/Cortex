# Second Brain — Target Architecture

This is where the Second Brain should end up: a knowledge platform the rest of Cortex consumes through a small set of services, with an index that can be trusted. It builds on what exists. The stack does not change — FastAPI, SQLAlchemy, SQLite, fastembed, a Markdown vault on disk — and no microservices, vector database or queue broker are introduced.

Related: [audit](./architecture-audit.md) · [roadmap](./implementation-roadmap.md) · [decisions](./decisions/)

## 1. Principles

1. **The documents are the truth; everything else is derived.** Chunks, vectors, edges, tags and summaries can all be recomputed from the files. Derived data may be rebuilt freely. Documents are never deleted except by an explicit user action.
2. **Every derived row records what it was derived from.** A vector stores the hash of its chunk text. That is what makes drift detectable.
3. **One entry point per capability.** One way to ingest, one way to search, one way to build LLM context. Features compose these; they do not reimplement them.
4. **Local by default.** Ingestion, embedding and search work with no network and no LLM. LLM-backed stages are optional, budgeted and deferred.
5. **Failures are recorded, not swallowed.** A document that fails says why. A stage that fails leaves a flag so the next run retries it.

## 2. Layers

Dependencies point downward only. A layer may import from layers below it, never from one above.

```mermaid
flowchart TD
    subgraph L5["5 · Consumers (outside the Second Brain)"]
        direction LR
        A1[Academics<br/>course derivation, assignments]
        A2[AI Chat · Tutor UI]
        A3[Dashboards · Today]
    end

    subgraph L4["4 · Study tools and insight"]
        direction LR
        T1[tutor · explain · research]
        T2[flashcards · practice · quizzes]
        T3[mastery · gaps · recommendations · forecast]
    end

    subgraph L3["3 · Knowledge services (the platform API)"]
        direction LR
        R1["Retrieval<br/>KbSearcher"]
        R2["Grounding<br/>context blocks + citations"]
        R3["Graph<br/>neighbors · related · build_graph"]
        R4["Organization<br/>tags · folders · subjects"]
    end

    subgraph L2["2 · Indexing"]
        direction LR
        I1[Embedding]
        I2[Vector index]
        I3[FTS index]
        I4[Concepts · edges · near-duplicates]
        I5[Integrity audit / repair]
    end

    subgraph L1["1 · Ingestion"]
        direction LR
        G1[Watcher · scanner]
        G2[Extraction · OCR · Markdown parsing]
        G3[Chunking]
        G4[Jobs]
    end

    subgraph L0["0 · Storage"]
        direction LR
        S1[("SQLite")]
        S2[("Vault folder")]
        S3[("uploads/ · snapshots/")]
    end

    L5 --> L4
    L5 --> L3
    L4 --> L3
    L3 --> L2
    L2 --> L1
    L1 --> L0
    L2 --> L0
    L3 --> L0
```

Layer 3 is the contract. Anything outside the Second Brain that needs knowledge calls a layer-3 service. It does not query `kb_chunks` or `kb_embeddings` itself.

## 3. Component responsibilities

The mapping uses today's module names. No files move yet ([decision 0004](./decisions/0004-logical-boundaries-before-package-moves.md)); the "future package" column is where each group goes when they do.

| Boundary | Responsibility | Modules today | Future package |
|---|---|---|---|
| **Document storage** | The files themselves. The vault is read-only to the app except for explicit capture features; uploads are copied into `uploads/`. | vault folder, `routers/kb_documents.py` (upload), `daily_notes.py`, `braindump_draft.py` | `documents/` |
| **Document metadata** | Identity, hash, status, processing flags, failure reason, versions. | `models/kb/document.py`, `version.py`, `source.py`, `metadata/` | `documents/` |
| **Text extraction** | Bytes to text, per file type; OCR when needed. Reports truncation. | `services/text_extractor.py`, `ocr.py`, `markdown_parser.py` | `extraction/` |
| **Chunking** | Text to heading-aware chunks with character offsets. Pure function. | `chunker.py` | `chunking/` |
| **Ingestion** | Discover files, detect change, drive extract → chunk → embed for one document, record the outcome. | `watcher.py`, `scanner.py`, `pipeline.py`, `jobs.py` | `ingestion/` |
| **Embedding generation** | Text to vector with the local model. Same function for documents and queries. | `services/embeddings.py`, `embedder.py` | `embeddings/` |
| **Vector indexing** | Serve nearest-neighbor queries from the stored vectors. | `vector_index.py` (new) | `retrieval/` |
| **Retrieval** | Keyword, semantic and hybrid search with filters; resolves hits to documents; excludes deleted documents. | `search.py`, `fts.py`, `query.py`, `fusion.py` | `retrieval/` |
| **Grounding** | Turn hits into numbered LLM context and map an answer's citations back to chunks. | `grounding.py` (new); callers `tutor.py`, `rag.py`, `explain.py` | `retrieval/` |
| **Knowledge graph** | Concepts, edges, related notes, mind maps, duplicates. | `graph.py`, `concepts.py`, `related.py`, `neardup.py`, `auto_link.py`, `mindmap.py` | `knowledge_graph/` |
| **Organization** | Tags, folders, subjects, domains, categorization, triage. | `tagger.py`, `auto_categorize.py`, `subjects.py`, `domain_service.py`, `triage.py` | `organization/` |
| **Citations and research** | Reference registry, papers, source crawling. | `citations.py`, `citation_registry.py`, `arxiv.py`, `research.py`, `source_crawler.py` | `citations/`, `research/` |
| **AI orchestration** | Prompting, budgets, provider selection, logging of LLM calls. | `services/ai_client.py`, `ai_providers.py`, `prompts.py`, `budget.py`, `ai_log.py`, `rag.py` | `integrations/llm/` |
| **Study tools** | Tutor, flashcards, practice, quizzes, reflections, weekly review, mastery. | `tutor.py`, `flashcards.py`, `questions.py`, `mocks.py`, `reflections.py`, `weekly_review.py`, `mastery.py`, … | `study_tools/` |
| **Maintenance and observability** | Integrity audit and repair, health score, quality, backups, reindex coordination. | `integrity.py` (new), `health.py`, `health_audit.py`, `quality.py`, `backup.py`, `reindex.py` | `maintenance/` |

## 4. Data flow

### 4.1 Ingestion

```mermaid
sequenceDiagram
    participant FS as Vault folder
    participant W as Watcher
    participant SC as Scanner
    participant P as Pipeline
    participant E as Embedder
    participant DB as SQLite

    FS-->>W: file event (debounced) / slow poll
    W->>SC: scan source (one at a time)
    SC->>FS: stat each file
    alt stat unchanged
        SC-->>SC: skip, no read
    else new or changed
        SC->>FS: read and hash
        SC->>DB: upsert document (new / changed / moved / duplicate)
    end
    SC->>P: ingest new and changed documents
    P->>FS: extract text (OCR if needed)
    P->>DB: snapshot old version, replace chunks,<br/>mark embedding/graph/tags dirty
    Note over P,DB: on failure: status=failed, last_error=reason
    SC->>E: embed the documents just ingested
    E->>DB: write vectors, clear embedding_dirty
```

What changes from today:

- Content change marks the document dirty, and embedding follows ingest directly ([decision 0002](./decisions/0002-embedding-is-an-ingestion-stage.md)).
- The failure reason is stored on the document.
- The watcher runs one scan at a time and coalesces bursts of events. It retries a failed document only when its file changes.

### 4.2 Deferred indexing

The reindex job handles what ingestion defers: tags and concepts (optionally LLM-assisted), graph edges, shared-concept inference and the near-duplicate pass. It selects documents by dirty flag, each stage clears only its own flag on success, and a rerun after success does nothing.

### 4.3 Retrieval and grounding

```mermaid
flowchart LR
    Q[Query + optional filters] --> X[Query expansion]
    X --> K[Keyword leg<br/>FTS5]
    X --> V[Semantic leg<br/>cached vector matrix]
    K --> F[RRF fusion]
    V --> F
    F --> R["Resolve hits<br/>join documents · drop deleted ·<br/>apply filters · attach chunk text"]
    R --> UI[Search results<br/>snippet + source + heading]
    R --> G[Grounding<br/>numbered context blocks]
    G --> LLM[LLM, if configured]
    LLM --> C[Citation mapping<br/>block number → chunk]
    G --> FB[Deterministic fallback<br/>when no LLM]
```

- **One resolve step** attaches document metadata and chunk text, drops deleted documents and applies filters. Every consumer inherits those rules.
- **Grounding uses the chunk text**, not the display snippet. The snippet is for people; the model gets the passage.
- **Citations are positional.** The model cites `[n]`; `n` indexes the context blocks, each of which carries its chunk id and path.
- **Retrieval failure and generation failure are independent.** No hits yields an honest "not found". No LLM yields the retrieved passages with their sources.

## 5. Storage architecture

| Store | Contents | Rule |
|---|---|---|
| **Vault folder** | The user's Markdown, PDFs and attachments | Source of truth. Compatible with Obsidian. Ingestion never writes here. |
| **SQLite** | Document metadata, chunks, vectors, graph, jobs, everything derived | Single file. Vectors live here ([decision 0001](./decisions/0001-sqlite-vectors-with-in-process-index.md)). |
| **`uploads/`** | Uploaded files, large version snapshots | Referenced by path from SQLite. Included in backups. |
| **Process memory** | The normalized vector matrix | A cache of SQLite, rebuilt when the table's signature changes. Never authoritative. |

### Invariants

These are what the integrity audit checks. Each is a statement that must hold for the index to be trustworthy.

| # | Invariant | Checked as |
|---|---|---|
| I1 | A vector describes the current text of its chunk | `sha256(chunk.content) == embedding.content_hash` |
| I2 | Every vector has a chunk | no embedding without a matching chunk |
| I3 | Every chunk of a clean document has a vector | no vectorless chunk on a document with `embedding_dirty = false` |
| I4 | All vectors in the index share one dimension | one distinct vector length |
| I5 | Every edge's endpoints exist | source document, and target document or concept, present |
| I6 | A document has at most one duplicate-counter self-loop | no repeated `(doc, doc, DUPLICATE_OF)` |

### Schema changes

Additive columns continue to go through `COLUMN_MIGRATIONS` in `app/database.py`: nullable, with a default, safe to ignore if the code is rolled back. Anything non-additive (renames, type changes, table splits) waits for a real migration tool with downgrade scripts; that is roadmap work and is not needed by anything in this document.

## 6. AI and RAG architecture

| Concern | Design |
|---|---|
| **Embedding model** | Local fastembed model, configured by `EMBEDDINGS_LOCAL_MODEL`. Documents and queries are embedded by the same call path so they always share a vector space. |
| **Generation provider** | Any OpenAI-compatible endpoint through `ai_client` / `ai_providers`: Ollama or LM Studio locally, or a cloud provider. Optional. |
| **Retrieval** | `KbSearcher` only. Hybrid by default. |
| **Context** | `grounding.build_context` — numbered blocks of chunk text with source path and heading. One implementation shared by the tutor, the explainer and the research pipeline. |
| **Citations** | `grounding.map_citations` — positional mapping from `[n]` to chunk id, document id and path. |
| **Budgets** | Per-day caps on LLM generations and provider embeddings. Local work is exempt. |
| **Degradation** | No LLM: deterministic answer quoting the top passages. No hits: "not found". LLM error: fallback, never an exception to the caller. |
| **Reranking** | Term-overlap rerank always; LLM rerank only when configured and within budget, and its failure falls back to the term-overlap order. |

## 7. How the rest of Cortex uses it

| Consumer | Uses | Must not |
|---|---|---|
| Academics | `course_derivation` reading document tags and folders; `KbSearcher` for assignment context | Query `kb_chunks` or `kb_embeddings` directly |
| AI Chat | `KbSearcher` + `grounding` for vault-grounded answers | Build its own context format |
| Dashboards, Today | Stats, health and integrity summaries from layer-3 and maintenance services | Compute counts with raw SQL over KB tables |
| Brain Dump, Quick Capture | Write a file into the vault and let ingestion pick it up | Insert document rows directly |

The existing integration contract — `derive_courses_from_tags(db, user_id)` called after jobs and scans — is unchanged.

## 8. Out of scope

- Splitting `kb_documents` into separate tables. The single-row aggregate is a documented, deliberate choice and nothing here requires changing it.
- Approximate nearest-neighbor search or a vector database (see decision 0001 for when to revisit).
- Multi-user support. `user_id` scoping stays on every query but the app remains single-owner.
- Moving the 111 service modules into packages (decision 0004).
