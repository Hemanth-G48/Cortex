# Phase 4 report — MCP, backlinks, typed edges, retrieval quality

## 1. Executive summary

| Feature | Outcome |
|---|---|
| A. MCP server | **Implemented.** `backend/app/mcp_server.py`, stdio, 4 tools, reuses the existing search pipeline. |
| B. Typed graph edges | **Skipped — already exists.** `KbEdge.relation` + `RELATION_VOCAB` + graph relation filter UI. No schema change. |
| C. Backlinks panel | **Implemented.** `graph.backlinks()`, `backlinks` key on `GET /api/kb/documents/{id}/links`, "Linked from" section in the existing links panel. |
| D. Retrieval (Khoj-inspired) | **One technique retained:** cross-encoder rerank of the top 30 hybrid hits. MRR 0.581 → 0.727, R@10 0.860 → 0.913, +~135 ms. Evaluated on a **synthetic** golden set (see §7 caveats). |

Nothing was committed or pushed. No live database was written to.

## 2. Initial architecture findings

- Single-owner app: `current_user()` returns the first `users` row; all KB rows carry `user_id`.
- Search: `KbSearcher` (keyword FTS5 + semantic over the active embedding space, RRF fusion). Query expansion (`services/kb/query.py`, optional LLM rewrite) and graph fusion (`fusion.graph_expand`) **already existed**, but were wired inside the `POST /api/kb/search` route, so nothing outside HTTP could reuse them.
- `KbEdge` already has `relation`, `provenance`, `status`, `weight`, polymorphic targets. `WIKILINK` edges get a mirrored `BACKLINK` edge. `KbService.delete_document` removes touching edges.
- `KbEvalRun` + `eval_harness.py` exist, but the only golden set is a 3-query fixture tied to test chunk IDs. There is **no golden set for the real corpus**.
- No reranker existed anywhere. The `mcp` SDK (1.26.0) was installed but not in `requirements.txt`.

## 3. MCP implementation and configuration

**Design.** `app/mcp_server.py` is a thin adapter. Tool logic lives in `*_impl(db, user_id, …)` functions; `build_server()` wraps them with the official `mcp.server.fastmcp.FastMCP` (stdio). The search tool calls `services/kb/search.run_pipeline`, which I extracted from the HTTP route so the route and MCP share one implementation (expansion → hybrid search → rerank → optional graph fusion).

**Tools:** `search_knowledge(query, limit≤50, mode, folder, tag, doc_type)`, `get_document(document_id)`, `get_backlinks(document_id)`, `list_documents(limit, offset, folder)`. Paths returned are vault-relative (`path_rel`), never absolute filesystem paths. Errors are `ToolError` messages (no tracebacks).

**Identity.** The single local owner, or `CORTEX_MCP_USER_ID` (validated to exist). Every query is filtered by that `user_id`; scanner-deleted documents are hidden.

**Claude Desktop config** (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "cortex": {
      "command": "python",
      "args": ["-m", "app.mcp_server"],
      "cwd": "/mnt/DataSSD/projects/cortex/productivity_app/backend"
    }
  }
}
```

Use the Python environment that has the backend requirements (`mcp>=1.26` added to `requirements.txt`). The server reads `DATABASE_URL` like the backend (default `sqlite:///./student_os.db`, relative to `cwd`).

**Operational notes.**
- The MCP server does **not** run schema migrations. The live `student_os.db` I inspected lacks the Phase 3 `kb_embedding_spaces` table; **start the Cortex backend once** (its startup migrates) before pointing MCP at it, otherwise semantic search errors.
- SQLite WAL permits the MCP server to run alongside the backend. The server only reads.

## 4. `KbEdge` inspection — schema change not needed

