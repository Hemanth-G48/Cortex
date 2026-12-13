# Phase 5 report — Retrieval evaluation & integration hardening

## A. Executive summary

**Implemented**
- A **61-query, 389-label graded golden set** over the real vault (`backend/tests/fixtures/kb_eval_real/real_world_v1.json`).
- Evaluation moved into the existing harness: `eval_harness.run_graded_eval` + `compare_runs`, new metrics (NDCG@k, percentiles), two new `KbEvalRun` columns, CLI `eval --real --mode all`, `eval --compare A B`.
- Reranker hardening: persistent model cache (`MODEL_CACHE_DIR`), retry-with-backoff instead of process-lifetime disable, explicit `fusion_score` / `rerank_score` / `reranked` fields and a UI label.
- MCP hardening: schema-readiness check with a clean error, masked internal errors, paged `get_backlinks`, score fields.
- Backlinks UX: explicit loading / error / retry states, deterministic deduped pagination (`GET /api/kb/documents/{id}/backlinks`), "Show more".

**Key finding.** On real-style queries the cross-encoder reranker helps **less than Phase 4's synthetic test suggested**: MRR +0.07 (not +0.15), NDCG@10 +0.06, Recall@10 +0.04, at **+~110 ms p50**. It improves multi-document and ambiguous queries and **slightly hurts natural-language and paraphrase queries**. Retained (configurable) on balance; see §D for the caveats.

**Verified:** isolated-browser checks at 1366px (12/12 backlinks checks + search label + graph filter), real stdio MCP client, cold/warm/offline reranker behavior, startup order, full frontend suite, backend suite (§H).
**Not verified:** Claude Desktop itself; anything against the live database; the golden set by anyone other than its author.

**Overall status: complete, with one honest caveat** — the golden set was written and labeled by the AI annotator, not by the vault owner (see §C).

## B. Initial architecture findings

- **Evaluation:** `eval_harness.run_eval` scored *chunk-level* labels from a 3-query test fixture; `KbEvalRun` stored only recall/precision/MRR with no configuration, so runs could not be reproduced or compared. `kb_search_events` held 44 events (15 distinct queries), **no clicks or ratings**, so it could not seed labels. No local chat LLM exists (Ollama has only an embedding model).
- **Retrieval:** `KbSearcher` (FTS5 + semantic over the active space, RRF) → `run_pipeline` (expansion, optional graph fusion). Semantic floor is model-specific (`KB_SEMANTIC_MIN_SCORE_MODEL`).
- **Reranker (Phase 4):** model cached in fastembed's default `/tmp/fastembed_cache` (ephemeral); a single failed load disabled reranking for the whole process; `score` stayed the fused score while list order followed the reranker.
- **MCP:** thin adapter over `run_pipeline`; no migration step; internal exceptions would have surfaced as raw error text.
- **Backlinks:** unpaginated; the hook swallowed fetch errors into `null`, which the panel could not tell apart from "loading". Real data: median 8 incoming links, p95 19, **max 338** ("Networks"), 41 notes > 25, 12 > 50.
- **Environment:** branch `pre-cleanup-snapshot`; live `student_os.db` still lacks `kb_embedding_spaces` (backend not restarted since Phase 3). No uvicorn/vite process was running; a Chrome and `chrome-devtools-mcp` session belong to the user's own browser and were not used.

## C. Golden dataset

