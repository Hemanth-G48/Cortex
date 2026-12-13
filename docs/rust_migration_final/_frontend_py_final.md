# Frontend + Python baseline — final migration verification (READ-ONLY)

Date: 2026-12-13 (IST, UTC+05:30). Workspace: `/mnt/DataSSD/projects/cortex/productivity_app`.
Scope honoured: no source edited. Only repo write is this file (plus the gitignored
`frontend/dist/` output of `npm run build`, and scratch logs outside the repo under
`~/.hermes/cache/scratch/frontend_py_final_*.log`). No server started; `start.sh` was
read, not executed.

## 1. Python suite

Command (literal, clean env):
`env -i PATH=/usr/bin:/bin HOME=/home/hemanth backend/.venv/bin/python -m pytest -q --ignore=backend/tests/test_kb_mcp_backlinks.py`
Run window: `2026-12-13T19:37:57+05:30` → `19:44:53+05:30` (pytest 9.1.1; `pyproject.toml`
`addopts = "-m 'not live'"`, `testpaths = ["backend/tests"]`).

Result: **`1788 passed, 1 skipped, 6 deselected, 79 warnings in 411.83s (0:06:51)`**, exit 0.
Exact Phase 0 §10 / Phase 3b baseline — no regression. (An identical count was reported
earlier today in `docs/phase3b/_review_python.md` / `test_evidence.md`: 1788 passed in
411.23s. The 6 deselected are the usual `live`-marker deselections; `--ignore` excludes
only `test_kb_mcp_backlinks.py`, the known `requirements.txt:49` collection artefact.)

DB guard — `backend/student_os.db` md5 identical before and after the run:

| When | md5 | Size | mtime |
|---|---|---|---|
| Before | `d1a3404dd8d43244366bf2e0b9fba07a` | 181,653,504 B | 2026-11-11 15:23:47 +0530 |
| After | `d1a3404dd8d43244366bf2e0b9fba07a` | 181,653,504 B | 2026-11-11 15:23:47 +0530 |

Confirms `backend/tests/conftest.py` points the app engine at a throwaway temp DB
(`os.environ["DATABASE_URL"] = sqlite:///<tmpdir>/test.db`), never the real DB.

Note: invoking `backend/.venv/bin/python` in the *ambient* agent shell fails
(`PYTHONPATH` there points at a Hermes Python 3.14 venv → `pydantic_core` import error);
the clean-env form above is required and works. `backend/.venv/bin/python` is a symlink
chain to `python3.12` (3.12.12).

## 2. Frontend — vitest + build

`frontend/package.json`: `"test": "vitest run"` (vitest ^4.1.10), `"build": "tsc -b && vite build"`.

### `npm test` (vitest run)

- **Test Files 42 passed (42); Tests 206 passed (206); Errors 2 errors; Duration 7.77s**
  (start 19:38:08, wall ~8s including the 19:38:07 start stamp). Exit code **1**.
- The exit-1 is caused solely by the 2 **pre-existing unhandled errors**, still present
  (identical to `docs/phase3b/_review_python.md` / `test_evidence.md`):
  `TypeError: endpoints.kb.stats is not a function` at `src/hooks/useVaultStatus.ts:38`,
  surfaced in `src/test/knowledgeGraph.test.tsx` during “shows empty state when no data”
  and “does not crash when the payload omits nodes/edges”. Vitest warns these may cause
  false positives. Root cause is test-mock shape drift: the real client exposes
  `endpoints.kb.stats` as a top-level function (`endpoints/index.ts:611`,
  `stats: () => api.get<KbStats>('/kb/stats')`), but the knowledgeGraph mock nests
  `stats: vi.fn()` under `kb.graph` (`src/test/knowledgeGraph.test.tsx:84`) and omits
  `kb.stats`, so `useVaultStatus` throws on mount. All 206 tests themselves pass.
  (Earlier Phase 3b reports recorded this as exit 0; this run exits 1 — same 2 errors,
  stricter/non-zero surfacing. Worth re-checking if automation gates on exit code.)