`relation` (String(30), indexed) already carries the type, with vocabulary `WIKILINK, BACKLINK, CITES, MENTIONS, RELATED, SHARES_CONCEPT, SYNONYM_OF, DEPENDS_ON, DUPLICATE_OF`; `provenance` (`rule|auto|ai|manual`) covers manual-edge preservation. `KnowledgeGraph.tsx` already shows per-relation counts and a relation filter, and the canvas draws relation per edge. The proposed vocabulary (`wikilink, backlink, mention, concept, manual, related`) is a subset/duplicate of this, so **no migration, no new types**. I did not re-verify manual-edge preservation across auto refresh beyond the existing `test_kb_graph.py` / `test_kb_edge_ui.py` suites.

## 5. Backlinks implementation

- `services/kb/graph.py::backlinks(db, user_id, doc_id)`: edges with `target_document_id == doc_id`, `status == "active"`, source ≠ target, source not `status="deleted"`, scoped to user. Deduped per source document (a `WIKILINK` and its mirrored `BACKLINK`, or a `MENTIONS`, collapse to one row). Direction is incoming only; outgoing stays in `related`.
- `GET /api/kb/documents/{id}/links` now also returns `backlinks: [{id, edge_id, title, path, relation}]` (no new endpoint, no new table).
- Frontend: "LINKED FROM (n)" section in `LinksPanel`; clicking opens the source note via the page's existing `openById`. Empty state and "unavailable" state included.
- Not done: pagination (the existing links API is unpaginated); a distinct retry button — the hook swallows fetch errors into `links = null`, so the panel shows "unavailable (still loading, or failed)" without retry.

## 6. Khoj retrieval techniques inspected

Cloned `khoj-ai/khoj` (shallow) and read the relevant code:

| Khoj technique | Where | Cortex status | Decision |
|---|---|---|---|
| Bi-encoder retrieve, then **cross-encoder rerank** | `search_type/text_search.py::rerank_and_sort_results`, `processor/embeddings.py::CrossEncoderModel` | **Missing** | Tried, **retained** |
| LLM multi-question extraction (`extract_questions`) | `routers/helpers.py` | Partial: Cortex has alias expansion + optional LLM rewrite | Not tried (needs an LLM + more harness work) |
| Hybrid / fusion | — | Already RRF + graph fusion | n/a |
| Citation/source attribution | — | Already present in Cortex | n/a |

I only skimmed these code paths (grep + targeted reads); I did not audit Khoj's context construction in depth.

## 7. Retrieval: baseline vs final

**Method.** Scratch copy of the live DB (`sqlite3 .backup`, 1,572 docs / 5,772 chunks), schema migrated on the copy only. **Synthetic golden set:** 150 queries = `"<leaf heading> <doc title>"`, relevant = the chunk(s) under that exact heading. Metrics: Recall@10, Precision@10, MRR (existing `eval_metrics.evaluate`), median latency. Run through the real `KbSearcher.search` path.

| Run (seed 7, 150 q) | R@10 | P@10 | MRR | p50 |
|---|---|---|---|---|
| keyword | 0.373 | 0.247 | 0.317 | 3 ms |
| semantic | 0.860 | 0.087 | 0.596 | 35 ms |
| **hybrid baseline** | 0.860 | 0.087 | 0.581 | 41 ms |
| **hybrid + rerank (top 30)** — retained | **0.913** | 0.092 | **0.727** | 176 ms |

Robustness check (seed 99, 150 other queries): hybrid 0.857 / MRR 0.617 → hybrid + rerank (top 20) 0.897 / 0.720, 39 → 123 ms.

**Decision:** retained — consistent ~+4–5 pts recall and ~+0.10–0.15 MRR on two samples for ~+85–135 ms. Configurable: `KB_RERANK_ENABLED` (default true), `KB_RERANK_MODEL` (`Xenova/ms-marco-MiniLM-L-6-v2`), `KB_RERANK_TOP_N` (30). Applies to `hybrid` mode only. Semantic floor, active-space selection, filters and citations are untouched (rerank only reorders already-resolved hits). The displayed `score` remains the fused score, so after rerank it is no longer monotonic with rank.