- **File:** `backend/tests/fixtures/kb_eval_real/real_world_v1.json` — `name=real_world`, `version=1`, document-level. Kept out of `kb_eval/` so the legacy chunk-level loader (which globs that folder) is unaffected.
- **Size:** 61 queries, 389 labels. Natural 10, paraphrase 10, conceptual 8, factual 11, multi-document 8, ambiguous 6, off-topic 8. All 389 document IDs verified to exist with matching `path_rel`.
- **Grades:** 1 related background, 2 relevant, 3 directly answers; unlisted = 0. Binary metrics treat ≥ 2 as relevant; NDCG uses the grades (linear gain).
- **Labeling approach:** pooled judgement (TREC-style). For each query, top-6 of keyword, semantic, hybrid and hybrid+rerank were pooled; I graded each candidate from its chunk text, and added notes the pool missed by title/FTS lookup (this exposed real retrieval misses: e.g. the overfitting and buffer-overflow notes were absent from the pool). Titles alone were not used as the basis. Off-topic queries have no labels; one query (`q00`, network segmentation) is weakly covered by the vault (only VLAN/pivoting notes) and is **kept** as a hard query (RR = 0 in every mode).
- **Privacy:** you explicitly waived the "no cloud labeling" rule for this phase. Consequently ~100-character excerpts of pooled note chunks and some note titles were visible to the model session. The fixture stores only queries, document IDs, paths, and grades (no note text).
- **Limitations (important):**
  - **Single annotator, and it is the AI**; queries were written from the vault's topics, not taken from your actual search history (too small to use). "Real-world" here means real notes, not real query logs. Please spot-check and relabel; the format is plain JSON.
  - **Pooling bias:** candidates came from the systems under test, so unlabeled-but-relevant notes can exist and are scored as non-relevant.
  - Ambiguous-query labels are broad by nature; hub/index notes are graded loosely.
  - n = 61 is small: differences of a few points are within noise, especially per category (6–11 queries each).
  - Labels are tied to this vault snapshot (IDs verified by path at load time; a mismatch raises a clear error).

## D. Retrieval evaluation

Scratch copy of the live DB (`sqlite3 .backup`), 1,572 docs / 5,772 chunks, active embedding space = the local bge-small space; 30 chunks fetched per query and deduped to documents; relevant = grade ≥ 2. Recorded as `KbEvalRun` rows 3–6 **in the scratch DB** (the live DB was not touched).

| Config | R@5 | R@10 | P@5 | P@10 | MRR | NDCG@10 | p50 | p95 | off-topic returning results |
|---|---|---|---|---|---|---|---|---|---|
| keyword | 0.301 | 0.339 | 0.301 | 0.271 | 0.425 | 0.355 | 3 ms | 8 ms | 1/8 |
| semantic | 0.561 | 0.726 | 0.396 | 0.289 | **0.800** | 0.689 | 40 ms | 45 ms | **0/8** |
| **hybrid (no rerank)** | 0.610 | 0.754 | 0.449 | 0.304 | 0.750 | 0.695 | 44 ms | 50 ms | 1/8 |
| **hybrid + rerank** | **0.656** | **0.790** | **0.487** | **0.334** | 0.818 | **0.754** | 154 ms | 214 ms | 1/8 |

Rerank vs hybrid: R@5 +0.046, R@10 +0.036, P@5 +0.038, MRR +0.068, NDCG@10 +0.059; latency +110 ms p50 / +164 ms p95.

**Where it helps / hurts** (hybrid → hybrid+rerank; Recall@10 / MRR by category):
multi_doc 0.44→0.56 / 0.79→0.94; ambiguous 0.69→0.77 / 0.58→1.00; factual 1.00→0.95 / 0.74→0.83; conceptual 0.97→0.90 / 1.00→0.94; **natural 0.83→0.90 / 0.75→0.73; paraphrase 0.53→0.62 / 0.63→0.59**. Per query, rerank improved the reciprocal rank on 13 queries and lowered it on 11 (e.g. q04, q11, q16, q17, q18, q25, q44 each dropped from rank 1 to rank 2 or lower). So it is a **net, not uniform, improvement**.

**Observations that were not asked for but matter**
- **Semantic-only has a higher MRR (0.800) than hybrid without rerank (0.750)** and 0/8 off-topic leakage; fusing keyword results costs rank-1 precision on this set while helping recall. Rerank recovers this (0.818). Not acted on (out of scope).
- **Off-topic:** semantic's floor correctly returns nothing for all 8; keyword and hybrid each returned one irrelevant note for "train for a marathon". Reranking cannot reject results.
- **Phase 4's synthetic estimate (MRR +0.146) overstated the gain by about 2x.**