- jsdom noise: repeated `Not implemented: HTMLCanvasElement's getContext()` (8×, charts
  canvas) — non-failing.

### `npm run build` (`tsc -b && vite build`)

- **PASS, exit 0.** vite v8.1.5, 1390 modules transformed, `✓ built in 886ms`
  (19:38:16 → 19:38:25). Emits `frontend/dist/` (gitignored via `.gitignore:11` `dist/`).
  Largest chunks: `vendor-charts` 392.20 kB, `vendor-doc` 378.70 kB, `vendor-pdf`
  327.43 kB, `vendor-react` 219.69 kB — no chunk-size warning in output; no TS errors.

## 3. Frontend API audit refresh (`frontend/src/services/api/`)

Mechanism unchanged: `core.ts:1` `export const BASE = '/api'`, `_request` does
`` fetch(`${BASE}${path}`) `` (`core.ts:4`), `api.get/post/put/patch/del` wrap it.
Endpoint modules must pass paths *relative* to `/api` (no leading `/api`).

### D-1 double-`/api` — STILL PRESENT (4 calls, `endpoints/kb.ts`)

`kb.ts` imports `request` (i.e. `_request` with the `/api` base) and passes paths that
already start with `/api`, so each request goes to `/api/api/...` → always 404. No fix
since `docs/RUST_MIGRATION_AUDIT.md` / `docs/phase1/_routes_sidecar.md`:

| # | Symbol | File:line | Passed path (effective) | Caller |
|---|---|---|---|---|
| 1 | `kbSearchApi.query` (POST) | `frontend/src/services/api/endpoints/kb.ts:11` | `/api/kb/search` → `/api/api/kb/search` | `Tutor.tsx` (live) |
| 2 | `kbGraphApi.list` (GET) | `frontend/src/services/api/endpoints/kb.ts:31` | `` `/api/kb/graph…` `` → `/api/api/kb/graph` | none (dead wrapper) |
| 3 | `kbGraphApi.stats` (GET) | `frontend/src/services/api/endpoints/kb.ts:33` | `/api/kb/stats` → `/api/api/kb/stats` | none (dead wrapper) |
| 4 | `kbCaptureXpApi.award` (POST) | `frontend/src/services/api/endpoints/kb.ts:58` | `/api/kb/capture-xp` → `/api/api/kb/capture-xp` | `QuestCard.tsx` (live, failure swallowed) |

Duplicates exist and work: `endpoints/index.ts:608` (`kb.graph.list` → `/kb/graph`) and
`index.ts:611` (`kb.stats` → `/kb/stats`) use correct relative paths — which is why
those routes still count as called. The sibling `profile.ts:30-32` documents the hazard
(“a leading `/api` would double the prefix (`/api/api/...`) and 404”); `quizzesHistoryApi`
in the same `kb.ts` (`kb.ts:43,45`, `/quizzes/history`) is correct.