**Caveats — be skeptical of the magnitude.**
- The golden set is synthetic and heading-derived; it favors queries that resemble chunk headings. Real-world gain is unmeasured.
- I did **not** persist these runs to `KbEvalRun` or extend `eval_harness`; they came from an ad-hoc script kept in the session scratchpad (not in the repo). NDCG, off-topic rejection, and the existing 3-query fixture were not part of this evaluation.
- Other techniques (multi-query/LLM rewrite) were not evaluated.
- The cross-encoder needs a one-time ~80 MB download; offline, it logs a warning and falls back to the fused order. fastembed's default cache is a temp dir, so the model may re-download after a reboot (not configured).

## 8. Files changed

- `backend/app/mcp_server.py` (new) — MCP adapter.
- `backend/app/services/kb/search.py` — `run_pipeline` (extracted), cross-encoder rerank.
- `backend/app/routers/kb_search.py` — route now calls `run_pipeline`.
- `backend/app/services/kb/graph.py` — `backlinks()`.
- `backend/app/routers/kb_edges.py` — `backlinks` in links response.
- `backend/app/config.py` — `KB_RERANK_*` settings.
- `backend/requirements.txt` — `mcp>=1.26,<2`.
- `backend/tests/conftest.py` — disables rerank in tests (no downloads).
- `backend/tests/test_kb_mcp_backlinks.py` (new).
- `frontend/src/components/kb/library/DocumentLinksPanel.tsx`, `DocumentDrawer.tsx`, `pages/KnowledgeBase.tsx`, `services/api/types/kb.ts` — backlinks UI.
- `frontend/src/test/linksPanelBacklinks.test.tsx` (new).

## 9. Database migrations

None. No schema change.

## 10. Tests and verification

**Passed**
- `tests/test_kb_mcp_backlinks.py` — 5 tests: incoming-only/dedup/deleted-excluded/direction/user isolation; MCP tools via the real services (search, get_document, backlinks, list); input validation, missing doc, cross-user access; tool registration; rerank reorder + fallback.
- Frontend: `linksPanelBacklinks.test.tsx` + `knowledgeBaseLibrary.test.tsx` (24 tests); `tsc -b` clean; `oxlint` on changed files clean.
- **Real stdio MCP smoke test** (client → `python -m app.mcp_server` against the scratch DB): tools listed, `search_knowledge` returned real notes with titles/paths, `get_document` on a missing id returned a clean error.

**Broader backend regression:** `pytest tests -k "kb or search or graph or embedding"` → **1199 passed, 0 failed** (597 deselected by the filter, so the rest of the backend suite was **not** run). Includes the existing embedding-migration, graph, edge-UI and eval tests.

**Not executed**
- Browser verification of the backlinks panel / graph (no frontend instance was started, to avoid interfering with the possible e2e session). Panel behavior is covered by component tests only.
- MCP with Claude Desktop itself.
- Search/graph/backlinks against the live DB.
- Full frontend suite; MCP startup/shutdown beyond the stdio smoke test.

## 11. Security and compatibility

- MCP exposes only four read tools; no SQL, no filesystem access; limits capped at 50; identity fixed by config, not by tool input; cross-user ids resolve to "not found".
- No credentials involved or logged.
- Response shapes are additive (`backlinks` optional key). `POST /api/kb/search` response is unchanged; the route logic moved behind `run_pipeline` (same order: expand → search → graph fusion).
- Embedding-space migration code untouched.

## 12. Limitations and unverified behavior

- Rerank gain is proven only on a synthetic set (see §7). Latency +~135 ms per hybrid search, including MCP calls and the UI.
- Backlinks counts include auto `MENTIONS`/`RELATED` edges from the same source, collapsed to one row whose displayed relation is the highest-weight edge's.
- No retry control on the backlinks panel.
- MCP depends on the backend having migrated the DB once.

## 13. Recommended next steps

1. Build a real golden set (queries you actually ask) and load it through `eval_harness` so rerank and any LLM-rewrite experiments land in `KbEvalRun`.
2. Set a persistent fastembed `cache_dir` for the reranker.
3. Try LLM multi-query (Khoj `extract_questions`) against that golden set.
4. Add a backlinks retry affordance by exposing load state from `useKbDocumentDetail`.