**Decision:** retain (`KB_RERANK_ENABLED=true`). The aggregate gain is moderate and consistent across metrics, latency stays under ~215 ms p95, and the trade-off is documented. It is a judgment call on a small, single-annotator set; set `KB_RERANK_ENABLED=false` to revert with no data impact. Nothing was tuned (no threshold changes, no queries removed).

**Reproducibility:** rerunning the reranked config (run 7) gave identical metrics to run 6 (only latency varied by ~2 ms); `eval --compare 6 7` prints the diff. Each run stores `config_json` (dataset name/version/sha256, DB snapshot fingerprint of document id+hash, active embedding-space id, mode, pool size, reranker model/top-N, semantic floor) and `metrics_json` (all metrics, per-category, per-query RR, warm-up time).

## E. Reranker hardening

- **Cache:** new setting `MODEL_CACHE_DIR` (default `./model_cache`, relative like `UPLOAD_DIR`; env-overridable; no absolute path hardcoded) passed to fastembed as `cache_dir`; `backend/model_cache/` is gitignored. I **seeded** `backend/model_cache/` (88 MB) from the verified download so the live app does not need to download on first search (it is a model cache, not user data).
- **Measured (separate processes, throwaway cache dirs, scratch DB):**

| Scenario | First hybrid search | Second | Result |
|---|---|---|---|
| Cold: empty cache, network allowed | **8,796 ms** (download ≈ 88 MB) | 277 ms | reranked |
| Warm: new process, same cache, `HF_HUB_OFFLINE=1` | **462 ms** (load from disk) | 251 ms | reranked, no network |
| Offline + empty cache | 46 ms | 38 ms | fused order, one warning logged |
| Unknown model name | 47 ms | 39 ms | fused order, one warning logged |

  Warm per-search cost with rerank (limit 10, top-30 rerank) was ~250 ms in these single-query probes versus ~150 ms p50 in the eval run (different limit/pool and load); treat ~150–250 ms as the range.
- **Failure behavior:** a failed load no longer disables reranking for the life of the process; it falls back to fused order and retries after 300 s (`RERANK_RETRY_SECONDS`), so a transient offline start recovers. Search never raised in any scenario. The test suite never downloads (`KB_RERANK_ENABLED=false` in `conftest`; reranker tests use a fake model).
- **Not added:** a startup warm-up for the reranker; the first search after a restart pays ~0.46 s.
- **Score semantics:** `score` is **unchanged** (still the fused score, so existing consumers/tests keep working) but now documented as such. New additive fields on API and MCP results: `fusion_score`, `rerank_score` (null when not reranked), `reranked`. List order is the final rank. The Vault Search card shows the number followed by "fused" with a tooltip when `reranked`; verified in-browser. Graph-expanded neighbours carry no rerank fields (`reranked=false`).
- **Config:** `KB_RERANK_ENABLED`, `KB_RERANK_MODEL`, `KB_RERANK_TOP_N`, `MODEL_CACHE_DIR`.

## F. MCP verification