Grep scope: `frontend/src/services/api/` for `'/api`, `` `/api ``, `/api/api`. The only
`/api`-prefixed endpoint literals are the four above. `core.ts:1` (`BASE`) and
`endpoints/upload.ts:1` (`const BASE = '/api'`, used as `` `${BASE}/uploads` `` →
`/api/uploads`) are correct single-prefix uses. No other `/api/api` literal exists in
`frontend/src/` (remaining hits are comments/tests: `profile.ts:32` comment,
`test/api.test.ts:19` expectation `/api/profile` on the fully-resolved URL,
`test/unit.test.tsx:37` mock download URL, `utils/ai.ts:7` doc comment).

### D-2 backup-export GET-vs-POST — STILL PRESENT

- Client: `endpoints/index.ts:997`
  `export: () => downloadAsFile(\`${BASE}/kb/backup/export\`, …)`, where
  `downloadAsFile` (`core.ts:49-50`) does a bare `` fetch(url) `` → **GET**
  `/api/kb/backup/export`.
- Server: `backend/app/routers/kb_backup.py:17,20` — router prefix `/api/kb`,
  `@router.post("/backup/export")` only. GET → **405**.
- Caller: `frontend/src/pages/Settings.tsx:120` (`await endpoints.kb.backup.export()`).
  The sibling restore is correct: `index.ts:1001-1002` POSTs FormData to
  `/kb/backup/restore` (server `kb_backup.py:37` POST).
- Rust parity note (unchanged from audit): Rust implements POST; frontend GET fix is a
  separate frontend change. Fix direction: POST via `_request`/`fetch` with
  `method: 'POST'` (response is a zip blob; `downloadAsFile` would need a method param).

### Other wrong-method / download checks (no new defects)

All direct `` fetch(`${BASE}/…`) `` calls in `services/api` use POST for uploads and
match their server upload routes: `index.ts:58` materials POST, `index.ts:267`
assignment attachment POST, `index.ts:560` kb document upload POST, `index.ts:1001`
backup restore POST, `index.ts:1152` subjects import-file POST, `book.ts:54` books
upload POST, `upload.ts:8` uploads POST. The other two `downloadAsFile` callers are
method-correct (GET server routes): citations export
(`index.ts:802` → `GET /kb/citations/export`, `kb_citations.py:71`;
`hooks/kb/useKbDocumentDetail.ts:326`) and mindmap export (`index.ts:824-825` →
`GET /kb/documents/{id}/mindmap?format=…`, `kb_mindmap.py:17`; `MindMapView.tsx:94-97`).
So D-2 remains the **only** wrong-method call found in `services/api`.

## 4. Vite proxy + `start.sh` ports

- `frontend/vite.config.ts:39-49`: `server.port: 5173`; proxy `'/api'` →
  `process.env.VITE_API_PROXY_TARGET || 'http://localhost:8000'`, `changeOrigin: true`.
  No `rewrite`, so `/api/...` is forwarded verbatim (correct: backend routes are all
  mounted under `/api`). The env override lets a dev run point at an alternate backend
  port when :8000 is occupied.
- `start.sh`: `BACKEND_PORT="${BACKEND_PORT:-8000}"` (`start.sh:25`),
  `FRONTEND_PORT="${FRONTEND_PORT:-5173}"` (`start.sh:26`). Starts uvicorn `main:app`
  on `127.0.0.1:$BACKEND_PORT` (loopback default; `--host` overrides), polls
  `http://localhost:$BACKEND_PORT/api/health` up to 30s, frees both ports first
  (`free_port`), then `npm run dev` in `frontend/` and auto-opens
  `http://localhost:$FRONTEND_PORT` unless `--no-open`. Ports are consistent across
  `start.sh`, vite config, and the proxy target default (5173 ↔ 8000). No mismatch.

## Issues encountered

- Ambient-shell `backend/.venv/bin/python` is poisoned by an inherited `PYTHONPATH`
  (Hermes 3.14 venv) — must use the `env -i` clean-env form (as specified). With it,
  Python 3.12.12 / pytest 9.1.1 run cleanly.
- Frontend `npm test` exit code is now 1 (vs exit 0 recorded in Phase 3b docs) due to the
  same 2 pre-existing unhandled errors; test counts unchanged (42 files / 206 tests).
- `git status` shows many pre-existing modified/untracked files (KB eval/MCP, Rust
  crates, `docs/rust_migration_final/` itself was empty at start). This verification
  added only this file (plus gitignored `frontend/dist/`).

## Verdict

- Python: **green at exact baseline** — 1788 passed, 1 skipped, 6 deselected; real DB
  md5 `d1a3404d…` unchanged before/after.
- Frontend: **206/206 tests pass, build passes**; `npm test` exits 1 solely from the 2
  pre-existing `endpoints.kb.stats is not a function` unhandled errors (stale mock shape
  in `knowledgeGraph.test.tsx`). Production build is clean.
- API audit: **D-1 (4× double-`/api` in `kb.ts:11,31,33,58`) and D-2 (backup-export GET
  vs POST-only, `index.ts:997` vs `kb_backup.py:20`) both still present**; no new
  double-prefix or wrong-method calls found. Vite proxy (`/api` → :8000) and `start.sh`
  ports (8000/5173) are consistent.
