# Cortex — Repair Checklist

**Status legend:** ✅ done + verified · 🟡 done, needs final rerun · ⬜ open · ⛔ blocked
**Date:** 2026-10-16 · Branch `main`, working tree only (owner commits).

## A. Backend fixes (all in working tree)

| # | Item | Status | Verification |
|---|---|---|---|
| A1 | Scanner stat fast-path (no re-read/hash of unchanged files; `file_mtime_ns`/`file_size` cols + migration) | ✅ | 4.4 GB → 83.5 MB reads/cycle measured; `test_kb_scanner.py::TestScannerStatFastPath` |
| A2 | Scan-path index `(source_id, path_rel)` + `ANALYZE` | ✅ | `EXPLAIN QUERY PLAN` uses index; page-read drop above |
| A3 | `COLUMN_MIGRATIONS` duplicate keys merged (prior audit's #1 open issue) | ✅ | AST check "no duplicates"; legacy-migration tests pass |
| A4 | Watcher: derivation only on real changes; `_retry_locked` returns value | ✅ | `test_kb_scanner.py::TestWatcherDerivationSkip` |
| A5 | Course-derivation index.md prefetch (no per-folder table scans) | ✅ | 39 tests (derivation+scanner), IO measurement |
| A6 | Connection pool 15+20, checkout timeout 10 s | ✅ | 48-concurrency burst: 0 failures |
| A7 | `kb/health` TTL cache + single-flight + `refresh=true` | ✅ | 7.2 s → 4 ms; `test_kb_health.py::test_compute_health_is_cached_until_refresh`; conftest cache clear |
| A8 | `kb/duplicates` bounded list + exact total | ✅ | items=200, total=172,938; `test_kb_neardup.py` limit/count assertions |
| A9 | Embedder skip-by-content-hash + update-in-place (both paths) | ✅ | `test_embeddings.py::TestStaleEmbeddingShadowing`; live probe embedded reused chunk |
| A10 | `KbChunk → KbEmbedding` ORM cascade (no orphan vectors) | ✅ | cascade test; live: 0 orphan rows after source delete |
| A11 | Reindex job summary reports real per-doc counts | ✅ | live job: `documents: 1, embedded: 1, batches: 1` |
| A12 | Graph: source/tag-scoped graphs scope concept candidates | ✅ | E2E graph checks; 51 graph tests pass |
| A13 | Test hygiene: `?date=` pin for today-shape test; index helper tolerates legacy stubs | ✅ | those 3 tests now pass |
| A14 | Full backend suite green | ✅ | **post-fix rerun: 1633 passed, 1 skipped, 0 failed** (`pytest-full2.log`); was 1627/3 before the 3 test-hygiene fixes + new regressions |
| A15 | Watcher tolerates a source deleted mid-poll (`ObjectDeletedError` race) | ✅ | `_poll_once` now iterates plain `(id, root_path, user_id)` rows instead of ORM instances; live repro (create+delete across poll cycles) → 0 tracebacks; scanner suite 14/14 |

## B. Frontend fixes

| # | Item | Status | Verification |
|---|---|---|---|
| B1 | FAB overlap: chat robot button clickable, side-by-side layout, panel z-950 | ✅ | geometry + click tests, screenshots; `verify-fabs.mjs` |
| B2 | Double `/api/api/` paths in `profile.ts` (mood + KB related) | ✅ | build passes; mood chips now load real distribution |
| B3 | Journal dead cross-link fetch removed (always-404 by construction) | ✅ | `/journal` sweep: 0 failed requests |
| B4 | KnowledgeBase duplicates header uses real `total` | ✅ | build passes |
| B5 | `VITE_API_PROXY_TARGET` proxy override (default unchanged) | ✅ | app served on :8010 during audit |
| B6 | `npm run build` | ✅ | tsc + vite build passes |
| B7 | Vitest suite | ⬜ | **25 pre-existing failures / 8 files** (analytics, browse, fitnessHub, grades, …) — confirmed identical without audit edits; left for owner |
| B8 | QuickCapture: decorative HIGH/MEDIUM/LOW row removed (assignment model has no priority; selection was silently discarded — status hardcoded 'Not started' for all three) | ✅ | `t-interact.mjs` T1/T2 + build; priority stays where real (`priority_tag` on Tasks) |
| B9 | Swallowed save failures surfaced: QuickCapture assignment create + TaskList task create now show `⚠ Could not save…` (panel stays open, input kept); task delete refresh-on-failure | ✅ | T2a/T2b (aborted request → visible error, no record created); build |
| B10 | QuickCapture Escape works from any focus (window-level listener; clicking Submit disables it → focus falls to `<body>`, panel-scoped handler never saw the key) | ✅ | T2c |

## C. Second Brain verification (Workflow A/E)

| # | Check | Status | Evidence |
|---|---|---|---|
| C1 | Folder ingestion (nested, unsupported ignored, empty deduped) | ✅ | `sb-e2e-results.json` |
| C2 | Markdown/frontmatter parsing, chunks persisted | ✅ | E2E + chunks endpoint |
| C3 | Embeddings generated + persisted; searchable semantically | ✅ | dedicated probe: doc found at score 1.0; embedding rows verified in DB |
| C4 | Knowledge graph nodes/edges from real material | ✅ | E2E graph checks |
| C5 | Re-detect changes, re-index reflects updates | ✅ | E2E change step |
| C6 | Idempotent re-import (no dupes), duplicate dedupe | ✅ | E2E rescan/copy steps |
| C7 | Deletion → status `deleted`, record retained; source delete cascades cleanly | ✅ | E2E + orphan check |
| C8 | Source integrity: originals never modified | ✅ | before/after hashes |

## D. Page-level interaction deep tests (`audit-harness/t-interact.mjs`, 33 checks)

| # | Group | Status | Evidence |
|---|---|---|---|
| D1 | Quick capture FAB: Ctrl+Shift+A opens, autofocus, empty-submit disabled, ✓ SAVED!, auto-close, real assignment persisted (API-verified) + visible on /assignments, cleanup delete | ✅ | T1a–T1h |
| D2 | Quick capture failure path: aborted request → visible error, panel open, text kept, Escape closes from any focus, **no record leaked** | ✅ | T2a–T2d |
| D3 | AI chat FAB: opens, live message → reply (real provider), history persists across reload (restored after), close button | ✅ | T3a–T3d |
| D4 | Command palette (Ctrl+Shift+K): opens, search hits render, Enter opens a hit, Escape closes | ✅ | T4a–T4d |
| D5 | Tasks CRUD: + Add form, create (priority+subject persisted), search filter, checkbox completes (persisted), delete with confirm (removed) | ✅ | T5a–T5f |
| D6 | Theme switcher: applies to `<html>`, persists across reload, original restored | ✅ | T6a–T6c |
| D7 | Navigation: browser back/forward across SPA + deep-route refresh (`/knowledge-graph` loads graph, ~6 s) | ✅ | T7a–T7c |
| D8 | Console/network diagnostics: 0 page errors, 0 unexpected failed requests, 0 bad responses (1 expected deliberate abort) | ✅ | T8 |

> Note on flake-resistant tests: row clicks poll for render before clicking (a click on a not-yet-rendered row is a silent no-op — this produced, then explained, one false FAIL); palette results poll up to 16 s because the *first* semantic search after long idle can intermittently take ~3–4 s (environmental CUDA/ONNX warm path — 110-sample baseline: steady state 0.34–0.6 s, zero errors, no app-side defect found).

## E. Open items / next priorities

1. **Frontend vitest failures** (B7) — decide with owner: update tests or components (fitnessHub/browse/analytics/grades…).
2. **`compute_health` cold cost (~5–7 s)** — consider background/incremental computation; cache already hides it in normal use.
3. **Per-doc reindex whole-user passes (~2 min/vault doc)** — scope near-dup/shared-concept passes or show job progress in UI.
4. **Sidebar widget stack review** (6 widgets + theme switcher; ~8 API calls/page load) — consolidate only if owner agrees.
5. **Reindex progress visibility** — job summaries are now honest; surface per-doc progress in UI (nice-to-have).
6. **AI provider** — OmniRoute (:20128) was down early in the audit; AI chat verified live after it came up (T3b reply). Re-check AI quiz/insight paths against the live provider when convenient.
7. **Dashboard AI-Insights markdown rendering** (`###` headings shown raw) — small rendering polish.
8. Optional: raise `pool_timeout`/`busy_timeout` tuning after observing real usage; current values verified stable under burst.
9. **First-search-after-idle latency** (~3–4 s, occasional) — environmental CUDA/ONNX warm path, not reproducible under load (110 samples: 0.34–0.6 s steady, 0 errors); revisit only if it becomes frequent.

## F. How to re-run the audit tools

```bash
# backend (this audit's port setup)
cd backend && .venv/bin/python -m uvicorn main:app --host 127.0.0.1 --port 8010
# frontend
cd frontend && VITE_API_PROXY_TARGET=http://localhost:8010 npm run dev
# UI sweep + FAB verify + interaction deep tests
cd audit-harness && node t-nav.mjs 0:20 && node t-nav.mjs 20:40 && node t-nav.mjs 40:56 && node verify-fabs.mjs && node t-interact.mjs
# Second Brain E2E (fixture vault, self-cleaning)
cd audit-harness && ../backend/.venv/bin/python sb_e2e.py
# regression suites
cd backend && .venv/bin/python -m pytest tests/test_kb_scanner.py tests/test_embeddings.py tests/test_kb_health.py tests/test_kb_neardup.py tests/test_course_derivation.py -q
```