All run with a real stdio client (`mcp` SDK `stdio_client`) against scratch copies.
- **Lifecycle:** server starts (~0.9 s to initialized), 4 tools discovered, structured results returned, client exits cleanly.
- **Search integration:** for 7 cases (hybrid x3, keyword, semantic, graph_fused, folder-filtered x2) MCP `search_knowledge` returned the **same (document, chunk, reranked) sequence as the HTTP route handler** `kb_search.search()`; both call `run_pipeline`, so expansion, hybrid, rerank, filters, and active-space selection are shared. (One initial mismatch was `None` vs `False` on graph-expanded neighbours — fixed.)
- **Errors:** empty query, bad limit, bad mode, missing document, non-integer id, negative offset, and an invalid `CORTEX_MCP_USER_ID` all return `isError` with a short message and no traceback/SQL. Unexpected exceptions are logged to stderr and masked.
- **Isolation:** no tool accepts a user id; an extra `user_id` argument is ignored; identity is the owner or the validated `CORTEX_MCP_USER_ID`. Cross-user ids give "not found" (unit tests). All returned paths are vault-relative (checked: 16 paths, none absolute). Only 4 read tools; no SQL or filesystem tools.
- **Database compatibility:** on a backup copy of the **live** DB (still missing `kb_embedding_spaces`), MCP now returns: *"The Cortex database has not been migrated (missing: kb_embedding_spaces). Start the Cortex backend once, then retry."* After starting the backend against that copy (its startup migrated it), MCP search worked — **the documented startup order is verified**. The live DB itself was not modified.
- **Latency over MCP:** hybrid+rerank, limit 8, 20 calls: p50 256 ms / p95 317 ms (includes the stdio round-trip).
- **Claude Desktop:** **not tested** — it is not installed on this machine. The Phase 4 config is otherwise correct, with one correction: use the **absolute interpreter path** (`/home/hemanth/anaconda3/bin/python` here — it has `mcp` installed) because desktop apps launch with a minimal `PATH`; `cwd` = the `backend/` directory; no secrets are needed or hardcoded. `get_backlinks` now returns `{total, items}` and accepts `limit`/`offset`.

## G. Backlinks improvements

- **Backend:** `graph.backlinks()` now returns `(items, total)` with SQL-level dedupe per source (window function: strongest edge, ties to lowest edge id, so the displayed relation is deterministic), title-then-id ordering, and `limit/offset`. `GET /api/kb/documents/{id}/links` returns the first 50 plus `backlinks_total`; new `GET /api/kb/documents/{id}/backlinks?limit&offset` (limit ≤ 200). Both are user-scoped; a foreign document is a 404. Direction is incoming-only.
- **Pagination decision: justified and implemented**, because real hub notes have hundreds of incoming links (max 338). Existing links consumers are unaffected (additive fields; `backlinks` remains a list).
- **Frontend:** the hook now exposes `linksStatus` (`loading | ready | error`), `retryLinks` (refetches only `/links`), and `loadMoreBacklinks`. The panel shows "Loading backlinks…", an error with **Retry** (never the empty state), the empty state only for a successful empty response, a count `LINKED FROM (n)` from the total, and "Show more (k left)".
- **Browser verification** (isolated stack: backend :8765 on a copy of the scratch DB, Vite :5199, headless Chromium 1366x800; both torn down afterwards): 12/12 — multi-backlink note, click-through opens the source note, zero-backlink note, loading state (empty state absent while loading), forced 500 → error → Retry recovers with exactly one extra `/links` call and no citations refetch, hub note shows 50 then 100 rows with "238 left", outgoing "LINKED NOTES" and concepts still present, no page errors. Also: Vault Search renders reranked results with the "fused" label; Knowledge Graph shows relation chips and the WIKILINK filter works.
- **Timings:** backlinks endpoint 9–14 ms; links endpoint 25 ms (typical) to 116 ms (338-link hub).

## H. Regression testing

- **Backend (full suite, temp database only):** `pytest tests` → **1792 passed, 1 skipped, 0 failed**, 6 deselected by the repo's own default `-m 'not live'` (live-network tests, not run). The 1 skip is a pre-existing `Skipped: Sleep endpoints depend on health subsystem` marker. This includes the 19 new/extended Phase 4–5 tests (`test_kb_eval_graded.py`, `test_kb_mcp_backlinks.py`) and the existing eval, graph, edge-UI, integrity, lifecycle and embedding-migration suites. The run began before the last test-only edits; those two files were re-run on their own afterwards (19 passed).

