# Cortex — Full Application Audit Report

**Date:** 2026-10-16 · extended 2026-10-17 (interaction deep tests, follow-up fixes, final suite runs)
**Auditor:** Hermes Agent (automated audit session)
**Scope:** Full app run + UI sweep (56 routes), Second Brain ingestion E2E, performance profiling, targeted repairs.
**Repo state:** working tree only — **nothing committed** (as per project convention: the owner commits).
**Branch:** `main` (17 ahead of origin, unchanged by this audit).

---

## 1. Application health

| Component | Status |
|---|---|
| Backend (FastAPI, uvicorn) | ✅ Runs. Started on **:8010** because **:8000 is owned by another project** (ByteFlow's Node backend, `~/fdfed/43_ByteFlow/backend`, PID 318579 — left untouched). |
| Frontend (React 19 + Vite) | ✅ Runs on :5173. Production build passes (`npm run build`, tsc + vite, 660ms). |
| Database | ✅ Live `backend/student_os.db` (181MB, 1,572 docs / 377k edges) — backed up to `backups/student_os_pre_audit_20261016.db` (+wal/shm) before any change. |
| API proxy | ✅ Working via new `VITE_API_PROXY_TARGET` env override (default `localhost:8000` unchanged). |
| Route sweep | ✅ All 56 registered routes render with real content, 0 console errors, 0 failed requests on the healthy backend (evidence: `audit-harness/evidence/nav-sweep.jsonl`, `nav-summary-*.json`). |

> To run with this audit's port setup: `BACKEND_PORT=8010 ./start.sh --no-open` + `VITE_API_PROXY_TARGET=http://localhost:8010 npm run dev` in `frontend/`. With :8000 free, `./start.sh` works exactly as documented.

---

## 2. Executive summary — what was wrong and what was fixed

The single most important discovery: **the backend was burning ~4.4 GB of page reads every 30 seconds and periodically stalling the entire app for ~30 s at a time** (all endpoints 500ing, UI stuck). Reproduced deterministically (48 parallel requests → 26×HTTP 500, ~32 s stalls), traced with per-thread I/O counters + py-spy stack sampling, then fixed at the root. Secondary: the dashboard's two floating buttons overlapped and the AI-chat button was unclickable; the embedding pipeline could silently never embed new content after deletions; the `/api/kb/health` and `/api/kb/duplicates` endpoints were pathological (7 s and ~23 s CPU per call — the former polled by the sidebar on every page load).

### Fixed in this audit (all verified with runtime evidence)

1. **Watcher hashed the entire vault every 30 s** (93 MB/s disk reads, ~4.4 GB of page reads/cycle) — added a file-stat fast path (`file_mtime_ns`/`file_size` columns + migration). **Measured: 4.4 GB → 83.5 MB per cycle (52×).**
2. **Course/folder derivation re-ran on every poll** even with zero changes, doing two full-table LIKE scans per vault folder — now runs only when a scan finds real changes, and prefetches folder-index frontmatter once per run.
3. **Scan-path lookup had no index** — `(source_id, path_rel)` index added + `ANALYZE` so the planner actually uses it.
4. **Connection-pool exhaustion** (pool 5+10, 30 s waits) → pool 15+20 with 10 s checkout timeout. After fixes: 48-parallel burst including the two heaviest endpoints = **0 failures, max 2.7 s**.
5. **`COLUMN_MIGRATIONS` duplicate dict keys** (previous audit's #1 open issue) — merged; shadowed columns now actually migrate on legacy DBs. Their own AST check prints "no duplicates".
6. **Dashboard FAB overlap** — AI-chat robot button sat exactly under the quick-capture “+” (clicking the robot opened Quick Capture). Now side-by-side, both fully clickable; popovers get a higher z-index. Verified by geometry checks + screenshots (`evidence/fab-final-*.png`).
7. **`GET /api/kb/health` was ~7 s of CPU per call, polled by the sidebar on every page load + every 60 s** (py-spy showed ~6 concurrent threads × ~20 s each during a stall) — TTL cache (5 min) + single-flight + `refresh=true` honoured. **Measured: 7.2 s cold → 4 ms cached.**
8. **`GET /api/kb/duplicates` materialized 345k edge rows (~23 s)** for a UI that shows 10 — now bounded (`limit=200`) with an exact `total` (172,938) via a COUNT; frontend header uses `total`.
9. **Stale embedding rows shadowed new content** (found via Second Brain E2E): deleting a document left orphaned `kb_embeddings` rows; SQLite reuses chunk ids; the embedder skipped by *chunk id* instead of *content hash*, so re-created chunks were **never embedded and never became searchable**. Fixed: skip-by-hash, update-in-place, ORM cascade `KbChunk → embeddings`. Verified live: reindex embeds (`embedded: 1`), semantic search finds the new doc at score 1.0, source deletion cascades (0 orphans).
10. **Reindex job summaries reported `documents: 0, embedded: 0`** even after real work — the final summary now merges the true per-document counts.
11. **Double `/api/api/` 404s** in `profile.ts` (mood analytics + KB "related notes") — fixed; Journal's per-entry "related notes" fetch was broken *by construction* (journal-entry ids ≠ KB doc ids, always 404) and was removed with a note (needs a real data-model link).
12. **Source-scoped knowledge graph was unusable** (filtered docs drowned under the full 5,536-concept catalog → 1000-node truncation) — concept candidates now scoped to the filtered docs' own mentions. Verified: fixture source graph = 10 nodes, not truncated, wikilink edge present.
13. **Date-dependent test** (`test_today_overview_shape`) pinned via the endpoint's `?date=` parameter; **legacy-migration stubs** no longer broken by the new index helper.
14. **Watcher raced with concurrent source deletion** (`ObjectDeletedError` aborted a poll cycle with a traceback when a source was deleted while loaded) — poll loop now works on plain `(id, root_path, user_id)` rows; verified live with a create+delete across poll cycles (0 tracebacks).
15. **QuickCapture's HIGH/MEDIUM/LOW row was decorative** — the assignment model has no priority field; the selection was silently discarded and every choice mapped to the same hardcoded status. Removed rather than faking a control; priority remains real on Tasks (`priority_tag`).
16. **Two swallowed save failures surfaced** — QuickCapture (assignment) and TaskList (task) creation previously did nothing visible on failure; both now show `⚠ Could not save…`, keep the user's input, and never fake success (verified with an aborted request: error shown, no record created).
17. **QuickCapture Escape only worked while the title input had focus** (submit disables the button → focus falls to `<body>`; the panel-scoped handler never saw the key) — window-level listener, same pattern as the command palette.

### Second Brain E2E (fixture vault, 30/31 checks passed; embedding check verified separately)

Folder ingestion ✅ (nested folders, unsupported types ignored, empty file deduped) · Markdown + frontmatter parsing ✅ · Docs/chunks persisted ✅ · **Embeddings persisted (fastembed 384-dim rows)** ✅ · Keyword + semantic (hybrid) search ✅ · Knowledge graph nodes + wikilink edges ✅ · Re-scan idempotency (no duplicates) ✅ · Change detection + updated content searchable ✅ · Duplicate file dedupe ✅ · Deleted file → `status=deleted` (record retained) ✅ · **Originals never modified** (file hashes verified before/after) ✅ · Source deletion cleans up ✅. Evidence: `audit-harness/evidence/sb-e2e-results.json`.

---

## 3. Interaction audit — dashboard floating buttons

| Button | Intended | Before | After |
|---|---|---|---|
| 🤖 AI chat (`.ai-chat-fab`) | Open Shiori chat panel; Ctrl+K toggles | **Unclickable** — covered by the “+” button (same fixed slot, both z-900); clicking the visible ring/circle opened *Quick Capture* instead | Fully visible/clickable at bottom-right, left of the “+” (bottom 1.5 rem, right 5.5 rem); opens the chat; Ctrl+K toggles; closing via ✕/Esc |
| ➕ Quick capture (`.fab`) | Capture an assignment/deadline | Worked; covered the chat button | Unchanged behaviour; panel opens above it; no overlap with the chat button in any state |

Neither button changes the app-wide theme/layout (verified `documentElement.className`/body state before-after). Panels now layer at z-950 above the FABs. Evidence: `evidence/fab-final-closed.png`, `fab-final-capture-open.png`, geometry JSON in run output.

### Page-level interaction deep tests (`audit-harness/t-interact.mjs` — **33/33 passed**)

Full click-through of the FABs and key interactions with API-level persistence checks: quick capture happy path (Ctrl+Shift+A → save → assignment persisted & visible on /assignments → cleaned up), failure path (aborted request → visible error, input kept, no leaked record), Escape-from-any-focus, AI chat (FAB open → live message → real reply from the provider → history persists across reload, original history restored after the test), command palette (open → 15 hits for “react” → Enter opens `/vault-search?q=react` → Escape closes), tasks CRUD (create with priority/subject → filter → complete → delete with confirm, each verified via `GET /api/tasks`), theme switcher (applies → persists across reload → restored), back/forward navigation + deep-route refresh (`/knowledge-graph` loads its graph in ~6 s). Console/network diagnostics across the whole run: 0 page errors, 0 unexpected failed requests, 0 bad responses.

---

## 4. Performance findings (evidence)

- **Scan cycle page reads:** 4,373 MB → 83.5 MB (per-thread I/O counters, `io-trace.txt`).
- **48-concurrency burst** (incl. kb/health ×6, kb/duplicates ×6): before → 26×500 @ ~32 s; after → **0 failures**, slowest 1.67 s.
- **kb/health:** 7.2 s → 4 ms (cached); `refresh=true` recomputes.
- **kb/duplicates:** ~23 s (per py-spy sample count) → bounded list + COUNT.
- Per-doc reindex still takes ~2 min on this vault (whole-user passes: near-dup scan over 377k edges). Documented as a performance item — see Remaining.

## 5. Tests executed (actual results)

| Suite | Result |
|---|---|
| Backend pytest (full, pre-fix baseline) | **1627 passed, 3 failed** → all 3 root-caused and fixed (2 = new index helper vs legacy stubs; 1 = date-dependent test) → **post-fix full rerun: 1633 passed, 1 skipped, 0 failed** (checklist A14). |
| Backend pytest (targeted, post-fix) | test_kb_scanner (14), test_course_derivation, test_kb_health+test_health, test_kb_neardup, test_embeddings+vector suites — all green incl. new regressions. |
| Frontend `npm run build` | ✅ passes (tsc + vite). |
| Frontend vitest | 139 passed / 25 failed (8 files) — **pre-existing failures**, confirmed by stash-comparison (identical failure set without this audit's edits; see §7). |
| UI route sweep (puppeteer-core harness) | 56/56 routes render; 0 JS errors. |
| Interaction deep tests (`t-interact.mjs`) | **33/33 passed** — FABs, quick-capture failure path, AI chat reply + history, palette, tasks CRUD, theme persistence, back/forward — each mutation verified against the API and cleaned up. |
| Latency baseline (110 samples over 2 min) | `/api/search` 0.34–0.6 s steady, `/api/health` 2–35 ms; no periodic stalls; rare first-search-after-idle ~3–4 s (environmental CUDA/ONNX warm path, 0 errors). |
| Second Brain E2E | 30/31 + dedicated embedding probe (all effectively passing; see §2). |

## 6. UI/UX observations (not all changed — deliberately)

- Sidebar carries 6 widgets (Performance, Habit stats, Goal tracker, Quick actions, Progress bars, Digital clock) + ~8 API calls per page load. Widgets are wired to live data; **flagged for owner review** — candidates for consolidation if they feel redundant (no change made: preserving intentional design).
- Dashboard: "AI Insights" panel displays raw markdown headings (`### ⭐ …`) as plain text — minor polish candidate.
- `/journal` had 6 guaranteed-404 requests per load (fixed — dead feature removed).
- `kb/stats` "duplicate_count: 345,884" vs `/duplicates` total 172,938 — different definitions (stats counts map entries, endpoint counts edges); worth aligning wording, not a bug.

## 7. Pre-existing issues (found, documented, not fixed in this pass)

1. **Vitest failures (25 tests / 8 files): analytics, browse, fitnessHub, grades, + 4.** Component/mock data mismatch (e.g. fitnessHub renders no “Quick-Action”/“40% to goal” texts the tests expect). Identical failures without audit edits → pre-existing. Not fixed: out of the audit's "make the app reliable" core; test expectations vs component drift needs owner input.
2. **God-file `main.py`** (100+ router includes) — known, unchanged.
3. **AI provider (OmniRoute :20128)** was down early in the audit; it came up during the session and AI chat was verified live end-to-end afterwards (message → real reply; see §3). Quiz/insight AI paths were not exhaustively re-verified — deterministic fallbacks are in place. Not a code defect.
4. `compute_health` cold compute is still ~5–7 s (cached after) — candidate for incremental/background computation.
5. Per-doc reindex runs whole-user passes (near-dup over all edges) → ~2 min per doc on this vault; consider scoping or async progress.

## 8. Evidence index

- `audit-harness/` — puppeteer-core harness (`lib.mjs`, `t-nav.mjs`, `explore-home.mjs`, `verify-fabs.mjs`, `t-interact.mjs` (33-check interaction suite), probe scripts, `sb_e2e.py`) + `evidence/` (screenshots, `nav-sweep.jsonl`, `interactions.jsonl`, `sb-e2e-results.json`).
- `~/.hermes/cache/scratch/cortex/` — `backend.log`, `pyspy.raw`, `pyspy2.raw` (stack samples), `io-trace.txt`, `pytest-full.log`, `pytest-full2.log`.
- Backups: `backups/student_os_pre_audit_20261016.db*`; original file hashes verified in E2E.

## 9. Git / data safety

Working tree only; **no commits, no pushes**. DB untouched except by the app's own boot migrations (new nullable columns + index) — backed up first. The user's real vault was never scanned destructively; all ingestion testing used disposable fixture folders under `~/cortex-audit-fixture/` (removed after each run).