- **Frontend:** `vitest run` — 42 files, **206 tests passed** (5 new in `linksPanelBacklinks.test.tsx`); `tsc -b` clean; `oxlint` — warnings only, none in files changed this phase (pre-existing warnings in `TodayCaptures`, `HabitTracker`, `Quiz`, `RPGDashboard`).
- **Pre-existing, not caused by this phase:** vitest reports **2 unhandled errors** (`endpoints.kb.stats is not a function` from `useVaultStatus.ts` under a test that mocks `endpoints.kb` without `stats`). They are identical with my new test excluded, and the file is untouched.
- **Phases 1–3 (integrity, lifecycle, embedding-space migration/rollback/purge)** are exercised by the existing backend tests, run against a temp database only. No destructive migration or purge was run against live data. The embedding-space management UI was not separately browser-tested.

## I. Files changed

Backend
- `app/services/kb/eval_metrics.py` — `ndcg_at_k`, `percentile` (existing metrics unchanged).
- `app/services/kb/eval_harness.py` — graded loader, `run_graded_eval`, `compare_runs`; legacy `run_eval` untouched.
- `app/models/kb/eval_run.py`, `app/database.py` — `config_json`, `metrics_json` (nullable; idempotent `ALTER` via `COLUMN_MIGRATIONS`; legacy rows preserved).
- `app/cli/kb.py` — `eval --real --mode all|…`, `--rerank`, `--compare`.
- `app/services/kb/search.py` — cache dir, retry/backoff, rerank score fields.
- `app/schemas/kb.py` — additive `fusion_score`, `rerank_score`, `reranked`.
- `app/config.py` — `MODEL_CACHE_DIR` (Phase 4's `KB_RERANK_*` settings retained).
- `app/services/kb/graph.py`, `app/routers/kb_edges.py` — paged deduped backlinks + endpoint.
- `app/mcp_server.py` — schema check, error masking, paged `get_backlinks`, score fields, stderr logging.
- `tests/fixtures/kb_eval_real/real_world_v1.json` (new), `tests/test_kb_eval_graded.py` (new), `tests/test_kb_mcp_backlinks.py` (extended), `tests/conftest.py` (rerank off in tests).
- `.gitignore` — `model_cache/`.

Frontend
- `hooks/kb/useKbDocumentDetail.ts`, `components/kb/library/DocumentLinksPanel.tsx`, `DocumentDrawer.tsx` — status/retry/pagination.
- `components/kb/CitationResultCard.tsx` — "fused" label/tooltip.
- `services/api/endpoints/index.ts`, `services/api/types/{kb,index}.ts` — `backlinks()` endpoint and types.
- `test/linksPanelBacklinks.test.tsx` — 5 tests.

## J. Limitations and remaining risks

- **Verified:** metrics/harness correctness (unit tests), reproducibility of runs, cache/offline behavior, MCP over real stdio, startup order, backlinks in a real browser, frontend suite.
- **Unverified:** Claude Desktop; behavior on the live database (still un-migrated; the first backend start will migrate it); evaluation by a human annotator; reranker behavior on GPU or other machines; embedding-space UI in a browser.
- **Evaluation risk:** single-annotator pooled labels and n = 61 limit confidence; the rerank gain is moderate and mixed by category. Re-label before relying on it.
- **Rerank latency** is about +110–200 ms on every hybrid search, including MCP and the UI.
- `eval` uses `KbSearcher` directly (no query expansion), matching the legacy harness, so it measures retrieval, not the full `run_pipeline`.
- `kb_eval_runs` rows from this phase exist only in scratch DBs, not the live DB.
- Several Phase 4 report statements are superseded here (rerank gain magnitude, "no retry control", "no pagination", cache location).
- Browser testing used Playwright's headless Chromium, which I installed to `~/.cache/ms-playwright` (about 114 MB, outside the repo).

## K. Recommended next steps

1. Review/relabel `real_world_v1.json` (even 20 of your own queries would reduce the single-annotator risk), then run `python -m app.cli.kb eval --real --mode all` against your own DB to record rows in the live `kb_eval_runs`.
2. Decide whether to keep hybrid or prefer semantic + rerank: semantic-only had the best rank-1 precision and perfect off-topic rejection on this set.
3. Start the Cortex backend once so the live DB migrates, then register the MCP server in Claude Desktop with the absolute interpreter path and confirm it end to end.
