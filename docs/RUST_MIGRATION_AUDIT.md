# Cortex — Rust Migration Audit (Phase 0 Baseline)

Date: 2026-12-12 · Branch at audit start: `pre-cleanup-snapshot` (HEAD `675d2a1`)

This file is assembled from coordinator-verified extracts (§1–§9) plus the
Phase 0 Kanban worker sections (§10–§14). NOTE ON ASSEMBLY: the coordinator
skeleton (§1–§9 below) was clobbered once by a concurrent worker `cp` and is
restored here verbatim from the coordinator's authored text; worker sections
were preserved and are NOT re-typed — they live after this preamble in the
same file. If you are reading a copy where §10–§14 headings appear before
§1, the file was appended-to out of order; content is identical either way.
`grep -n '^## ' docs/RUST_MIGRATION_AUDIT.md` is the table of contents.

> Data-safety: the real database `backend/student_os.db` was only ever opened
> read-only (`mode=ro`) or copied. Its mtime/size/md5 were verified unchanged
> after every step (`2026-11-11 15:23:47 +0530`, 181,653,504 bytes,
> md5 `d1a3404dd8d43244366bf2e0b9fba07a`).

---

## 1. Current architecture (verified)

Single-user, tokenless local app. FastAPI backend (`backend/main.py`, 104
routers) + React 19/TypeScript/Vite frontend (`frontend/`, 271 `.tsx` +
87 `.ts` files). SQLite via SQLAlchemy 2.0, WAL mode, pool 15+20, busy
timeout 30s, `PRAGMA foreign_keys` **OFF** (documented in
`backend/app/database.py`: enabling it fails 16 existing tests).

Lifespan (`backend/main.py`): `create_all` → imperative `migrate_schema()`
(ALTER TABLE adds) → FTS5 ensure → `seed_database` → `seed_student_planar`
(live app only) → resume interrupted KB jobs → schedule pending refreshes →
start folder watcher → warm the fastembed model. Tests skip all of the
background side effects.

Scale: **65,975 LOC** Python under `backend/app`, split as
104 router files / 93 model files / 153 service files / 34 schema files /
174 test files.

Frontend ↔ backend: `frontend/src/services/api/core.ts` prefixes every call
with `/api`; Vite proxies `/api` to `VITE_API_PROXY_TARGET` (default
`http://localhost:8000`). No Authorization header is ever sent in production.
Error rendering reads `detail ?? error ?? message` from the JSON body — the
Rust backend reproduces FastAPI's `{"detail": ...}` envelope exactly.

## 2. Route inventory

Programmatic parse of every `@router.<method>("...")` decorator joined with
its `APIRouter(prefix=...)`:

- **595 declared routes** (+ `GET /api/health` in `main.py` = 596 served paths)
- By method: GET 261 · POST 231 · PUT 49 · DELETE 52 · PATCH 2 · WebSocket 0
- Largest files: `fitness.py` 37, `kb_subjects.py` 28, `kb_personal.py` 23,
  `habits.py` 20, `ai.py` 18, `kb_learning_plans.py` 18.

Full generated table: `docs/_routes_tmp.txt` (regenerate with the regex in
§9; §11 Appendix A carries the authoritative 596-row table).

Domain grouping (for migration order, §8):

| Group | Representative routers | Routes (approx.) |
|---|---|---|
| Productivity | tasks, habits, habit_tracker, pomodoro, daily_logs, daily_schedule, schedule_events, events, eisenhower, weekly_reset, notifications | ~90 |
| Academics | courses, assignments, grades, curriculum, materials, enrollment, classroom, books | ~60 |
| Projects/goals | projects, missions, quests, quest_centre, characters, rewards, leaderboard, life_areas, life_planner | ~60 |
| Learning | study_plans, flashcards, quizzes, summaries, braindumps, journal, mood, sleep, fitness, fitness_hub | ~110 |
| AI | ai (18 routes: providers, complete, quiz, flashcards, chat, grade-answer, …) | 18 |
| Second Brain (KB) | 46 `kb_*` routers + global search + vault + uploads | ~230 |
| Auth/integrations | auth, auth_google, gmail, calendar, profile, analytics, search | ~25 |

## 3. Database inventory (live, read-only)

- File: `backend/student_os.db`, 174 MB, WAL, `PRAGMA integrity_check = ok`,
  `user_version = 0` (no versioned migrations — Python uses `create_all` +
  imperative ALTERs in `COLUMN_MIGRATIONS`).
- **126 tables** in `sqlite_master` (119 user tables + 6 `kb_fts` shadow
  tables + `sqlite_stat1`); 119 `CREATE TABLE` statements + indexes +
  triggers = 432 schema objects.
- **38 user tables are empty**; the rest hold real data. Top tables:
  `kb_edges` 23,358 · `document_tags` 18,920 · `kb_concepts` 10,661 ·
  `kb_tags` 8,644 · `kb_embeddings` 5,772 · `kb_chunks` 5,772 ·
  `kb_documents` 1,572 · `learning_resources` 1,740 · `habit_logs` 757 ·
  `courses` 80 · `assignments` 55 · `tasks` 15 · `users` 3.
- `kb_documents.status`: unchanged 1,567 · draft 3 · failed 2.
  `kb_jobs.status`: done 112 · failed 6.
- Embeddings: all 5,772 rows have `model = 'fastembed'`, vector stored as
  JSON-ish **TEXT** (~5,880 chars ≈ 384 floats), lengths vary slightly with
  number formatting. **No `space` column exists yet in the live DB** — the
  `COLUMN_MIGRATIONS` entry for `kb_embeddings.space` is unapplied WIP in the
  dirty working tree. Rust must not assume it.
- **4,357 pre-existing FK violations** (`PRAGMA foreign_key_check`). This is
  why SQLx must keep `foreign_keys = false` — turning enforcement on would
  break deletes the app relies on. Schema redesign is out of scope for the
  language migration (documented separately, per brief §4).

Migration mechanism today: `Base.metadata.create_all()` (no-op for existing
tables) + `migrate_schema()` idempotent ALTERs. The Rust side replaces this
with a single embedded SQLx baseline (`migrations/20261212000000_baseline.sql`,
generated from the live `sqlite_master` DDL with `IF NOT EXISTS`) applied
only when `RUN_MIGRATIONS=1`. The FTS5 virtual table + its triggers are
created by `services/kb/fts.py` at Python startup and are intentionally
excluded from the baseline; Phase 4 recreates them in Rust.

## 4. Frontend API contracts — see worker section below

Authoritative per-endpoint table (536 call sites / 527 pairs): the
`## Frontend API contract inventory` worker section in this file. Headlines:
522/527 pairs match exactly; D-1 double-`/api` bug (4 calls, always 404);
D-2 backup-export GET-vs-POST; 337/595 routes lack `response_model`.

## 5. Second Brain pipeline (verified from code + live data)

```text
Vault folders (Obsidian) ──watcher (30s poll)──┐
Uploads (PDF/DOCX/md) ──────────────────────────┤
                                                v
scanner → text_extractor (pypdf/python-docx/frontmatter) → chunker (1200ch/150 overlap)
                                                v
embeddings (fastembed ONNX bge-small-en-v1.5, 384-dim, GPU) ──► kb_embeddings (TEXT)
                                                v
graph (wikilinks, tags, concepts, cosine RELATED edges, min-weight 0.3)
                                                v
search: FTS5 (bm25) + vector (cosine, floor 0.6) + fusion + cross-encoder rerank
        (ms-marco-MiniLM) → grounded answers with citations
                                                v
jobs (kb_jobs: dedup_key, resume-on-boot, failed tracking) + lifecycle refresh
```

Live integrity: 1,572 documents ↔ 5,772 chunks ↔ 5,772 embeddings (1:1),
23,358 edges, 6 failed jobs preserved for inspection. Incremental ingest is
hash + mtime/size based (`content_hash`, `file_mtime_ns`, `file_size`);
versions kept per document (`KB_MAX_VERSIONS=20`).

## 6. AI / LLM integrations

Provider registry (`services/ai_providers.py` + `app/data/ai_providers.json`),
OpenAI-compatible default at `AI_BASE_URL` (OmniRoute `oc/deepseek-v4-flash-free`
by default), model fallbacks, 600s TTL response cache (200 entries), daily
budget guards (`SUMMARY_DAILY_LIMIT`, `EMBEDDINGS_DAILY_LIMIT`). Providers:
Ollama / LM Studio / OpenAI-compatible / OpenAI / Anthropic / Google (per
registry). Streaming: none found in the frontend client (no `EventSource`,
no WebSocket routes) — chat is request/response. ACL: single-user tokenless;
`auth.py` signup/login + Google OAuth are test/integration shims and the
Google Classroom/Gmail/Calendar read-only sync (`services/google_oauth.py`,
`classroom_sync.py`).

## 7. Python dependency classification (summary) — see §14 + register

Full register: `docs/PYTHON_DEPENDENCY_REGISTER.md`. Verdict (§14):
**17 A / 3 B / 1 C**; local inference moves to Rust (`fastembed` 7.8.2 defaults
to `BAAI/bge-small-en-v1.5`; reranker via `TextRerank::try_new_from_user_defined`);
no Python sidecar (contingency spec only). PDF extraction is the genuine B.

## 8. Risks & migration order

1. **Working tree is dirty** (22 modified + 7 untracked at audit start,
   including uncommitted `COLUMN_MIGRATIONS` for `kb_embeddings.space`).
   The Rust baseline is generated from the *live DB*, not the dirty code, so
   it is unaffected — but the Python baseline test run must be interpreted
   against the dirty tree, not HEAD.
2. **FK violations (4,357)** — keep enforcement off; fix data separately.
3. **Derivation quirks are load-bearing**: course counters derived on read,
   tasks list unscoped, POST=200, `{"detail": …}` errors. All reproduced and
   pinned by `crates/api/tests/api_compat.rs`.
4. **Embedding parity**: stored vectors are TEXT JSON floats from
   fastembed-GPU bge-small. Any Rust inference must reproduce cosine
   rankings on the real corpus before cutover (Phase 4 gate).
5. **FTS5 + triggers** live outside SQLAlchemy (`fts.ensure_fts_schema`) —
   must be recreated idempotently in Rust (Phase 4).
6. **596 routes is too many for one cutover.** Order (brief §9 Phase 3):
   productivity (done: tasks/reminders) → academics CRUD (done) → academies
   subroutes (documents/content/gaps/sync) → projects → schedule → learning
   → wellness → fitness → AI providers → Second Brain → workers/integrations.

## 9. Reproduction commands

```bash
# routes
python3 -c "import re,pathlib,collections; ..."   # see docs/_routes_tmp.txt header
# live DB (read-only)
python3 -c "import sqlite3; c=sqlite3.connect('file:backend/student_os.db?mode=ro',uri=True); ..."
# Rust foundation
export PATH="$HOME/.cargo/bin:$PATH"; cargo build --workspace && cargo test --workspace
```

---
## Frontend API contract inventory

Read-only inventory of every HTTP endpoint the Cortex React client calls, cross-checked against the FastAPI route table. Produced for the Rust migration Phase 0 audit; no source files were modified and the database was not opened.

**Workspace:** `/mnt/DataSSD/projects/cortex/productivity_app`

### Headline numbers

| Metric | Count |
| --- | --- |
| Frontend call sites (every `api.*` / `request()` / `fetch()` / download URL in `services/api`) | **536** |
| Distinct `(method, path)` pairs the frontend can issue | **527** |
| Distinct pairs with an exact backend route | **522** of 527 |
| Call sites with an exact backend route | **531** of 536 |
| Call sites with **no** matching backend route | **5** |
| Backend route decorators (`@router.<verb>`) across `backend/app/routers/*.py` | **595** |
| Backend routes the frontend never calls | **73** |
| Frontend endpoint functions with **no app caller** (dead client surface) | **96** of 536 |
| Frontend endpoint functions used only by tests | **1** |
| Multipart upload endpoints | **7** |
| Download / file-stream endpoints (browser `GET`, no `fetch` wrapper) | **4** |
| WebSocket / SSE / streaming endpoints | **0** |

### How the numbers were produced

All counts are machine-derived, never hand-tallied. The extraction scripts live outside the repo (scratch dir); the checks below are reproducible with the commands shown.

| Check | Command | Result |
| --- | --- | --- |
| Frontend `api.*` call sites | `grep -oE "api\.(get\|post\|put\|patch\|del)\b" frontend/src/services/api/endpoints/*.ts \| wc -l` | 513 |
| Backend route decorators | `grep -hoE "@router\.(get\|post\|put\|patch\|delete)\(" backend/app/routers/*.py \| wc -l` | 595 |
| Backend decorator split | same grep \| `sort \| uniq -c` | GET 261, POST 231, DELETE 52, PUT 49, PATCH 2 |
| Raw `fetch()` in the API layer | `grep -rn "fetch(" frontend/src/services/ \| wc -l` | 9 (7 real calls + 2 inside `core.ts`) |
| HTTP calls outside the API layer | `grep -rn "axios\|XMLHttpRequest\|EventSource\|new WebSocket" frontend/src` | 0 |
| `APIRouter(prefix=...)` values | `grep -n "APIRouter(" backend/app/routers/*.py` | 103 routers, every route already carries the `/api` prefix |
| Vite/mount prefix | `backend/main.py` | `app.include_router(<module>.router)` with no extra prefix; static mount `/uploads` |

Method: a Python extractor parsed every `api.<verb>(...)`, `request(...)`, `fetch(\`${BASE}...\`)`, `downloadUrl` / `exportUrl` / `downloadAsFile(...)` site, captured the template literal, rewrote `${...}` segments to `{}` and dropped query strings, then diffed the resulting `(method, path)` set against the decorator-derived backend table (`APIRouter(prefix)` + decorator path). Path parameters are normalised to `{}` on both sides, so `/kb/documents/{document_id}/tags` matches `/kb/documents/${documentId}/tags`.

### Contract mechanics the Rust port must reproduce

- **One base prefix.** `frontend/src/services/api/core.ts` hard-codes `BASE = '/api'` and every path is appended to it (`fetch(\`${BASE}${path}\`)\`). Endpoint modules must therefore pass *relative* paths; a leading `/api` double-prefixes to `/api/api/...` (see **D-1**).
- **No auth header, ever.** `_request()` sets only `Content-Type: application/json`. There is no `Authorization`, no cookie, no API key. Identity is resolved server-side by `app/services/users.py:current_user()`, which returns the first `users` row. **71 of 103 router modules** declare `Depends(current_user)` — the endpoints are not anonymous, they are *single-owner*. A Rust port can drop tokens entirely, but it must keep the "first user row" semantics or every one of those handlers breaks.
- **`app/routers/auth.py` is dead weight for this client.** signup / login / logout / me / enrollment (JWT bearer, brute-force limiter) are never called by the SPA; `/api/auth/google` is used only as an OAuth *redirect* (`window.open(res.url)`).
- **Error shape.** Errors surface as HTTP status + `{detail}` (FastAPI default). `_request` reads `detail` / `error` / `message`, and if `detail` is an array (Pydantic 422) it takes `[0].msg`. A Rust service must answer 4xx/5xx with that JSON shape or every page shows `API <status>: <statusText>` instead of a useful message.
- **Response decoding.** `_request` returns `res.json()` unconditionally — `DELETE` handlers that return `null`/empty would throw, so every mutating endpoint must keep returning a JSON object (today they all return `{"ok": true}`-style bodies).
- **Uploads** are raw `FormData` `fetch` calls (7 sites), never `api.post`; they bypass the error parser and carry no `Content-Type` (the browser sets the boundary).
- **Downloads** are plain browser `GET`s (`downloadAsFile` / `downloadUrl()` / `exportUrl()`), so they cannot send headers or read a JSON error body — a failing download surfaces as a raw `Download failed (405)` string.
- **No streaming.** Zero `EventSource`, `WebSocket`, `ReadableStream` or `text/event-stream` consumers in the frontend, and zero `StreamingResponse`/`WebSocket` routes in the backend. Long-running KB jobs are polled through ordinary `GET /api/kb/jobs` calls (the client polls with `usePolling`). The Rust port needs no async-stream plumbing, only cheap polling endpoints.

### Discrepancies found

#### D-1 (high) — four KB calls double the `/api` prefix and cannot ever succeed

`frontend/src/services/api/endpoints/kb.ts` passes paths that already start with `/api` to `request()`, which prepends `BASE` again. The module's sibling `profile.ts` documents this exact hazard, so this is a regression, not a convention.

| Function | Path as written | Effective request | File:line |
| --- | --- | --- | --- |
| `kbSearchApi.query` | `/api/kb/search` | `/api/api/kb/search` | kb.ts:11 |
| `kbGraphApi.list` | `/api/kb/graph${q ? '?${q}' : ''}` | `/api/api/kb/graph` | kb.ts:31 |
| `kbGraphApi.stats` | `/api/kb/stats` | `/api/api/kb/stats` | kb.ts:33 |
| `kbCaptureXpApi.award` | `/api/kb/capture-xp` | `/api/api/kb/capture-xp` | kb.ts:58 |

Impact: two of the four are live — `kbSearchApi.query` grounds the Tutor chat (`pages/Tutor.tsx:152`) and `kbCaptureXpApi.award` fires on every quest completion (`components/rpg/QuestCard.tsx:36`), so both fail with 404 and the failures are swallowed by `.catch()` / fallback paths. The two `kbGraphApi` wrappers have no caller at all (a repo-wide grep finds only the two call sites above). This must be fixed **before** the Rust port, otherwise a perfectly correct backend will look broken.

#### D-2 (high) — vault backup export is a `POST` on the server, a `GET` in the client (405)

| Side | Definition |
| --- | --- |
| Frontend | `endpoints.kb.backup.export()` → `downloadAsFile(\`${BASE}/kb/backup/export\`)` — a plain browser **GET** (`endpoints/index.ts:997`) |
| Backend | `@router.post("/backup/export")` — `backend/app/routers/kb_backup.py:20`, no GET route anywhere (`grep -rn "backup/export" backend/ --include=*.py`) |

The Settings page's "Export vault" button (`pages/Settings.tsx:120`) therefore fails with `Download failed (405)`. The backend test suite only ever exercises `client.post`, which is why this survived. Restore (`POST /api/kb/backup/restore`, multipart + `?replace_db=`) is aligned.

#### D-3 (medium) — the response contract is mostly untyped on the server

| Signal | Count | Share of 595 routes |
| --- | --- | --- |
| Routes declaring `response_model=` | 258 | 43.4% |
| Routes with no `response_model` | 337 | 56.6% |
| Routes whose return annotation is absent | 454 | 76.3% |
| Routes annotated `-> dict` (plus `dict[str, Any]`, `list[dict]`) | 120 | 20.2% |

So the **only** machine-readable contract for more than half the API is the TypeScript layer. For the Rust port this means: (a) the JSON shapes must be frozen from the TS types plus a golden-response capture, not from Pydantic; (b) hand-built `dict` payloads are the highest-risk area for field renames, because nothing will catch a typo at build time.

#### D-4 (medium) — TS types and Pydantic models barely share names, and 7 differ in fields

238 Pydantic models vs 363 TS interfaces; only **24** share an exact name. Normalising the usual suffix (`XResponse` / `XRead` → `X`) raises it to **76 comparable pairs, of which 69 have an identical field set** and 7 differ:

| TS type | Backend model | Difference | Client impact |
| --- | --- | --- | --- |
| `LifeArea` | `LifeAreaResponse` | TS declares `complete_in_days`, server never sends it | `components/questcentre/LifeAreasGridQC.tsx:131` renders the "Complete in N days" chip from a value that is always `undefined` → chip never appears |
| `FlashcardDeck` | `FlashcardDeckResponse` | TS declares `card_count`; the *detail* model omits it (only `FlashcardDeckSummary`, used by the list route, has it) | `pages/Flashcards.tsx:567` renders `{d.card_count} cards`; correct for list rows, `undefined` for a deck fetched by id |
| `PersonalRecord` | `PersonalRecordResponse` | TS declares optional `percent`; server never computes it | optional field, no crash, but the value is permanently absent |
| `Course` | `CourseResponse` | TS declares `credits`; server model has no such column | not read anywhere in the app (dead field) |
| `KbDocument` | `KbDocumentResponse` | TS declares `char_start` / `text` (chunk fields) | only referenced in tests (dead fields) |
| `BookInsights` | `BookInsights` | server sends `added_this_month`, TS omits it | unused extra field |
| `KbMetadataUpdate` | `KbMetadataUpdate` | server accepts `provenance`, TS cannot send it | optional; provenance always inferred server-side |

#### D-5 (low) — 73 backend routes have no frontend caller

73 of 595 decorated routes (12%) are never requested by the SPA. They are listed in full in *Backend routes with no frontend caller* below. Three clusters explain almost all of them: (1) a whole **sleep** domain (7 routes) and most of **mood** (6 routes) with no UI; (2) the **auth/JWT** surface (5 routes) that the tokenless client never touches; (3) second-brain domains that shipped backend-first — **labs** (7), **attendance** (3), **subjects-ai / reviews / sessions** (11), **categorize** (3). These are the routes a Rust port can defer, but only after the product decision on each feature.

#### D-6 (low) — 96 frontend endpoint functions have no app caller

`services/api` exposes 536 endpoint functions; 96 are never called from `pages/`, `hooks/`, `components/` or `context/` (one more is used only by tests). The client surface is larger than the app surface by ~18%. Full list in *Frontend endpoint functions with no app caller* below. This matters for the port: dead client code hides backend routes that look alive.

#### Checks that came back clean

- **Query-parameter names:** FE query keys recovered for 77 call sites (inline `?k=` plus `URLSearchParams.set(...)` inside the same endpoint function); **0** are undeclared by the matching handler after resolving `Query(alias=...)` (e.g. `GET /api/kb/today` maps `date=` → `day` via alias).
- **Body presence:** 111 of 287 mutating call sites send no body; **0** of them hit a handler that requires a Pydantic body model (deletes and action-POSTs are genuinely body-less).
- **Body keys:** for the call sites with inline object literals, **0** send a key the handler's model does not declare — Pydantic would silently drop such keys, so this is worth re-checking after any refactor.
- **Streaming/WebSocket:** none, client or server.

### Endpoint inventory by domain

Frontend method mix at the call sites: `GET` 237, `POST` 216, `PUT` 42, `DELETE` 39, `PATCH` 2.

**Duplicate client wrappers.** 9 wire endpoints are exposed twice in `services/api` (two functions, same method+path). Harmless at runtime, but the Rust port should collapse each pair into one handler contract:

| Method | Path | Client wrappers |
| --- | --- | --- |
| `GET` | `/api/goals` | `endpoints.goals.byHabit`, `endpoints.goals.list` |
| `GET` | `/api/habits` | `endpoints.habits.byType`, `endpoints.habits.list` |
| `GET` | `/api/kb/documents/{}/mindmap` | `endpoints.kb.mindmap.exportUrl`, `endpoints.kb.mindmap.get` |
| `GET` | `/api/kb/documents/{}/related` | `endpoints.kb.related.list`, `kbRelatedApi.forDocument` |
| `GET` | `/api/quest-centre/gamification` | `endpoints.questCentre.gamification`, `endpoints.users.gamification` |
| `GET` | `/api/quizzes/history` | `endpoints.quizzes.history`, `quizzesHistoryApi.list` |
| `POST` | `/api/habit-logs` | `endpoints.habits.logHabit`, `endpoints.habits.logToday` |
| `POST` | `/api/kb/admin/reindex` | `endpoints.kb.reindex.documents`, `endpoints.kb.reindex.source` |
| `POST` | `/api/quizzes/history` | `endpoints.quizzes.historyCreate`, `quizzesHistoryApi.create` |


Legend: **req** = request body keys/expression at the call site (`—` = no body); **resp** = the TypeScript type parameter the caller expects; **backend** = the FastAPI handler (`file:line`), `MISSING` = no route with that method+path, `<VERB> only` = the path exists but not for that method; **callers** = app files that reference the function (first two, `+N` for the rest).

Rows whose callers column says **none** are defined-but-unused client code; rows whose backend column says **MISSING** are broken requests.

#### Curriculum — 8 call sites (6 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.curriculum.institutions` | `GET` | `/api/curriculum/institutions` | — | `Institution[]` | curriculum.py:31 | Browse.tsx, CompleteProfile.tsx |
| `endpoints.curriculum.institution` | `GET` | `/api/curriculum/institutions/{}` | — | `Institution` | curriculum.py:39 | **none** |
| `endpoints.curriculum.programs` | `GET` | `/api/curriculum/institutions/{}/programs` | — | `Program[]` | curriculum.py:51 | Admin.tsx, Browse.tsx +1 |
| `endpoints.curriculum.program` | `GET` | `/api/curriculum/programs/{}` | — | `Program` | curriculum.py:64 | **none** |
| `endpoints.curriculum.subjects` | `GET` | `/api/curriculum/programs/{}/subjects` | — | `Subject[]` | curriculum.py:87 | Admin.tsx, Browse.tsx |
| `endpoints.curriculum.subject` | `GET` | `/api/curriculum/subjects/{}` | — | `Subject` | curriculum.py:110 | useSubject.ts, useUnit.ts |
| `endpoints.curriculum.units` | `GET` | `/api/curriculum/subjects/{}/units` | — | `CurriculumUnit[]` | curriculum.py:127 | useSubject.ts, Admin.tsx |
| `endpoints.curriculum.unit` | `GET` | `/api/curriculum/units/{}` | — | `CurriculumUnit` | curriculum.py:144 | useUnit.ts |

#### Materials — 4 call sites (3 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.materials.list` | `GET` | `/api/curriculum/units/{}/materials` | — | `MaterialListResponse` | materials.py:92 | useSubject.ts, useUnit.ts |
| `endpoints.materials.upload` | `POST` | `/api/curriculum/units/{}/materials` | — | _untyped_ | materials.py:139 | MaterialUpload.tsx |
| `endpoints.materials.detail` | `GET` | `/api/materials/{}` | — | `Material` | materials.py:113 | **none** |
| `endpoints.materials.downloadUrl` | `GET` | `/api/materials/{}/download` | — | _untyped_ | materials.py:125 | MaterialRow.tsx |

#### Summaries — 3 call sites (1 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.summaries.list` | `GET` | `/api/summaries` | — | `Summary[]` | summaries.py:56 | **none** |
| `endpoints.summaries.generate` | `POST` | `/api/summaries` | `{unit_ids}` | `SummaryGenerateResponse` | summaries.py:37 | Subject.tsx, Unit.tsx |
| `endpoints.summaries.remove` | `DELETE` | `/api/summaries/{}` | — | `{ ok: boolean }` | summaries.py:74 | **none** |

#### Quizzes — 5 call sites (4 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.quizzes.generate` | `POST` | `/api/quizzes` | `{unit_id, num_questions}` | `Quiz` | quizzes.py:24 | useQuiz.ts |
| `endpoints.quizzes.analytics` | `GET` | `/api/quizzes/analytics` | — | `QuizAnalytics` | quizzes.py:87 | **none** |
| `endpoints.quizzes.history` | `GET` | `/api/quizzes/history` | — | `QuizHistoryItem[]` | quizzes.py:72 | QuizHistory.tsx, Quiz.tsx |
| `endpoints.quizzes.historyCreate` | `POST` | `/api/quizzes/history` | `d` | `QuizHistoryItem \| null` | quizzes.py:105 | Quiz.tsx |
| `endpoints.quizzes.attempt` | `POST` | `/api/quizzes/{}/attempt` | `{ answers }` | `QuizAttemptResult` | quizzes.py:40 | useQuiz.ts |

#### Study plans — 4 call sites (3 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.studyPlans.list` | `GET` | `/api/study-plans` | — | `StudyPlan[]` | study_plans.py:31 | Settings.tsx, StudyPlans.tsx |
| `endpoints.studyPlans.create` | `POST` | `/api/study-plans` | `d` | `StudyPlan` | study_plans.py:45 | StudyPlans.tsx |
| `endpoints.studyPlans.delete` | `DELETE` | `/api/study-plans/{}` | — | `{ ok: boolean }` | study_plans.py:58 | StudyPlans.tsx |
| `endpoints.studyPlans.get` | `GET` | `/api/study-plans/{}` | — | `StudyPlan` | study_plans.py:37 | **none** |

#### Flashcards — 12 call sites (8 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.flashcards.list` | `GET` | `/api/flashcard-decks` | — | `FlashcardDeck[]` | flashcards.py:55 | Flashcards.tsx, Settings.tsx |
| `endpoints.flashcards.create` | `POST` | `/api/flashcard-decks` | `d` | `FlashcardDeck` | flashcards.py:76 | Flashcards.tsx |
| `endpoints.flashcards.due` | `GET` | `/api/flashcard-decks/due` | — | `{ items: DueFlashcard[]; count: number }` | flashcards.py:35 | **none** |
| `endpoints.flashcards.dueCounts` | `GET` | `/api/flashcard-decks/due-counts` | — | `{ counts: Record<string, number> }` | flashcards.py:45 | Flashcards.tsx |
| `endpoints.flashcards.delete` | `DELETE` | `/api/flashcard-decks/{}` | — | `{ ok: boolean }` | flashcards.py:97 | Flashcards.tsx |
| `endpoints.flashcards.get` | `GET` | `/api/flashcard-decks/{}` | — | `FlashcardDeck` | flashcards.py:68 | Flashcards.tsx |
| `endpoints.flashcards.update` | `PUT` | `/api/flashcard-decks/{}` | `d` | `FlashcardDeck` | flashcards.py:85 | **none** |
| `endpoints.flashcards.cards` | `GET` | `/api/flashcard-decks/{}/cards` | — | `Flashcard[]` | flashcards.py:111 | **none** |
| `endpoints.flashcards.addCard` | `POST` | `/api/flashcard-decks/{}/cards` | `d` | `Flashcard` | flashcards.py:118 | Flashcards.tsx |
| `endpoints.flashcards.deleteCard` | `DELETE` | `/api/flashcard-decks/{}/cards/{}` | — | `{ ok: boolean }` | flashcards.py:141 | **none** |
| `endpoints.flashcards.updateCard` | `PUT` | `/api/flashcard-decks/{}/cards/{}` | `d` | `Flashcard` | flashcards.py:129 | Flashcards.tsx |
| `endpoints.flashcards.review` | `POST` | `/api/flashcard-decks/{}/cards/{}/review` | `{ grade },` | `{ ok: boolean; schedule: FlashcardSchedule }` | flashcards.py:151 | Flashcards.tsx |

#### Grades — 12 call sites (8 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.grades.list` | `GET` | `/api/grades` | — | `Grade[]` | grades.py:37 | Analytics.tsx, Grades.tsx +1 |
| `endpoints.grades.create` | `POST` | `/api/grades` | `d` | `Grade` | grades.py:49 | Grades.tsx |
| `endpoints.grades.calculate` | `POST` | `/api/grades/calculate` | `{course_id}` | `GradeCalculateResult` | grades.py:124 | **none** |
| `endpoints.grades.byCourse` | `GET` | `/api/grades/courses/{}` | — | `Grade[]` | grades.py:42 | **none** |
| `endpoints.grades.weights` | `GET` | `/api/grades/courses/{}/weights` | — | `CourseWeight[]` | grades.py:84 | Grades.tsx |
| `endpoints.grades.gpa` | `GET` | `/api/grades/gpa` | — | `GPAResponse` | grades.py:153 | Analytics.tsx, Grades.tsx +1 |
| `endpoints.grades.neededOnFinal` | `POST` | `/api/grades/needed-on-final` | `d` | `NeededOnFinalResponse` | grades.py:184 | Grades.tsx |
| `endpoints.grades.createWeight` | `POST` | `/api/grades/weights` | `d` | `CourseWeight` | grades.py:89 | Grades.tsx |
| `endpoints.grades.deleteWeight` | `DELETE` | `/api/grades/weights/{}` | — | `{ ok: boolean }` | grades.py:110 | Grades.tsx |
| `endpoints.grades.updateWeight` | `PUT` | `/api/grades/weights/{}` | `d` | `CourseWeight` | grades.py:98 | **none** |
| `endpoints.grades.delete` | `DELETE` | `/api/grades/{}` | — | `{ ok: boolean }` | grades.py:70 | Grades.tsx |
| `endpoints.grades.update` | `PUT` | `/api/grades/{}` | `d` | `Grade` | grades.py:58 | **none** |

#### Courses — 14 call sites (11 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.courses.list` | `GET` | `/api/courses` | — | `Course[]` | courses.py:68 | QuickCapture.tsx, MaterialUpload.tsx +8 |
| `endpoints.courses.create` | `POST` | `/api/courses` | `d` | `Course` | courses.py:127 | Grades.tsx |
| `endpoints.courses.resources` | `GET` | `/api/courses/resources` | — | `AcademicResource[]` | courses.py:91 | AcademicResourcesGrid.tsx |
| `endpoints.courses.syncKb` | `POST` | `/api/courses/sync-kb` | — | `CourseSyncResult` | courses.py:389 | Courses.tsx |
| `endpoints.courses.syncStatus` | `GET` | `/api/courses/sync-status` | — | `CourseSyncStatus` | courses.py:79 | Courses.tsx |
| `endpoints.courses.delete` | `DELETE` | `/api/courses/{}` | — | `{ ok: boolean }` | courses.py:162 | **none** |
| `endpoints.courses.get` | `GET` | `/api/courses/{}` | — | `Course` | courses.py:100 | **none** |
| `endpoints.courses.update` | `PUT` | `/api/courses/{}` | `d` | `Course` | courses.py:138 | MaterialUpload.tsx |
| `endpoints.courses.content` | `GET` | `/api/courses/{}/content` | — | `CourseContentResponse` | courses.py:195 | CourseDetail.tsx, Schedule.tsx |
| `endpoints.courses.documents` | `GET` | `/api/courses/{}/documents` | — | `CourseDocument[]` | courses.py:184 | **none** |
| `endpoints.courses.gaps` | `GET` | `/api/courses/{}/gaps` | — | `CourseGapsResponse` | courses.py:276 | CourseDetail.tsx |
| `endpoints.courses.analyzeGaps` | `POST` | `/api/courses/{}/gaps/analyze` | — | `CourseGapsResponse` | courses.py:300 | CourseDetail.tsx |
| `endpoints.courses.gapHistory` | `GET` | `/api/courses/{}/gaps/history` | — | `GapHistoryResponse` | courses.py:319 | CourseDetail.tsx |
| `endpoints.courses.resync` | `POST` | `/api/courses/{}/resync` | — | `CourseResyncResult` | courses.py:336 | CourseDetail.tsx |

#### Assignments — 8 call sites (5 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.assignments.list` | `GET` | `/api/assignments` | — | `Assignment[]` | assignments.py:36 | Assignments.tsx, Dashboard.tsx +2 |
| `endpoints.assignments.create` | `POST` | `/api/assignments` | `d` | `Assignment` | assignments.py:58 | QuickCapture.tsx, SyllabusImport.tsx |
| `endpoints.assignments.delete` | `DELETE` | `/api/assignments/{}` | — | `{ ok: boolean }` | assignments.py:184 | **none** |
| `endpoints.assignments.update` | `PUT` | `/api/assignments/{}` | `d` | `Assignment` | assignments.py:67 | **none** |
| `endpoints.assignments.attach` | `POST` | `/api/assignments/{}/attachment` | — | _untyped_ | assignments.py:110 | Assignments.tsx |
| `endpoints.assignments.complete` | `POST` | `/api/assignments/{}/complete` | — | `Assignment` | assignments.py:96 | Assignments.tsx |
| `endpoints.assignments.setStatus` | `POST` | `/api/assignments/{}/status` | `{ status }` | `Assignment` | assignments.py:79 | Assignments.tsx |
| `endpoints.assignments.byCourse` | `GET` | `/api/courses/{}/assignments` | — | `Assignment[]` | assignments.py:53 | **none** |

#### Exams — 3 call sites (2 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.exams.byCourse` | `GET` | `/api/courses/{}/exams` | — | `Exam[]` | assignments.py:179 | **none** |
| `endpoints.exams.list` | `GET` | `/api/exams` | — | `Exam[]` | assignments.py:174 | Dashboard.tsx, Exams.tsx +1 |
| `endpoints.exams.create` | `POST` | `/api/exams` | `d` | `Exam` | assignments.py:204 | Exams.tsx |

#### Notes — 6 call sites (5 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.notes.byCourse` | `GET` | `/api/courses/{}/notes` | — | `Note[]` | notes.py:127 | **none** |
| `endpoints.notes.list` | `GET` | `/api/notes` | — | `Note[]` | notes.py:118 | Flashcards.tsx, Notes.tsx +2 |
| `endpoints.notes.create` | `POST` | `/api/notes` | `d` | `Note` | notes.py:132 | Notes.tsx |
| `endpoints.notes.delete` | `DELETE` | `/api/notes/{}` | — | `{ ok: boolean }` | notes.py:169 | Notes.tsx |
| `endpoints.notes.update` | `PUT` | `/api/notes/{}` | `d` | `Note` | notes.py:144 | Notes.tsx |
| `endpoints.notes.pin` | `PUT` | `/api/notes/{}/pin` | `{}` | `{ id: number; pinned: boolean }` | notes.py:158 | Notes.tsx |

#### Tasks — 4 call sites (4 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.tasks.list` | `GET` | `/api/tasks` | — | `Task[]` | tasks.py:21 | Dashboard.tsx, LifePlannerDashboard.tsx +3 |
| `endpoints.tasks.create` | `POST` | `/api/tasks` | `d` | `Task` | tasks.py:26 | TaskList.tsx, TaskCreateModal.tsx |
| `endpoints.tasks.delete` | `DELETE` | `/api/tasks/{}` | — | `{ ok: boolean }` | tasks.py:47 | TaskList.tsx |
| `endpoints.tasks.update` | `PUT` | `/api/tasks/{}` | `d` | `Task` | tasks.py:35 | TaskList.tsx, TaskCreateModal.tsx +3 |

#### Reminders — 3 call sites (2 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.reminders.list` | `GET` | `/api/reminders` | — | `Reminder[]` | tasks.py:58 | RemindersList.tsx, LifePlannerDashboard.tsx |
| `endpoints.reminders.create` | `POST` | `/api/reminders` | `d` | `Reminder` | tasks.py:63 | **none** |
| `endpoints.reminders.update` | `PUT` | `/api/reminders/{}` | `d` | `Reminder` | tasks.py:72 | LifePlannerDashboard.tsx |

#### Goals — 6 call sites (5 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.goals.list` | `GET` | `/api/goals` | — | `Goal[]` | notes.py:191 | GoalTracker.tsx, Goals.tsx +3 |
| `endpoints.goals.byHabit` | `GET` | `/api/goals` | — | `Goal[]` | notes.py:191 | **none** |
| `endpoints.goals.create` | `POST` | `/api/goals` | `d` | `Goal` | notes.py:199 | Goals.tsx, GoalsSetting.tsx |
| `endpoints.goals.delete` | `DELETE` | `/api/goals/{}` | — | `{ ok: boolean }` | notes.py:180 | Goals.tsx, GoalsSetting.tsx |
| `endpoints.goals.update` | `PUT` | `/api/goals/{}` | `d` | `Goal` | notes.py:208 | Goals.tsx, GoalsSetting.tsx |
| `endpoints.goals.complete` | `POST` | `/api/goals/{}/complete` | — | `Goal` | notes.py:220 | Goals.tsx, GoalsSetting.tsx +1 |

#### Habits — 21 call sites (18 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.habits.logToday` | `POST` | `/api/habit-logs` | `{habit_id, date, completed}` | `HabitLog` | habits.py:184 | FhHabitHeatmaps.tsx, HabitTracker.tsx +1 |
| `endpoints.habits.logHabit` | `POST` | `/api/habit-logs` | `{habit_id, date, completed}` | `HabitLog` | habits.py:184 | HtDailyBadHabits.tsx, HtDailyGoodHabits.tsx |
| `endpoints.habits.calendar` | `GET` | `/api/habit-logs/calendar` | — | `HabitCalendarDay[]` | habits.py:227 | HtCompletedCalendar.tsx, useHabitTrackerData.ts +1 |
| `endpoints.habits.reorder` | `POST` | `/api/habit-logs/reorder` | `{log_ids}` | `{ ok: boolean; reordered: number }` | habits.py:265 | HtCompletedCalendar.tsx, HabitLogs.tsx |
| `endpoints.habits.deleteLog` | `DELETE` | `/api/habit-logs/{}` | — | `{ ok: boolean }` | habits.py:217 | HabitLogs.tsx, VaultDashboard.tsx |
| `endpoints.habits.updateLog` | `PUT` | `/api/habit-logs/{}` | `d` | `HabitLog` | habits.py:205 | HabitLogs.tsx |
| `endpoints.habits.list` | `GET` | `/api/habits` | — | `Habit[]` | habits.py:18 | Sidebar.tsx, ArchiveHabits.tsx +6 |
| `endpoints.habits.byType` | `GET` | `/api/habits` | — | `Habit[]` | habits.py:18 | **none** |
| `endpoints.habits.create` | `POST` | `/api/habits` | `d` | `Habit` | habits.py:98 | FhCreateModals.tsx, HtHabitModal.tsx +1 |
| `endpoints.habits.bad` | `GET` | `/api/habits/bad` | — | `Habit[]` | habits.py:42 | useHabitTrackerData.ts |
| `endpoints.habits.good` | `GET` | `/api/habits/good` | — | `Habit[]` | habits.py:32 | useHabitTrackerData.ts |
| `endpoints.habits.heatmaps` | `GET` | `/api/habits/heatmaps` | — | `Record<string, HabitHeatmap>` | habits.py:83 | VaultDashboard.tsx |
| `endpoints.habits.today` | `GET` | `/api/habits/today` | — | `HabitTodayItem[]` | habits.py:52 | useHabitTrackerData.ts |
| `endpoints.habits.delete` | `DELETE` | `/api/habits/{}` | — | `{ ok: boolean }` | habits.py:131 | ArchiveHabits.tsx, HabitTracker.tsx |
| `endpoints.habits.update` | `PUT` | `/api/habits/{}` | `d` | `Habit` | habits.py:107 | **none** |
| `endpoints.habits.archive` | `POST` | `/api/habits/{}/archive` | `d ?? {}` | `Habit` | habits.py:141 | **none** |
| `endpoints.habits.setGoal` | `PUT` | `/api/habits/{}/goal` | `{ goal }` | `Habit` | habits.py:119 | FhHabitHeatmaps.tsx |
| `endpoints.habits.heatmap` | `GET` | `/api/habits/{}/heatmap` | — | `HabitHeatmap` | habits.py:324 | HabitReport.tsx, VaultDashboard.tsx |
| `endpoints.habits.logs` | `GET` | `/api/habits/{}/logs` | — | `HabitLog[]` | habits.py:179 | HtDailyBadHabits.tsx, HabitLogs.tsx +1 |
| `endpoints.habits.stats` | `GET` | `/api/habits/{}/stats` | — | `HabitStats` | habits.py:281 | Sidebar.tsx, HabitLogs.tsx +2 |
| `endpoints.habits.unarchive` | `POST` | `/api/habits/{}/unarchive` | — | `Habit` | habits.py:164 | ArchiveHabits.tsx |

#### Pomodoro — 2 call sites (2 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.pomodoro.list` | `GET` | `/api/pomodoro-sessions` | — | `PomodoroSession[]` | pomodoro.py:13 | Pomodoro.tsx, Settings.tsx |
| `endpoints.pomodoro.create` | `POST` | `/api/pomodoro-sessions` | `d` | `PomodoroSession` | pomodoro.py:18 | HtPomodoro.tsx, Pomodoro.tsx |

#### Daily logs — 5 call sites (3 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.dailyLogs.list` | `GET` | `/api/daily-logs` | — | `DailyLog[]` | daily_logs.py:14 | TodayCaptures.tsx |
| `endpoints.dailyLogs.create` | `POST` | `/api/daily-logs` | `d` | `DailyLog` | daily_logs.py:19 | LifePlannerDashboard.tsx |
| `endpoints.dailyLogs.stats` | `GET` | `/api/daily-logs/stats` | — | `DailyLogStats` | daily_logs.py:61 | LifePlannerDashboard.tsx |
| `endpoints.dailyLogs.delete` | `DELETE` | `/api/daily-logs/{}` | — | `{ ok: boolean }` | daily_logs.py:51 | **none** |
| `endpoints.dailyLogs.update` | `PUT` | `/api/daily-logs/{}` | `d` | `DailyLog` | daily_logs.py:39 | **none** |

#### Events — 5 call sites (2 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.events.list` | `GET` | `/api/events` | — | `LifePlannerEvent[]` | events.py:14 | **none** |
| `endpoints.events.create` | `POST` | `/api/events` | `d` | `LifePlannerEvent` | events.py:19 | **none** |
| `endpoints.events.today` | `GET` | `/api/events/today` | — | `LifePlannerEvent[]` | events.py:50 | LifePlannerDashboard.tsx |
| `endpoints.events.delete` | `DELETE` | `/api/events/{}` | — | `{ ok: boolean }` | events.py:40 | **none** |
| `endpoints.events.update` | `PUT` | `/api/events/{}` | `d` | `LifePlannerEvent` | events.py:28 | LifePlannerDashboard.tsx |

#### Life planner — 2 call sites (1 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.lifePlanner.summary` | `GET` | `/api/life-planner/summary` | — | `LifePlannerSummary` | life_planner.py:14 | LifePlannerDashboard.tsx |
| `endpoints.lifePlanner.quickTasks` | `GET` | `/api/quick-tasks` | — | `QuickTask[]` | life_planner.py:72 | **none** |

#### Eisenhower — 2 call sites (2 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.eisenhower.matrix` | `GET` | `/api/eisenhower/matrix` | — | `EisenhowerMatrix` | eisenhower.py:18 | LifePlannerDashboard.tsx |
| `endpoints.eisenhower.completeTask` | `POST` | `/api/eisenhower/tasks/{}/complete` | — | `Task` | eisenhower.py:48 | LifePlannerDashboard.tsx |

#### Fitness — 6 call sites (6 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.fitness.goals` | `GET` | `/api/fitness-goals` | — | `FitnessGoal[]` | fitness.py:84 | Fitness.tsx |
| `endpoints.fitness.createGoal` | `POST` | `/api/fitness-goals` | `{user_id}` | `FitnessGoal` | fitness.py:89 | Fitness.tsx |
| `endpoints.fitness.updateGoal` | `PUT` | `/api/fitness-goals/{}` | `{user_id}` | `FitnessGoal` | fitness.py:98 | Fitness.tsx |
| `endpoints.fitness.weekActuals` | `GET` | `/api/fitness/week-actuals` | — | `WeekActualsResponse` | fitness.py:44 | FhWeeklySplit.tsx |
| `endpoints.fitness.workouts` | `GET` | `/api/workouts` | — | `Workout[]` | fitness.py:39 | useFitnessHubData.ts, Fitness.tsx |
| `endpoints.fitness.createWorkout` | `POST` | `/api/workouts` | `{user_id}` | `Workout` | fitness.py:64 | FhWeeklySplit.tsx, Fitness.tsx |

#### Fitness hub — 24 call sites (11 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.fitnessHub.dietPlans` | `GET` | `/api/diet-plans` | — | `DietPlan[]` | fitness.py:319 | useFitnessHubData.ts |
| `endpoints.fitnessHub.createDietPlan` | `POST` | `/api/diet-plans` | `{user_id}` | `DietPlan` | fitness.py:329 | **none** |
| `endpoints.fitnessHub.activeDietPlan` | `GET` | `/api/diet-plans/active` | — | `DietPlan \| null` | fitness.py:324 | **none** |
| `endpoints.fitnessHub.updateDietPlan` | `PUT` | `/api/diet-plans/{}` | `{user_id}` | `DietPlan` | fitness.py:340 | **none** |
| `endpoints.fitnessHub.exercises` | `GET` | `/api/exercises` | — | `Exercise[]` | fitness.py:121 | useFitnessHubData.ts |
| `endpoints.fitnessHub.createExercise` | `POST` | `/api/exercises` | `{user_id}` | `Exercise` | fitness.py:132 | FhCreateModals.tsx |
| `endpoints.fitnessHub.deleteExercise` | `DELETE` | `/api/exercises/{}` | — | `{ ok: boolean }` | fitness.py:153 | **none** |
| `endpoints.fitnessHub.updateExercise` | `PUT` | `/api/exercises/{}` | `{user_id}` | `Exercise` | fitness.py:141 | **none** |
| `endpoints.fitnessHub.expenses` | `GET` | `/api/expenses` | — | `Expense[]` | fitness.py:252 | useFitnessHubData.ts |
| `endpoints.fitnessHub.createExpense` | `POST` | `/api/expenses` | `{user_id}` | `Expense` | fitness.py:262 | FhCreateModals.tsx |
| `endpoints.fitnessHub.expensesSummary` | `GET` | `/api/expenses/summary` | — | `ExpenseSummary` | fitness.py:257 | **none** |
| `endpoints.fitnessHub.deleteExpense` | `DELETE` | `/api/expenses/{}` | — | `{ ok: boolean }` | fitness.py:271 | FitnessHubDashboard.tsx |
| `endpoints.fitnessHub.summary` | `GET` | `/api/fitness-hub/summary` | — | `FitnessHubSummary` | fitness_hub.py:16 | useFitnessHubData.ts |
| `endpoints.fitnessHub.muscleGroups` | `GET` | `/api/muscle-groups` | — | `MuscleGroup[]` | fitness.py:164 | useFitnessHubData.ts |
| `endpoints.fitnessHub.createMuscleGroup` | `POST` | `/api/muscle-groups` | `{user_id}` | `MuscleGroup` | fitness.py:169 | FhCreateModals.tsx |
| `endpoints.fitnessHub.muscleGroupExercises` | `GET` | `/api/muscle-groups/{}/exercises` | — | `Exercise[]` | fitness.py:200 | FhMuscleGroupGrid.tsx |
| `endpoints.fitnessHub.personalRecords` | `GET` | `/api/personal-records` | — | `PersonalRecord[]` | fitness.py:282 | **none** |
| `endpoints.fitnessHub.createPersonalRecord` | `POST` | `/api/personal-records` | `{user_id}` | `PersonalRecord` | fitness.py:287 | **none** |
| `endpoints.fitnessHub.membership` | `GET` | `/api/users/{}/membership` | — | `Membership` | fitness.py:386 | **none** |
| `endpoints.fitnessHub.weightGoal` | `GET` | `/api/users/{}/weight-goal` | — | `WeightGoal` | fitness.py:365 | **none** |
| `endpoints.fitnessHub.updateWeightGoal` | `PUT` | `/api/users/{}/weight-goal` | `{initial_weight, current_weight, target_weight}` | `WeightGoal` | fitness.py:373 | FhCreateModals.tsx |
| `endpoints.fitnessHub.workoutSplits` | `GET` | `/api/workout-splits` | — | `WorkoutSplit[]` | fitness.py:209 | **none** |
| `endpoints.fitnessHub.createWorkoutSplit` | `POST` | `/api/workout-splits` | `{user_id}` | `WorkoutSplit` | fitness.py:220 | **none** |
| `endpoints.fitnessHub.updateWorkoutSplit` | `PUT` | `/api/workout-splits/{}` | `{user_id}` | `WorkoutSplit` | fitness.py:229 | **none** |

#### Journal — 4 call sites (4 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.journal.list` | `GET` | `/api/journal-entries` | — | `JournalEntry[]` | journal.py:13 | TodayCaptures.tsx, Journal.tsx +1 |
| `endpoints.journal.create` | `POST` | `/api/journal-entries` | `{user_id}` | `JournalEntry` | journal.py:18 | Journal.tsx |
| `endpoints.journal.delete` | `DELETE` | `/api/journal-entries/{}` | — | `{ ok: boolean }` | journal.py:40 | Journal.tsx |
| `endpoints.journal.update` | `PUT` | `/api/journal-entries/{}` | `{user_id}` | `JournalEntry` | journal.py:27 | Journal.tsx |

#### Quests — 5 call sites (5 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.quests.list` | `GET` | `/api/quests` | — | `Quest[]` | quests.py:16 | QuestCenter.tsx, WeeklyCalendar.tsx +3 |
| `endpoints.quests.create` | `POST` | `/api/quests` | `{user_id}` | `Quest` | quests.py:33 | QuestCreateForm.tsx, Quests.tsx |
| `endpoints.quests.delete` | `DELETE` | `/api/quests/{}` | — | `{ ok: boolean }` | quests.py:120 | QuestCard.tsx, Quests.tsx |
| `endpoints.quests.update` | `PUT` | `/api/quests/{}` | `{user_id}` | `Quest` | quests.py:42 | QuestCreateForm.tsx |
| `endpoints.quests.complete` | `POST` | `/api/quests/{}/complete` | — | `Quest` | quests.py:54 | StatusWindowWidget.tsx, QuestCard.tsx +1 |

#### Quest centre — 8 call sites (7 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.questCentre.board` | `GET` | `/api/quest-centre/board` | — | `QuestCentreBoard` | quest_centre.py:117 | useFitnessHubData.ts, Missions.tsx +1 |
| `endpoints.questCentre.calendar` | `GET` | `/api/quest-centre/calendar` | — | `QuestCentreCalendar` | quest_centre.py:93 | WeeklyCalendar.tsx, useQuestCentreData.ts |
| `endpoints.questCentre.gamification` | `GET` | `/api/quest-centre/gamification` | — | `GamificationProfile` | quest_centre.py:168 | useQuestCentreData.ts |
| `endpoints.questCentre.lifeAreas` | `GET` | `/api/quest-centre/life-areas` | — | `QuestCentreLifeArea[]` | quest_centre.py:62 | useQuestCentreData.ts, QuestCentreDashboard.tsx |
| `endpoints.questCentre.priorityWindow` | `GET` | `/api/quest-centre/priority-window` | — | `PriorityWindow` | quest_centre.py:39 | useQuestCentreData.ts |
| `endpoints.questCentre.progress` | `GET` | `/api/quest-centre/progress` | — | `ProgressReport` | quest_centre.py:33 | useHabitTrackerData.ts, useQuestCentreData.ts |
| `endpoints.questCentre.quickActions` | `GET` | `/api/quest-centre/quick-actions` | — | `QuickActionsResponse` | quest_centre.py:45 | **none** |
| `endpoints.questCentre.statusWindow` | `GET` | `/api/quest-centre/status-window` | — | `StatusWindow` | quest_centre.py:27 | useQuestCentreData.ts |

#### Characters — 2 call sites (2 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.characters.get` | `GET` | `/api/characters/{}` | — | `Character` | characters.py:16 | RewardCenter.tsx, Character.tsx +2 |
| `endpoints.characters.addXp` | `POST` | `/api/characters/{}/xp` | `{ amount }` | `Character` | characters.py:45 | Character.tsx |

#### Habit tracker — 2 call sites (2 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.habitTracker.statusWindow` | `GET` | `/api/habit-tracker/status-window` | — | `HabitTrackerStatusWindow` | habit_tracker.py:19 | useHabitTrackerData.ts |
| `endpoints.habitTracker.summary` | `GET` | `/api/habit-tracker/summary` | — | `HabitTrackerSummary` | habit_tracker.py:64 | useHabitTrackerData.ts |

#### Rewards — 6 call sites (6 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.rewards.list` | `GET` | `/api/rewards` | — | `Reward[]` | rewards.py:19 | RewardCenter.tsx, Rewards.tsx |
| `endpoints.rewards.create` | `POST` | `/api/rewards` | `{user_id}` | `Reward` | rewards.py:30 | RewardCreateForm.tsx, Rewards.tsx |
| `endpoints.rewards.claimed` | `GET` | `/api/rewards/claimed` | — | `Reward[]` | rewards.py:95 | RewardCenter.tsx, RPGDashboard.tsx +1 |
| `endpoints.rewards.delete` | `DELETE` | `/api/rewards/{}` | — | `{ ok: boolean }` | rewards.py:51 | RewardCenter.tsx, Rewards.tsx |
| `endpoints.rewards.update` | `PUT` | `/api/rewards/{}` | `d` | `Reward` | rewards.py:39 | RewardCreateForm.tsx |
| `endpoints.rewards.claim` | `POST` | `/api/rewards/{}/claim` | — | `Reward` | rewards.py:61 | HtRewards.tsx, RewardCenter.tsx +1 |

#### Missions — 11 call sites (10 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.missions.deleteTask` | `DELETE` | `/api/mission-tasks/{}` | — | `{ ok: boolean }` | missions.py:148 | MissionCard.tsx |
| `endpoints.missions.updateTask` | `PUT` | `/api/mission-tasks/{}` | `d` | `MissionTask` | missions.py:136 | MissionCard.tsx |
| `endpoints.missions.list` | `GET` | `/api/missions` | — | `Mission[]` | missions.py:23 | MissionCenter.tsx, WeeklyCalendar.tsx +2 |
| `endpoints.missions.create` | `POST` | `/api/missions` | `{user_id}` | `Mission` | missions.py:37 | MissionCreateForm.tsx, Missions.tsx |
| `endpoints.missions.delete` | `DELETE` | `/api/missions/{}` | — | `{ ok: boolean }` | missions.py:58 | MissionCard.tsx, Missions.tsx |
| `endpoints.missions.update` | `PUT` | `/api/missions/{}` | `d` | `Mission` | missions.py:46 | MissionCreateForm.tsx |
| `endpoints.missions.complete` | `POST` | `/api/missions/{}/complete` | — | `Mission` | missions.py:68 | MissionCard.tsx |
| `endpoints.missions.linked` | `GET` | `/api/missions/{}/linked` | — | `Quest[]` | missions.py:88 | **none** |
| `endpoints.missions.listTasks` | `GET` | `/api/missions/{}/tasks` | — | `MissionTask[]` | missions.py:122 | MissionCard.tsx, Missions.tsx |
| `endpoints.missions.createTask` | `POST` | `/api/missions/{}/tasks` | `d` | `MissionTask` | missions.py:127 | MissionCard.tsx |
| `endpoints.missions.vaultTasks` | `GET` | `/api/missions/{}/vault-tasks` | — | `MissionVaultTasksResponse` | missions.py:103 | MissionCard.tsx |

#### Schedule — 4 call sites (4 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.schedule.list` | `GET` | `/api/schedule` | — | `ScheduleEvent[]` | schedule_events.py:17 | WeeklyCalendar.tsx, RPGDashboard.tsx +2 |
| `endpoints.schedule.create` | `POST` | `/api/schedule` | `{user_id}` | `ScheduleEvent` | schedule_events.py:28 | WeeklyCalendar.tsx, Schedule.tsx |
| `endpoints.schedule.delete` | `DELETE` | `/api/schedule/{}` | — | `{ ok: boolean }` | schedule_events.py:49 | Schedule.tsx |
| `endpoints.schedule.update` | `PUT` | `/api/schedule/{}` | `d` | `ScheduleEvent` | schedule_events.py:37 | WeeklyCalendar.tsx |

#### Projects — 10 call sites (8 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.projects.createTask` | `POST` | `/api/project-tasks` | `d` | `ProjectTask` | projects.py:49 | ProjectDetail.tsx |
| `endpoints.projects.deleteTask` | `DELETE` | `/api/project-tasks/{}` | — | `{ ok: boolean }` | projects.py:80 | **none** |
| `endpoints.projects.updateTask` | `PUT` | `/api/project-tasks/{}` | `d` | `ProjectTask` | projects.py:58 | ProjectDetail.tsx |
| `endpoints.projects.list` | `GET` | `/api/projects` | — | `Project[]` | projects.py:17 | Projects.tsx, Settings.tsx +1 |
| `endpoints.projects.create` | `POST` | `/api/projects` | `d` | `Project` | projects.py:22 | ProjectModal.tsx, Projects.tsx |
| `endpoints.projects.summaries` | `GET` | `/api/projects/summaries` | — | `Record<string, ProjectSummary>` | projects.py:90 | VaultDashboard.tsx |
| `endpoints.projects.delete` | `DELETE` | `/api/projects/{}` | — | `{ ok: boolean }` | projects.py:70 | Projects.tsx |
| `endpoints.projects.update` | `PUT` | `/api/projects/{}` | `d` | `Project` | projects.py:31 | ProjectModal.tsx, Projects.tsx |
| `endpoints.projects.summary` | `GET` | `/api/projects/{}/summary` | — | `ProjectSummary` | projects.py:130 | **none** |
| `endpoints.projects.tasks` | `GET` | `/api/projects/{}/tasks` | — | `ProjectTask[]` | projects.py:44 | ProjectDetail.tsx |

#### Life areas — 6 call sites (5 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.lifeAreas.list` | `GET` | `/api/life-areas` | — | `LifeArea[]` | life_areas.py:14 | Character.tsx, LifeAreas.tsx +3 |
| `endpoints.lifeAreas.create` | `POST` | `/api/life-areas` | `d` | `LifeArea` | life_areas.py:19 | LifeAreas.tsx |
| `endpoints.lifeAreas.delete` | `DELETE` | `/api/life-areas/{}` | — | `{ ok: boolean }` | life_areas.py:40 | LifeAreas.tsx |
| `endpoints.lifeAreas.update` | `PUT` | `/api/life-areas/{}` | `d` | `LifeArea` | life_areas.py:28 | LifeAreasGridQC.tsx, LifeAreaModal.tsx +1 |
| `endpoints.lifeAreas.complete` | `POST` | `/api/life-areas/{}/complete` | — | `LifeArea` | life_areas.py:62 | LifeAreasGridQC.tsx |
| `endpoints.lifeAreas.goals` | `GET` | `/api/life-areas/{}/goals` | — | `Goal[]` | life_areas.py:50 | **none** |

#### Users — 1 call sites (0 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.users.gamification` | `GET` | `/api/quest-centre/gamification` | — | `GamificationProfile` | quest_centre.py:168 | **none** |

#### Leaderboard — 1 call sites (1 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.leaderboard.list` | `GET` | `/api/leaderboard` | — | `LeaderboardResponse` | leaderboard.py:20 | Leaderboard.tsx, Today.tsx |

#### Analytics — 3 call sites (3 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.analytics.heatmap` | `GET` | `/api/analytics/heatmap` | — | `HeatmapDay[]` | analytics.py:23 | Analytics.tsx |
| `endpoints.analytics.summary` | `GET` | `/api/analytics/summary` | — | `AnalyticsSummary` | analytics.py:13 | Analytics.tsx |
| `endpoints.analytics.weeklyFocus` | `GET` | `/api/analytics/weekly-focus` | — | `WeeklyFocus[]` | analytics.py:18 | Analytics.tsx |

#### Enrollment — 2 call sites (2 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.enrollment.summary` | `GET` | `/api/enrollment/summary` | — | `EnrollmentSummary` | enrollment.py:15 | QuickCapture.tsx, CurriculumSection.tsx +4 |
| `endpoints.enrollment.update` | `PUT` | `/api/profile/enrollment` | `d` | `{ user: User }` | profile.py:68 | CompleteProfile.tsx |

#### Admin — 6 call sites (6 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.admin.createInstitution` | `POST` | `/api/curriculum/institutions` | `d` | `Institution` | curriculum.py:164 | InstitutionForm.tsx |
| `endpoints.admin.allInstitutions` | `GET` | `/api/curriculum/institutions/admin/all` | — | `Institution[]` | curriculum.py:156 | Admin.tsx |
| `endpoints.admin.createProgram` | `POST` | `/api/curriculum/institutions/{}/programs` | `d` | `Program` | curriculum.py:195 | ProgramForm.tsx |
| `endpoints.admin.toggleInstitution` | `PATCH` | `/api/curriculum/institutions/{}/status` | — | `{ ok: boolean; is_active: boolean }` | curriculum.py:177 | Admin.tsx |
| `endpoints.admin.createSubject` | `POST` | `/api/curriculum/programs/{}/subjects` | `d` | `Subject` | curriculum.py:216 | SubjectForm.tsx |
| `endpoints.admin.createUnit` | `POST` | `/api/curriculum/subjects/{}/units` | `d` | `CurriculumUnit` | curriculum.py:238 | UnitForm.tsx |

#### Google — 3 call sites (3 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.google.connect` | `GET` | `/api/auth/google` | — | `GoogleConnectResponse` | auth_google.py:20 | GoogleSyncCard.tsx |
| `endpoints.google.disconnect` | `POST` | `/api/auth/google/disconnect` | — | `{ connected: boolean }` | auth_google.py:161 | GoogleSyncCard.tsx |
| `endpoints.google.status` | `GET` | `/api/auth/google/status` | — | `GoogleStatus` | auth_google.py:156 | GoogleSyncCard.tsx, Settings.tsx |

#### Classroom — 2 call sites (2 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.classroom.assignments` | `GET` | `/api/classroom/assignments` | — | `ClassroomAssignmentsResponse` | classroom.py:29 | GoogleSyncCard.tsx |
| `endpoints.classroom.courses` | `GET` | `/api/classroom/courses` | — | `ClassroomCoursesResponse` | classroom.py:20 | GoogleSyncCard.tsx, Courses.tsx |

#### Gmail — 2 call sites (2 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.gmail.messages` | `GET` | `/api/gmail/messages` | — | `GmailMessage[]` | gmail.py:23 | GoogleSyncCard.tsx |
| `endpoints.gmail.unread` | `GET` | `/api/gmail/unread` | — | `GmailUnread` | gmail.py:15 | GoogleSyncCard.tsx |

#### Calendar sync — 1 call sites (1 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.calendarSync.events` | `GET` | `/api/calendar/events` | — | `CalendarSyncEvent[]` | calendar.py:18 | AcademicCalendar.tsx, GoogleSyncCard.tsx |

#### AI — 18 call sites (18 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.ai.budget` | `GET` | `/api/ai/budget` | — | `{ today: number; limit: number; remaining: number }` | ai.py:50 | Tutor.tsx |
| `endpoints.ai.chat` | `POST` | `/api/ai/chat` | `d` | `AIChatResponse` | ai.py:341 | AIChat.tsx |
| `endpoints.ai.complete` | `POST` | `/api/ai/complete` | `d` | `AICompleteResponse` | ai.py:192 | ai.ts |
| `endpoints.ai.flashcards` | `POST` | `/api/ai/flashcards` | `d` | `AIFlashcardsResponse` | ai.py:229 | Flashcards.tsx |
| `endpoints.ai.gradeAnswer` | `POST` | `/api/ai/grade-answer` | `d` | `AIGradeAnswerResponse` | ai.py:408 | Flashcards.tsx, Practice.tsx |
| `endpoints.ai.health` | `GET` | `/api/ai/health` | — | `AIHealth` | ai.py:27 | Flashcards.tsx, Quiz.tsx +3 |
| `endpoints.ai.insights` | `POST` | `/api/ai/insights` | `{ force }` | `AIInsightsResponse` | ai.py:323 | AiInsightsCard.tsx |
| `endpoints.ai.models` | `GET` | `/api/ai/models` | — | `AIClientModels` | ai.py:59 | Settings.tsx |
| `endpoints.ai.providers.list` | `GET` | `/api/ai/providers` | — | `AIProvidersResponse` | ai.py:96 | AIProviderSettings.tsx |
| `endpoints.ai.providers.create` | `POST` | `/api/ai/providers` | `d` | `AIProviderConfig` | ai.py:106 | AIProviderSettings.tsx |
| `endpoints.ai.providers.remove` | `DELETE` | `/api/ai/providers/{}` | — | `{ ok: boolean }` | ai.py:141 | AIProviderSettings.tsx |
| `endpoints.ai.providers.update` | `PUT` | `/api/ai/providers/{}` | `d` | `AIProviderConfig` | ai.py:121 | AIProviderSettings.tsx |
| `endpoints.ai.providers.setDefault` | `POST` | `/api/ai/providers/{}/default` | — | `AIProviderConfig` | ai.py:169 | AIProviderSettings.tsx |
| `endpoints.ai.providers.refreshModels` | `POST` | `/api/ai/providers/{}/refresh-models` | — | `AIProviderConfig` | ai.py:158 | AIProviderSettings.tsx |
| `endpoints.ai.providers.test` | `POST` | `/api/ai/providers/{}/test` | — | `AIProviderTestResult` | ai.py:152 | AIProviderSettings.tsx |
| `endpoints.ai.quiz` | `POST` | `/api/ai/quiz` | `{ content }` | `AIQuizResponse` | ai.py:212 | Quiz.tsx |
| `endpoints.ai.studyPlan` | `POST` | `/api/ai/study-plan` | `{exam_date}` | `AIStudyPlanResponse` | ai.py:259 | StudyPlans.tsx |
| `endpoints.ai.syllabus` | `POST` | `/api/ai/syllabus` | `{ text }` | `AISyllabusResponse` | ai.py:276 | SyllabusImport.tsx |

#### Global search — 1 call sites (1 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.search.global` | `POST` | `/api/search` | `{query}` | `GlobalSearchResponse` | search.py:197 | CommandPalette.tsx |

#### Vault — 4 call sites (4 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.vault.calendar` | `GET` | `/api/vault/calendar` | — | `VaultCalendar` | vault.py:92 | VaultDashboard.tsx |
| `endpoints.vault.database` | `GET` | `/api/vault/database` | — | `DatabaseCounts` | vault.py:173 | VaultDatabase.tsx |
| `endpoints.vault.summary` | `GET` | `/api/vault/summary` | — | `VaultSummary` | vault.py:16 | Sidebar.tsx, VaultDashboard.tsx |
| `endpoints.vault.tasks` | `GET` | `/api/vault/tasks` | — | `Task[]` | vault.py:67 | VaultDashboard.tsx |

#### Knowledge base — 205 call sites (171 referenced by app code, **1 broken**)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.kb.reindex.backfill` | `POST` | `/api/kb/admin/backfill` | — | `KbJob` | kb_reindex.py:72 | useKbLibrary.ts |
| `endpoints.kb.reindex.source` | `POST` | `/api/kb/admin/reindex` | — | `KbJob` | kb_reindex.py:29 | useKbSources.ts |
| `endpoints.kb.reindex.documents` | `POST` | `/api/kb/admin/reindex` | — | `KbJob` | kb_reindex.py:29 | **none** |
| `endpoints.kb.agents.run` | `POST` | `/api/kb/agents/run` | `{ request }` | `KbAgentRun` | kb_agents.py:28 | Phase10Panel.tsx |
| `endpoints.kb.agents.runs` | `GET` | `/api/kb/agents/runs` | — | `{ items: KbAgentRun[] }` | kb_agents.py:41 | Phase10Panel.tsx |
| `endpoints.kb.autoSubjects.detect` | `POST` | `/api/kb/auto-subjects/detect` | — | `KbAutoSubjectDetectResult` | kb_auto_subjects.py:28 | Subjects.tsx |
| `endpoints.kb.autoSubjects.preview` | `GET` | `/api/kb/auto-subjects/preview` | — | `KbAutoSubjectPreview` | kb_auto_subjects.py:15 | QuickCapture.tsx, Subjects.tsx |
| `endpoints.kb.automation.jobs` | `GET` | `/api/kb/automation/jobs` | — | `{ jobs: KbAutomationJob[] }` | kb_automation.py:33 | useKbMaintenance.ts |
| `endpoints.kb.automation.run` | `POST` | `/api/kb/automation/run` | `d` | `KbAutomationRunResult` | kb_automation.py:41 | useKbMaintenance.ts |
| `endpoints.kb.backup.export` | `GET` | `/api/kb/backup/export` | — | _untyped_ | **POST only** (D-2) | Settings.tsx |
| `endpoints.kb.backup.restore` | `POST` | `/api/kb/backup/restore` | — | _untyped_ | kb_backup.py:37 | Settings.tsx |
| `endpoints.kb.citations.list` | `GET` | `/api/kb/citations` | — | `{ items: KbCitation[]; total: number }` | kb_citations.py:20 | **none** |
| `endpoints.kb.citations.exportUrl` | `GET` | `/api/kb/citations/export` | — | _untyped_ | kb_citations.py:71 | useKbDocumentDetail.ts |
| `endpoints.kb.concepts.list` | `GET` | `/api/kb/concepts` | — | `{ items: KbConcept[]; total: number; page: number; page_size: number }` | kb_concepts.py:17 | ScheduleBlockModal.tsx, useKbDocumentDetail.ts |
| `endpoints.kb.context.get` | `GET` | `/api/kb/context` | — | `KbContextBundle` | kb_context.py:28 | **none** |
| `endpoints.kb.context.put` | `PUT` | `/api/kb/context` | `d` | `{ saved: Record<string, unknown>; bundle: KbContextBundle }` | kb_context.py:36 | **none** |
| `endpoints.kb.dailyNotes.get` | `GET` | `/api/kb/daily-notes` | — | `KbDailyNotes` | kb_daily_notes.py:19 | **none** |
| `endpoints.kb.dailyNotes.completeTask` | `POST` | `/api/kb/daily-notes/complete-task` | `d` | `DailyNoteWriteResult` | kb_daily_notes.py:45 | TaskList.tsx, LifePlannerDashboard.tsx |
| `endpoints.kb.dailyNotes.today` | `GET` | `/api/kb/daily-notes/today` | — | `KbDailyNotes` | kb_daily_notes.py:28 | TodayCaptures.tsx, MiniCalendar.tsx +2 |
| `endpoints.kb.documents.list` | `GET` | `/api/kb/documents` | — | `KbDocumentListResponse` | kb_documents.py:79 | useKbDocumentDetail.ts, useKbLibrary.ts +1 |
| `endpoints.kb.documents.upload` | `POST` | `/api/kb/documents/upload` | — | _untyped_ | kb_documents.py:142 | useKbLibrary.ts |
| `endpoints.kb.documents.remove` | `DELETE` | `/api/kb/documents/{}` | — | `{ ok: boolean }` | kb_documents.py:124 | useKbLibrary.ts |
| `endpoints.kb.documents.get` | `GET` | `/api/kb/documents/{}` | — | `KbDocument` | kb_documents.py:112 | useKbDocumentDetail.ts |
| `endpoints.kb.documents.backlinks` | `GET` | `/api/kb/documents/{}/backlinks` | — | `KbBacklinksPage` | kb_edges.py:136 | useKbDocumentDetail.ts |
| `endpoints.kb.documents.chunks` | `GET` | `/api/kb/documents/{}/chunks` | — | `KbChunk[]` | kb_documents.py:217 | ExplainPanel.tsx, useKbDocumentDetail.ts |
| `endpoints.kb.citations.forDocument` | `GET` | `/api/kb/documents/{}/citations` | — | `{ items: KbCitation[]; total: number }` | kb_citations.py:33 | useKbDocumentDetail.ts |
| `endpoints.kb.connect.confirm` | `POST` | `/api/kb/documents/{}/connect` | `{target_document_id}` | `{ edge_id: number \| null; source_document_id: number; target_documen…` | kb_personal.py:333 | useKbDocumentDetail.ts |
| `endpoints.kb.connect.suggestions` | `GET` | `/api/kb/documents/{}/connect-suggestions` | — | `KbConnectSuggestionsResponse` | kb_personal.py:318 | useKbDocumentDetail.ts |
| `endpoints.kb.documents.diff` | `GET` | `/api/kb/documents/{}/diff` | — | `KbDiffResponse` | kb_documents.py:320 | useKbDocumentDetail.ts |
| `endpoints.kb.documents.file` | `POST` | `/api/kb/documents/{}/file` | `d` | `KbDocument` | kb_documents.py:260 | BrainDumpWidget.tsx |
| `endpoints.kb.flashcards.generate` | `POST` | `/api/kb/documents/{}/flashcards` | — | `KbFlashcardGenerateResult` | kb_content.py:129 | NoteActions.tsx |
| `endpoints.kb.documents.links` | `GET` | `/api/kb/documents/{}/links` | — | `KbLinksResponse` | kb_edges.py:116 | useKbDocumentDetail.ts |
| `endpoints.kb.metadata.update` | `PUT` | `/api/kb/documents/{}/metadata` | `d` | `Record<string, unknown>` | kb_metadata.py:36 | **none** |
| `endpoints.kb.mindmap.get` | `GET` | `/api/kb/documents/{}/mindmap` | — | `KbMindMapNode` | kb_mindmap.py:17 | MindMapView.tsx |
| `endpoints.kb.mindmap.exportUrl` | `GET` | `/api/kb/documents/{}/mindmap` | — | _untyped_ | kb_mindmap.py:17 | MindMapView.tsx |
| `endpoints.kb.quality.document` | `GET` | `/api/kb/documents/{}/quality` | — | `KbQualityResult` | kb_quality.py:23 | QualityPanel.tsx |
| `endpoints.kb.quality.generateSuggestions` | `POST` | `/api/kb/documents/{}/quality/suggestions` | — | `{ document_id: number; generated: number; items: KbQualitySuggestion[…` | kb_quality.py:48 | QualityPanel.tsx |
| `endpoints.kb.documents.reindex` | `POST` | `/api/kb/documents/{}/reindex` | — | `KbJob` | kb_documents.py:234 | useKbLibrary.ts |
| `endpoints.kb.related.list` | `GET` | `/api/kb/documents/{}/related` | — | `KbRelatedResponse` | kb_related.py:23 | **none** |
| `endpoints.kb.documents.restore` | `POST` | `/api/kb/documents/{}/restore` | — | `{ document: KbDocument; new_version_seq: number }` | kb_documents.py:370 | useKbDocumentDetail.ts |
| `endpoints.kb.documents.split` | `POST` | `/api/kb/documents/{}/split` | — | `{ document_id: number; sections_applied: number; fallback: boolean; s…` | kb_content.py:172 | BrainDumpWidget.tsx |
| `endpoints.kb.summaries.get` | `GET` | `/api/kb/documents/{}/summary` | — | `KbSummaryResponse` | kb_content.py:37 | SummaryPanel.tsx |
| `endpoints.kb.summaries.regenerate` | `POST` | `/api/kb/documents/{}/summary` | — | `KbSummaryResponse` | kb_content.py:47 | SummaryPanel.tsx |
| `endpoints.kb.tags.forDocument` | `GET` | `/api/kb/documents/{}/tags` | — | `KbDocumentTagsResponse` | kb_tags.py:89 | useKbDocumentDetail.ts |
| `endpoints.kb.tags.apply` | `POST` | `/api/kb/documents/{}/tags` | `{document_id, tag_ids}` | `KbDocumentTagsResponse` | kb_tags.py:121 | useKbDocumentDetail.ts |
| `endpoints.kb.tags.create` | `POST` | `/api/kb/documents/{}/tags/create` | `{ name }` | `KbDocumentTagsResponse` | kb_tags.py:140 | useKbDocumentDetail.ts |
| `endpoints.kb.tags.propose` | `POST` | `/api/kb/documents/{}/tags/propose` | — | `KbDocumentTagsResponse` | kb_tags.py:102 | useKbDocumentDetail.ts |
| `endpoints.kb.tags.reject` | `DELETE` | `/api/kb/documents/{}/tags/{}` | — | `{ ok: boolean; removed: number }` | kb_tags.py:176 | useKbDocumentDetail.ts |
| `endpoints.kb.documents.versions` | `GET` | `/api/kb/documents/{}/versions` | — | `KbVersion[]` | kb_documents.py:302 | useKbDocumentDetail.ts |
| `endpoints.kb.domains` | `GET` | `/api/kb/domains` | — | `KbDomainsResponse` | kb_domains.py:28 | RPGDashboard.tsx |
| `endpoints.kb.duplicates.list` | `GET` | `/api/kb/duplicates` | — | `KbDuplicatesResponse` | kb_duplicates.py:30 | useKbMaintenance.ts |
| `endpoints.kb.duplicates.merge` | `POST` | `/api/kb/duplicates/merge` | `{keep_id, merge_ids}` | `{ ok: boolean; merged: number }` | kb_duplicates.py:61 | useKbMaintenance.ts |
| `endpoints.kb.duplicates.scan` | `POST` | `/api/kb/duplicates/scan` | — | `KbDuplicatesResponse` | kb_duplicates.py:42 | useKbMaintenance.ts |
| `endpoints.kb.duplicates.archive` | `POST` | `/api/kb/duplicates/{}/archive` | — | `{ ok: boolean }` | kb_duplicates.py:71 | useKbMaintenance.ts |
| `endpoints.kb.edges.create` | `POST` | `/api/kb/edges` | `d` | `{ id: number; ok: boolean }` | kb_edges.py:43 | useKbDocumentDetail.ts |
| `endpoints.kb.edges.remove` | `DELETE` | `/api/kb/edges/{}` | — | `{ ok: boolean }` | kb_edges.py:97 | useKbDocumentDetail.ts |
| `endpoints.kb.embeddingSpaces.list` | `GET` | `/api/kb/embedding-spaces` | — | `KbEmbeddingSpacesOverview` | kb_embedding_spaces.py:44 | EmbeddingSpacesCard.tsx |
| `endpoints.kb.embeddingSpaces.migrate` | `POST` | `/api/kb/embedding-spaces/migrate` | `d` | `KbEmbeddingSpaceInfo` | kb_embedding_spaces.py:55 | EmbeddingSpacesCard.tsx |
| `endpoints.kb.embeddingSpaces.rollback` | `POST` | `/api/kb/embedding-spaces/rollback` | `{}` | `KbEmbeddingRollbackResult` | kb_embedding_spaces.py:94 | EmbeddingSpacesCard.tsx |
| `endpoints.kb.embeddingSpaces.activate` | `POST` | `/api/kb/embedding-spaces/{}/activate` | `{}` | `KbEmbeddingSpaceInfo` | kb_embedding_spaces.py:86 | EmbeddingSpacesCard.tsx |
| `endpoints.kb.embeddingSpaces.cancel` | `POST` | `/api/kb/embedding-spaces/{}/cancel` | `{}` | `KbEmbeddingSpaceInfo` | kb_embedding_spaces.py:71 | EmbeddingSpacesCard.tsx |
| `endpoints.kb.embeddingSpaces.purge` | `POST` | `/api/kb/embedding-spaces/{}/purge` | `confirm === undefined ? {} : { confirm },` | `KbEmbeddingSpacePurge` | kb_embedding_spaces.py:100 | EmbeddingSpacesCard.tsx |
| `endpoints.kb.embeddingSpaces.resume` | `POST` | `/api/kb/embedding-spaces/{}/resume` | `{}` | `KbEmbeddingSpaceInfo` | kb_embedding_spaces.py:64 | EmbeddingSpacesCard.tsx |
| `endpoints.kb.embeddingSpaces.validate` | `POST` | `/api/kb/embedding-spaces/{}/validate` | `{}` | `KbEmbeddingSpaceValidation` | kb_embedding_spaces.py:78 | EmbeddingSpacesCard.tsx |
| `endpoints.kb.explain.run` | `POST` | `/api/kb/explain` | `d` | `KbExplainResponse` | kb_content.py:67 | ExplainPanel.tsx |
| `endpoints.kb.explain.personalized` | `POST` | `/api/kb/explain/personalized` | `d` | `KbPersonalizedExplainResponse` | kb_personal.py:246 | **none** |
| `endpoints.kb.flashcards.candidates` | `GET` | `/api/kb/flashcards/candidates` | — | `{ items: KbFlashcardCandidate[] }` | kb_content.py:138 | FlashcardReview.tsx |
| `endpoints.kb.flashcards.review` | `POST` | `/api/kb/flashcards/review` | `d` | `{ approved: number; rejected: number; deck_id: number \| null }` | kb_content.py:153 | FlashcardReview.tsx |
| `endpoints.kb.focus.board` | `GET` | `/api/kb/focus` | — | `FocusBoard` | kb_focus.py:25 | StudyPlans.tsx, Workflows.tsx |
| `endpoints.kb.focus.start` | `POST` | `/api/kb/focus/start` | `{topic_id, duration_mins}` | `{ ok: boolean; session: MicroSession }` | kb_focus.py:40 | Workflows.tsx |
| `endpoints.kb.folders.tree` | `GET` | `/api/kb/folders` | — | `KbDomainListResponse` | kb_folders.py:49 | **none** |
| `endpoints.kb.folders.get` | `GET` | `/api/kb/folders/{}` | — | `KbDomainDetail` | kb_folders.py:79 | DomainDetail.tsx |
| `endpoints.kb.folders.gaps` | `GET` | `/api/kb/folders/{}/gaps` | — | `KbDomainGapsResponse` | kb_folders.py:92 | DomainDetail.tsx |
| `endpoints.kb.folders.analyzeGaps` | `POST` | `/api/kb/folders/{}/gaps/analyze` | — | `KbDomainGapsResponse` | kb_folders.py:116 | DomainDetail.tsx |
| `endpoints.kb.forecast.scan` | `POST` | `/api/kb/forecast/scan` | — | `{ processed: number; at_risk: number; alerted: number }` | kb_forecast.py:33 | Phase10Panel.tsx |
| `endpoints.kb.forecast.get` | `GET` | `/api/kb/forecast/{}` | — | `KbForecast` | kb_forecast.py:24 | Phase10Panel.tsx |
| `endpoints.kb.gaps.all` | `GET` | `/api/kb/gaps` | — | `KbGapsResponse` | kb_health.py:66 | KbInsights.tsx |
| `endpoints.kb.gaps.concepts` | `GET` | `/api/kb/gaps/concepts` | — | `{ items: KbConceptGap[] }` | kb_personal.py:99 | KbInsights.tsx |
| `endpoints.kb.gaps.domains` | `GET` | `/api/kb/gaps/domains` | — | `{ goals: GapGoalInfo[] }` | kb_personal.py:111 | GapAnalysis.tsx, LearningPlanner.tsx |
| `endpoints.kb.gaps.goal` | `GET` | `/api/kb/gaps/goal` | — | `GapAnalysisResponse` | kb_personal.py:117 | GapAnalysis.tsx |
| `endpoints.kb.gaps.analyzeGoal` | `POST` | `/api/kb/gaps/goal/analyze` | — | `GapAnalysisResponse` | kb_personal.py:168 | GapAnalysis.tsx |
| `endpoints.kb.gaps.goalHistory` | `GET` | `/api/kb/gaps/goal/history` | — | `GapHistoryResponse` | kb_personal.py:151 | GapAnalysis.tsx |
| `endpoints.kb.gaps.createNote` | `POST` | `/api/kb/gaps/note` | `d` | `{ document: { id: number; title: string; status: string }; created: b…` | kb_personal.py:207 | useGapNote.ts |
| `endpoints.kb.reflections.goals` | `GET` | `/api/kb/goals` | — | `{ items: KbGoalItem[] }` | kb_reflections.py:139 | Phase10Panel.tsx |
| `endpoints.kb.reflections.derivedGoals` | `GET` | `/api/kb/goals/derived` | — | `{ items: KbDerivedGoal[] }` | kb_reflections.py:101 | Phase10Panel.tsx |
| `endpoints.kb.reflections.confirmGoal` | `POST` | `/api/kb/goals/derived/confirm` | `d` | `{ ok: boolean; goal_id: number }` | kb_reflections.py:123 | Phase10Panel.tsx |
| `endpoints.kb.reflections.goalProgress` | `GET` | `/api/kb/goals/{}/progress` | — | `{ goal_id: number; title: string; progress_percentage: number; topics…` | kb_reflections.py:147 | **none** |
| `endpoints.kb.graph.list` | `GET` | `/api/kb/graph` | — | `KbGraphResponse` | kb_graph.py:20 | KnowledgeGraph.tsx |
| `endpoints.kb.health` | `GET` | `/api/kb/health` | — | `KbHealth` | kb_health.py:51 | Sidebar.tsx, CourseDetail.tsx +2 |
| `endpoints.kb.healthAudit.audit` | `GET` | `/api/kb/health-audit` | — | `HealthAudit` | kb_health_audit.py:24 | Workflows.tsx |
| `endpoints.kb.healthAudit.archiveDuplicate` | `POST` | `/api/kb/health-audit/duplicates/{}/archive` | — | `{ ok: boolean }` | kb_health_audit.py:77 | Workflows.tsx |
| `endpoints.kb.healthAudit.dismissMissing` | `POST` | `/api/kb/health-audit/missing/{}/dismiss` | — | `{ id: number; status: string }` | kb_health_audit.py:63 | Workflows.tsx |
| `endpoints.kb.healthAudit.resolveOutdated` | `POST` | `/api/kb/health-audit/outdated/{}/resolve` | `{ action }` | `{ id: number; document_id: number; status: string }` | kb_health_audit.py:48 | Workflows.tsx |
| `endpoints.kb.healthAudit.rescan` | `POST` | `/api/kb/health-audit/rescan` | — | `{ ok: boolean; created_outdated: number; health_score: number }` | kb_health_audit.py:34 | Workflows.tsx |
| `endpoints.kb.integrity.audit` | `GET` | `/api/kb/integrity` | — | `KbIntegrityReport` | kb_health.py:17 | IndexIntegrityCard.tsx |
| `endpoints.kb.integrity.repair` | `POST` | `/api/kb/integrity/repair` | `{},` | `KbIntegrityRepairResult` | kb_health.py:31 | IndexIntegrityCard.tsx |
| `endpoints.kb.interview.start` | `POST` | `/api/kb/interview/start` | `d` | `{ session: InterviewSession }` | kb_practice.py:270 | Interview.tsx |
| `endpoints.kb.interview.answer` | `POST` | `/api/kb/interview/{}/answer` | `{ index, answer }` | `InterviewAnswerResponse` | kb_practice.py:286 | Interview.tsx |
| `endpoints.kb.interview.finish` | `POST` | `/api/kb/interview/{}/finish` | — | `InterviewFinishResponse` | kb_practice.py:298 | Interview.tsx |
| `endpoints.kb.jobs.list` | `GET` | `/api/kb/jobs` | — | `{ items: KbJob[]; total: number }` | kb_jobs.py:16 | Sidebar.tsx, useKbLibrary.ts |
| `endpoints.kb.jobs.get` | `GET` | `/api/kb/jobs/{}` | — | `KbJob` | kb_jobs.py:33 | **none** |
| `endpoints.kb.learningPlans.list` | `GET` | `/api/kb/learning-plans` | — | `{ items: LearningPlanSummary[] }` | kb_learning_plans.py:272 | LearningPlanner.tsx |
| `endpoints.kb.learningPlans.create` | `POST` | `/api/kb/learning-plans` | `d` | `{ plan: LearningPlanDetail }` | kb_learning_plans.py:31 | LearningPlanner.tsx |
| `endpoints.kb.learningPlans.discover` | `POST` | `/api/kb/learning-plans/discover` | `d` | `{ plan: LearningPlanDetail }` | kb_learning_plans.py:62 | LearningPlanner.tsx |
| `endpoints.kb.learningPlans.session.status` | `GET` | `/api/kb/learning-plans/session` | — | `{ session: PortswiggerSessionStatus }` | kb_learning_plans.py:115 | LearningPlanner.tsx |
| `endpoints.kb.learningPlans.session.login` | `POST` | `/api/kb/learning-plans/session/login` | `d` | `{ session: PortswiggerSessionStatus }` | kb_learning_plans.py:130 | LearningPlanner.tsx |
| `endpoints.kb.learningPlans.session.logout` | `POST` | `/api/kb/learning-plans/session/logout` | `d ?? {}` | `{ session: PortswiggerSessionStatus }` | kb_learning_plans.py:158 | LearningPlanner.tsx |
| `endpoints.kb.learningPlans.remove` | `DELETE` | `/api/kb/learning-plans/{}` | — | `{ ok: boolean }` | kb_learning_plans.py:453 | LearningPlanner.tsx |
| `endpoints.kb.learningPlans.get` | `GET` | `/api/kb/learning-plans/{}` | — | `{ plan: LearningPlanDetail }` | kb_learning_plans.py:295 | LearningPlanner.tsx |
| `endpoints.kb.learningPlans.generate` | `POST` | `/api/kb/learning-plans/{}/generate` | `d ?? {}` | `{ plan: LearningPlanDetail }` | kb_learning_plans.py:172 | LearningPlanner.tsx |
| `endpoints.kb.learningPlans.resync` | `POST` | `/api/kb/learning-plans/{}/resync` | — | `{ plan: LearningPlanDetail; resync: PlanResyncReport }` | kb_learning_plans.py:409 | LearningPlanner.tsx |
| `endpoints.kb.learningPlans.reverify` | `POST` | `/api/kb/learning-plans/{}/reverify` | — | `{ plan: LearningPlanDetail; reverify: LearningReverifyReport }` | kb_learning_plans.py:309 | LearningPlanner.tsx |
| `endpoints.kb.learningPlans.schedule.remove` | `DELETE` | `/api/kb/learning-plans/{}/schedule` | — | `{ ok: boolean }` | kb_learning_plans.py:257 | LearningPlanner.tsx |
| `endpoints.kb.learningPlans.schedule.get` | `GET` | `/api/kb/learning-plans/{}/schedule` | — | `{ schedule: LearningSchedule \| null }` | kb_learning_plans.py:208 | LearningPlanner.tsx |
| `endpoints.kb.learningPlans.schedule.create` | `POST` | `/api/kb/learning-plans/{}/schedule` | `d` | `{ schedule: LearningSchedule }` | kb_learning_plans.py:225 | LearningPlanner.tsx |
| `endpoints.kb.learningPlans.planSession.state` | `GET` | `/api/kb/learning-plans/{}/session` | — | `{ session: PlanSessionState }` | kb_learning_plans.py:343 | LearningPlanner.tsx |
| `endpoints.kb.learningPlans.planSession.start` | `POST` | `/api/kb/learning-plans/{}/session/start` | `d ?? {},` | `{ ok: boolean; session: PlanSessionItem; state: PlanSessionState }` | kb_learning_plans.py:359 | LearningPlanner.tsx |
| `endpoints.kb.learningPlans.planSession.complete` | `POST` | `/api/kb/learning-plans/{}/session/{}/complete` | — | _untyped_ | kb_learning_plans.py:389 | LearningPlanner.tsx |
| `endpoints.kb.learningPlans.toggleTask` | `POST` | `/api/kb/learning-plans/{}/tasks/{}/toggle` | `{ done }` | `{ ok: boolean; task: LearningTask }` | kb_learning_plans.py:436 | LearningPlanner.tsx |
| `endpoints.kb.links.accept` | `POST` | `/api/kb/links/accept` | `{edge_ids}` | `{ ok: boolean; accepted: number }` | kb_links.py:58 | **none** |
| `endpoints.kb.links.auto` | `POST` | `/api/kb/links/auto` | `limit !== undefined ? { limit } : {},` | `{ ok: boolean; summary: Record<string, unknown>; queue: Record<string…` | kb_links.py:42 | SyllabusImport.tsx |
| `endpoints.kb.links.queue` | `GET` | `/api/kb/links/queue` | — | `{ items: Record<string, unknown>[] }` | kb_links.py:27 | **none** |
| `endpoints.kb.links.reject` | `POST` | `/api/kb/links/reject` | `{edge_ids}` | `{ ok: boolean; rejected: number }` | kb_links.py:69 | **none** |
| `endpoints.kb.mastery` | `GET` | `/api/kb/mastery` | — | `KbMastery` | kb_mastery.py:26 | LifeAreasGoals.tsx, Character.tsx +4 |
| `endpoints.kb.memory.get` | `GET` | `/api/kb/memory` | — | `{ items: KbMemoryItem[] }` | kb_personal.py:264 | KbInsights.tsx, Tutor.tsx |
| `endpoints.kb.memory.bump` | `POST` | `/api/kb/memory/bump` | `d` | `{ touched: number[] }` | kb_personal.py:279 | **none** |
| `endpoints.kb.memory.consolidate` | `POST` | `/api/kb/memory/consolidate` | — | `{ appended: number; episodes: number; facts: number; folded: number }` | kb_memory.py:53 | Phase10Panel.tsx |
| `endpoints.kb.memory.decay` | `POST` | `/api/kb/memory/decay` | — | `{ decayed: number }` | kb_personal.py:292 | **none** |
| `endpoints.kb.memory.timeline` | `GET` | `/api/kb/memory/timeline` | — | `KbMemoryTimeline` | kb_memory.py:24 | Phase10Panel.tsx |
| `endpoints.kb.mocks.list` | `GET` | `/api/kb/mocks` | — | `{ items: MockTestItem[] }` | kb_practice.py:184 | Mocks.tsx |
| `endpoints.kb.mocks.submit` | `POST` | `/api/kb/mocks/attempts/{}/submit` | `{ answers }` | `MockSubmitResponse` | kb_practice.py:232 | Mocks.tsx |
| `endpoints.kb.mocks.build` | `POST` | `/api/kb/mocks/build` | `d` | `{ mock: MockTestItem }` | kb_practice.py:170 | Mocks.tsx |
| `endpoints.kb.mocks.attempts` | `GET` | `/api/kb/mocks/{}/attempts` | — | `{ items: MockAttemptItem[] }` | kb_practice.py:244 | Mocks.tsx |
| `endpoints.kb.mocks.start` | `POST` | `/api/kb/mocks/{}/start` | — | `{ attempt: MockAttemptItem }` | kb_practice.py:217 | Mocks.tsx |
| `endpoints.kb.observability.dashboard` | `GET` | `/api/kb/observability` | — | `KbObservabilityPayload` | kb_observability.py:26 | Phase10Panel.tsx |
| `endpoints.kb.observability.report` | `GET` | `/api/kb/observability/report` | — | `{ week_start: string; aggregate: KbObservabilityPayload; top_failures…` | kb_observability.py:38 | **none** |
| `endpoints.kb.observability.feedback` | `POST` | `/api/kb/observability/{}/feedback` | `{ feedback }` | `{ ok: boolean; log_id: number; feedback: number }` | kb_observability.py:50 | **none** |
| `endpoints.kb.outdated.review` | `GET` | `/api/kb/outdated/review` | — | `{ items: KbOutdatedNote[] }` | kb_personal.py:415 | KbInsights.tsx |
| `endpoints.kb.outdated.scan` | `POST` | `/api/kb/outdated/scan` | — | `{ scanned: boolean; created: number; items: { id: number; document_id…` | kb_personal.py:405 | KbInsights.tsx |
| `endpoints.kb.outdated.resolve` | `POST` | `/api/kb/outdated/{}/resolve` | `{ action }` | `{ id: number; document_id: number; status: string }` | kb_personal.py:431 | KbInsights.tsx |
| `endpoints.kb.papers.import` | `POST` | `/api/kb/papers/import` | `{arxiv_id, source_id}` | `{ document: KbDocument; metadata_fetched: boolean }` | kb_papers.py:20 | useKbLibrary.ts |
| `endpoints.kb.practice.answer` | `POST` | `/api/kb/practice/answer` | `d` | `PracticeAnswerResponse` | kb_practice.py:127 | Practice.tsx |
| `endpoints.kb.practice.generate` | `POST` | `/api/kb/practice/generate` | `d` | `PracticeGenerateResponse` | kb_practice.py:47 | Practice.tsx |
| `endpoints.kb.practice.mistakeAnalysis` | `POST` | `/api/kb/practice/mistake-analysis` | `d` | `MistakeAnalysisResponse` | kb_practice.py:149 | Practice.tsx |
| `endpoints.kb.practice.questions` | `GET` | `/api/kb/practice/questions` | — | `{ items: PracticeQuestionItem[] }` | kb_practice.py:65 | Mocks.tsx, Practice.tsx |
| `endpoints.kb.practice.session` | `POST` | `/api/kb/practice/session` | `{topic_id}` | `PracticeSessionResponse` | kb_practice.py:111 | Practice.tsx |
| `endpoints.kb.practice.approve` | `POST` | `/api/kb/practice/{}/approve` | — | `{ ok: boolean; question: PracticeQuestionItem }` | kb_practice.py:85 | Practice.tsx |
| `endpoints.kb.practice.reject` | `POST` | `/api/kb/practice/{}/reject` | — | `{ ok: boolean; question: PracticeQuestionItem }` | kb_practice.py:97 | Practice.tsx |
| `endpoints.kb.preferences.nudge` | `POST` | `/api/kb/preferences/nudge` | `{ feedback }` | `{ provenance: string; changed: Record<string, unknown> }` | kb_personal.py:85 | **none** |
| `endpoints.kb.observability.prompts` | `GET` | `/api/kb/prompts` | — | `{ items: KbPromptVersion[] }` | kb_observability.py:69 | **none** |
| `endpoints.kb.observability.pinPrompt` | `POST` | `/api/kb/prompts` | `d` | `{ ok: boolean; feature: string; version: number; is_active: boolean }` | kb_observability.py:96 | **none** |
| `endpoints.kb.quality.list` | `GET` | `/api/kb/quality` | — | `{ items: KbQualityItem[]; total: number }` | kb_quality.py:39 | QualityList.tsx |
| `endpoints.kb.quality.dismissSuggestion` | `POST` | `/api/kb/quality/suggestions/{}/dismiss` | — | `{ ok: boolean }` | kb_quality.py:61 | QualityPanel.tsx |
| `endpoints.kb.quizzes.generate` | `POST` | `/api/kb/quizzes` | `{document_id, num_questions}` | `Quiz & { document_id: number }` | kb_content.py:92 | NoteActions.tsx |
| `endpoints.kb.quizzes.sourceDocument` | `GET` | `/api/kb/quizzes/{}/document` | — | `KbDocument` | kb_content.py:115 | **none** |
| `endpoints.kb.recommend.next` | `GET` | `/api/kb/recommend/next` | — | `{ items: KbRecommendItem[] }` | kb_personal.py:305 | NextUpCard.tsx |
| `endpoints.kb.recommendations.list` | `GET` | `/api/kb/recommendations` | — | `{ items: KbRecommendationItem[]; total: number; weights: Record<strin…` | kb_recommendations.py:22 | Phase10Panel.tsx |
| `endpoints.kb.recommendations.feedback` | `POST` | `/api/kb/recommendations/{}/feedback` | `{ action }` | `{ ok: boolean; item_id: string; action: string }` | kb_recommendations.py:35 | Phase10Panel.tsx |
| `endpoints.kb.reflections.list` | `GET` | `/api/kb/reflections` | — | `{ items: KbReflection[] }` | kb_reflections.py:31 | Phase10Panel.tsx |
| `endpoints.kb.reflections.create` | `POST` | `/api/kb/reflections` | `d` | `DailyNoteWriteResult` | kb_reflections.py:65 | Goals.tsx |
| `endpoints.kb.reflections.adjust` | `POST` | `/api/kb/reflections/adjust` | — | `{ applied: unknown[]; count: number }` | kb_reflections.py:86 | Phase10Panel.tsx |
| `endpoints.kb.reflections.generate` | `POST` | `/api/kb/reflections/generate` | `{}` | `KbReflection` | kb_reflections.py:44 | Phase10Panel.tsx |
| `endpoints.kb.research.explain` | `POST` | `/api/kb/research/explain` | `d` | `KbResearchExplainResult` | kb_research.py:30 | **none** |
| `endpoints.kb.research.related` | `GET` | `/api/kb/research/related` | — | `{ document_id: number; items: KbRelatedPaper[] }` | kb_research.py:64 | **none** |
| `endpoints.kb.search.run` | `POST` | `/api/kb/search` | `{query, mode, page, page_size, folder, doc_type…}` | `KbSearchResponse` | kb_search.py:30 | useKbLibrary.ts, useFitnessHubData.ts +2 |
| `endpoints.kb.search.purge` | `DELETE` | `/api/kb/search/events` | — | `{ ok: boolean; deleted: number }` | kb_search.py:186 | **none** |
| `endpoints.kb.search.events` | `GET` | `/api/kb/search/events` | — | `{ items: KbSearchEventItem[]; total: number }` | kb_search.py:152 | **none** |
| `endpoints.kb.search.feedback` | `POST` | `/api/kb/search/feedback` | `d` | `{ ok: boolean; event_id: number }` | kb_search.py:120 | VaultSearch.tsx |
| `endpoints.kb.skills.profile` | `GET` | `/api/kb/skills` | — | `SkillsResponse` | kb_skills.py:47 | Skills.tsx |
| `endpoints.kb.skills.export` | `GET` | `/api/kb/skills/export` | — | `SkillsExportResponse` | kb_skills.py:55 | Skills.tsx |
| `endpoints.kb.skills.map` | `POST` | `/api/kb/skills/map` | `{subject_id}` | `SkillsResponse` | kb_skills.py:26 | Skills.tsx |
| `endpoints.kb.sources.list` | `GET` | `/api/kb/sources` | — | `{ items: KbSource[]; total: number }` | kb_sources.py:85 | BrainDumpWidget.tsx, useKbLibrary.ts +2 |
| `endpoints.kb.sources.create` | `POST` | `/api/kb/sources` | `d` | `KbSource` | kb_sources.py:61 | useKbSources.ts |
| `endpoints.kb.sources.validate` | `GET` | `/api/kb/sources/validate` | — | `KbSourcePathValidation` | kb_sources.py:100 | useKbSources.ts |
| `endpoints.kb.sources.remove` | `DELETE` | `/api/kb/sources/{}` | — | `{ ok: boolean; deleted_documents: number }` | kb_sources.py:163 | useKbSources.ts |
| `endpoints.kb.sources.get` | `GET` | `/api/kb/sources/{}` | — | `KbSource` | kb_sources.py:119 | **none** |
| `endpoints.kb.sources.update` | `PUT` | `/api/kb/sources/{}` | `d` | `KbSource` | kb_sources.py:131 | useKbSources.ts |
| `endpoints.kb.sources.scan` | `POST` | `/api/kb/sources/{}/scan` | — | `KbScanResult` | kb_sources.py:193 | useKbSources.ts |
| `endpoints.kb.sources.sync` | `POST` | `/api/kb/sources/{}/sync` | — | `KbSourceSyncResult` | kb_sources.py:228 | useKbSources.ts |
| `endpoints.kb.sources.syncStatus` | `GET` | `/api/kb/sources/{}/sync-status` | — | `KbSourceSyncStatus` | kb_sources.py:245 | useKbSources.ts |
| `endpoints.kb.stats` | `GET` | `/api/kb/stats` | — | `KbStats` | kb_stats.py:17 | LifeNavigationGrid.tsx, useKbLibrary.ts +2 |
| `endpoints.kb.missingNotes.list` | `GET` | `/api/kb/suggestions/missing-notes` | — | `{ items: KbMissingNoteSuggestion[] }` | kb_personal.py:353 | KbInsights.tsx |
| `endpoints.kb.missingNotes.generate` | `POST` | `/api/kb/suggestions/missing-notes` | — | `{ items: KbMissingNoteSuggestion[] }` | kb_personal.py:363 | KbInsights.tsx |
| `endpoints.kb.missingNotes.accept` | `POST` | `/api/kb/suggestions/{}/accept` | — | `{ suggestion_id: number; document_id: number; title: string; status: …` | kb_personal.py:374 | KbInsights.tsx |
| `endpoints.kb.missingNotes.dismiss` | `POST` | `/api/kb/suggestions/{}/dismiss` | — | `{ id: number; status: string }` | kb_personal.py:388 | KbInsights.tsx |
| `endpoints.kb.today.overview` | `GET` | `/api/kb/today` | — | `TodayOverview` | kb_today.py:18 | HabitTracker.tsx, Today.tsx |
| `endpoints.kb.triage.list` | `GET` | `/api/kb/triage` | — | `TriageQueueResponse` | kb_triage.py:17 | **none** |
| `endpoints.kb.triage.acceptAll` | `POST` | `/api/kb/triage/accept-all` | — | `TriageBulkResult` | kb_triage.py:94 | **none** |
| `endpoints.kb.triage.dismissAll` | `POST` | `/api/kb/triage/dismiss-all` | — | `TriageBulkResult` | kb_triage.py:113 | **none** |
| `endpoints.kb.triage.stats` | `GET` | `/api/kb/triage/stats` | — | `TriageStats` | kb_triage.py:35 | **none** |
| `endpoints.kb.triage.applySubjects` | `POST` | `/api/kb/triage/{}/apply-subjects` | — | `{ ok: boolean; subjects_applied: number; subjects: string[] }` | kb_triage.py:49 | **none** |
| `endpoints.kb.triage.dismiss` | `POST` | `/api/kb/triage/{}/dismiss` | — | `{ ok: boolean }` | kb_triage.py:82 | **none** |
| `endpoints.kb.triage.tag` | `POST` | `/api/kb/triage/{}/tag` | `{ name }` | `{ ok: boolean; applied: number }` | kb_triage.py:69 | **none** |
| `endpoints.kb.tutor.chat` | `POST` | `/api/kb/tutor/chat` | `d` | `TutorChatResponse` | kb_tutor.py:29 | Tutor.tsx |
| `endpoints.kb.tutor.doubt` | `POST` | `/api/kb/tutor/doubt` | `d` | `TutorDoubtResponse` | kb_tutor.py:45 | Tutor.tsx |
| `endpoints.kb.tutor.sessions` | `GET` | `/api/kb/tutor/sessions` | — | `{ items: TutorSessionItem[] }` | kb_tutor.py:56 | Tutor.tsx |
| `endpoints.kb.weeklyReview.overview` | `GET` | `/api/kb/weekly-review` | — | `WeeklyReviewResponse` | kb_weekly_review.py:17 | GoalsSetting.tsx, LifePlannerDashboard.tsx +1 |
| `endpoints.kb.weeklyReview.generateReflection` | `POST` | `/api/kb/weekly-review/generate-reflection` | `{ regenerate }` | `WeeklyReflectionResult` | kb_weekly_review.py:30 | WeeklyReview.tsx |
| `endpoints.kb.weeklyReview.confirmGoal` | `POST` | `/api/kb/weekly-review/goals/confirm` | `d` | `{ ok: boolean; goal_id: number }` | kb_weekly_review.py:53 | WeeklyReview.tsx |
| `endpoints.kb.sessions.start` | `POST` | `/api/sessions/start` | `{topic_id, duration_mins}` | `{ session: MicroSession }` | kb_study.py:339 | Pomodoro.tsx, Today.tsx |
| `endpoints.kb.sessions.complete` | `POST` | `/api/sessions/{}/complete` | — | `{ ok: boolean; session: MicroSession }` | kb_study.py:354 | Pomodoro.tsx, Today.tsx |
| `endpoints.kb.sessions.pomodoro` | `POST` | `/api/sessions/{}/pomodoro` | — | `SessionPomodoroResult` | kb_study.py:369 | Today.tsx |
| `endpoints.kb.adapt.roadmap` | `POST` | `/api/subjects-ai/{}/roadmap/adapt` | `d ?? {}` | `{ adaptation: KbAdaptation }` | kb_study.py:304 | SubjectWorkspace.tsx |
| `endpoints.kb.preferences.get` | `GET` | `/api/users/me/preferences` | — | `UserPreference` | kb_personal.py:60 | LearningPreferences.tsx, Pomodoro.tsx |
| `endpoints.kb.preferences.update` | `PUT` | `/api/users/me/preferences` | `d` | `UserPreference` | kb_personal.py:68 | LearningPreferences.tsx, Pomodoro.tsx |

#### Subjects — 28 call sites (25 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `endpoints.subjects.list` | `GET` | `/api/subjects` | — | `{ items: SubjectProfile[]; total: number }` | kb_subjects.py:169 | Phase10Panel.tsx, Mocks.tsx +3 |
| `endpoints.subjects.dependencies.remove` | `DELETE` | `/api/subjects/dependencies/{}` | — | `{ ok: boolean }` | kb_subjects.py:458 | SubjectWorkspace.tsx |
| `endpoints.subjects.import` | `POST` | `/api/subjects/import` | `d` | `{ profile: SubjectProfile; fallback: boolean }` | kb_subjects.py:90 | SyllabusImport.tsx |
| `endpoints.subjects.importFile` | `POST` | `/api/subjects/import-file` | — | _untyped_ | kb_subjects.py:112 | SyllabusImport.tsx |
| `endpoints.subjects.pacing` | `PUT` | `/api/subjects/me/pacing` | `{ multiplier }` | `{ ok: boolean; pacing_multiplier: number }` | kb_subjects.py:600 | SubjectWorkspace.tsx |
| `endpoints.subjects.proposals` | `GET` | `/api/subjects/proposals` | — | `{ items: SubjectProfile[]; total: number }` | kb_subjects.py:157 | **none** |
| `endpoints.subjects.topics.patch` | `PATCH` | `/api/subjects/topics/{}` | `d` | `{ ok: boolean; topic: TopicItem }` | kb_subjects.py:539 | SubjectWorkspace.tsx |
| `endpoints.subjects.outcomes.get` | `GET` | `/api/subjects/topics/{}/outcomes` | — | `{ topic_id: number; outcomes: TopicOutcome[] }` | kb_subjects.py:618 | **none** |
| `endpoints.subjects.outcomes.add` | `POST` | `/api/subjects/topics/{}/outcomes` | `{ text }` | `{ ok: boolean; outcomes: TopicOutcome[] }` | kb_subjects.py:628 | SubjectWorkspace.tsx |
| `endpoints.subjects.outcomes.expand` | `POST` | `/api/subjects/topics/{}/outcomes/expand` | — | `{ ok: boolean; outcomes: TopicOutcome[] }` | kb_subjects.py:640 | SubjectWorkspace.tsx |
| `endpoints.subjects.outcomes.complete` | `POST` | `/api/subjects/topics/{}/outcomes/{}/complete` | — | `{ ok: boolean; outcomes: TopicOutcome[] }` | kb_subjects.py:648 | SubjectWorkspace.tsx |
| `endpoints.subjects.topics.recompute` | `POST` | `/api/subjects/topics/{}/recompute` | — | `{ ok: boolean; topic: TopicItem }` | kb_subjects.py:561 | **none** |
| `endpoints.subjects.get` | `GET` | `/api/subjects/{}` | — | `SubjectProfile` | kb_subjects.py:186 | SubjectWorkspace.tsx |
| `endpoints.subjects.confirm` | `POST` | `/api/subjects/{}/confirm` | `d` | `{ profile: SubjectProfile }` | kb_subjects.py:198 | SyllabusImport.tsx |
| `endpoints.subjects.dependencies.get` | `GET` | `/api/subjects/{}/dependencies` | — | `DependencyGraph` | kb_subjects.py:401 | SubjectWorkspace.tsx |
| `endpoints.subjects.dependencies.add` | `POST` | `/api/subjects/{}/dependencies` | `{prereq_topic_id, postreq_topic_id}` | `{ ok: boolean }` | kb_subjects.py:435 | SubjectWorkspace.tsx |
| `endpoints.subjects.dependencies.generate` | `POST` | `/api/subjects/{}/dependencies/generate` | — | `{ created: number }` | kb_subjects.py:413 | SubjectWorkspace.tsx |
| `endpoints.subjects.matchUnits.list` | `GET` | `/api/subjects/{}/match-units` | — | `{ items: UnitMatchCandidate[] }` | kb_subjects.py:352 | SubjectWorkspace.tsx |
| `endpoints.subjects.matchUnits.confirm` | `POST` | `/api/subjects/{}/match-units/confirm` | `{ mapping, }` | `{ ok: boolean; topics_assigned: number }` | kb_subjects.py:377 | SubjectWorkspace.tsx |
| `endpoints.subjects.reject` | `POST` | `/api/subjects/{}/reject` | — | `{ ok: boolean; profile: SubjectProfile }` | kb_subjects.py:222 | SyllabusImport.tsx |
| `endpoints.subjects.roadmap.get` | `GET` | `/api/subjects/{}/roadmap` | — | `{ roadmap: RoadmapItem \| null }` | kb_subjects.py:501 | SubjectWorkspace.tsx |
| `endpoints.subjects.roadmap.generate` | `POST` | `/api/subjects/{}/roadmap/generate` | `d` | `{ roadmap: RoadmapItem }` | kb_subjects.py:482 | SubjectWorkspace.tsx |
| `endpoints.subjects.timeBudget` | `GET` | `/api/subjects/{}/time-budget` | — | `TimeBudgetResponse` | kb_subjects.py:569 | SubjectWorkspace.tsx |
| `endpoints.subjects.topics.list` | `GET` | `/api/subjects/{}/topics` | — | `{ items: TopicItem[] }` | kb_subjects.py:256 | Practice.tsx, SubjectWorkspace.tsx |
| `endpoints.subjects.topics.generate` | `POST` | `/api/subjects/{}/topics/generate` | — | `{ generated: number; fallback: boolean }` | kb_subjects.py:239 | SubjectWorkspace.tsx |
| `endpoints.subjects.topics.confirm` | `POST` | `/api/subjects/{}/topics/{}/confirm` | — | `{ ok: boolean; topic: TopicItem }` | kb_subjects.py:300 | SubjectWorkspace.tsx |
| `endpoints.subjects.topics.merge` | `POST` | `/api/subjects/{}/topics/{}/merge` | `{into_topic_id}` | `{ ok: boolean }` | kb_subjects.py:330 | SubjectWorkspace.tsx |
| `endpoints.subjects.topics.reject` | `POST` | `/api/subjects/{}/topics/{}/reject` | — | `{ ok: boolean; topic: TopicItem }` | kb_subjects.py:313 | SubjectWorkspace.tsx |

#### bookApi — 6 call sites (6 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `bookApi.list` | `GET` | `/api/books` | — | `BookListResponse` | books.py:22 | useReading.ts |
| `bookApi.create` | `POST` | `/api/books` | `d` | `Book` | books.py:44 | useReading.ts, BookGapReader.tsx +1 |
| `bookApi.insights` | `GET` | `/api/books/insights` | — | `BookInsights` | books.py:130 | useReading.ts |
| `bookApi.uploadFile` | `POST` | `/api/books/upload` | — | _untyped_ | books.py:101 | BookGapReader.tsx, Reading.tsx |
| `bookApi.remove` | `DELETE` | `/api/books/{}` | — | `{ ok: boolean }` | books.py:85 | useReading.ts |
| `bookApi.update` | `PUT` | `/api/books/{}` | `d` | `Book` | books.py:66 | useReading.ts, BookGapReader.tsx +1 |

#### bookGapApi — 9 call sites (8 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `bookGapApi.overview` | `GET` | `/api/kb/books/overview` | — | `BookGapOverview` | kb_book_gaps.py:55 | BookGapReader.tsx |
| `bookGapApi.analyze` | `POST` | `/api/kb/books/{}/analyze` | — | _untyped_ | kb_book_gaps.py:64 | BookGapReader.tsx |
| `bookGapApi.dashboard` | `GET` | `/api/kb/books/{}/dashboard` | — | `BookGapDashboard` | kb_book_gaps.py:125 | BookGapReader.tsx |
| `bookGapApi.items` | `GET` | `/api/kb/books/{}/items` | — | `{ items: BookGapItem[] }` | kb_book_gaps.py:135 | BookGapReader.tsx |
| `bookGapApi.setStatus` | `POST` | `/api/kb/books/{}/items/{}/status` | `{ status }` | `BookGapItem` | kb_book_gaps.py:177 | BookGapReader.tsx |
| `bookGapApi.queue` | `GET` | `/api/kb/books/{}/queue` | — | `{ items: BookGapItem[] }` | kb_book_gaps.py:156 | BookGapReader.tsx |
| `bookGapApi.topics` | `GET` | `/api/kb/books/{}/topics` | — | `{ topics: BookGapTopic[] }` | kb_book_gaps.py:84 | **none** |
| `bookGapApi.addTopicToBrain` | `POST` | `/api/kb/books/{}/topics/{}/add-to-brain` | — | _untyped_ | kb_book_gaps.py:110 | BookGapReader.tsx |
| `bookGapApi.analyzeTopic` | `POST` | `/api/kb/books/{}/topics/{}/analyze` | — | `BookGapTopic` | kb_book_gaps.py:95 | BookGapReader.tsx |

#### brainDumpApi — 2 call sites (2 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `brainDumpApi.get` | `GET` | `/api/braindumps` | — | `{ content: string \| null; linked_document_id?: number \| null }` | braindumps.py:28 | BrainDumpWidget.tsx |
| `brainDumpApi.save` | `PUT` | `/api/braindumps` | `{ content }` | `BrainDump` | braindumps.py:42 | BrainDumpWidget.tsx |

#### dailyScheduleApi — 6 call sites (6 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `dailyScheduleApi.list` | `GET` | `/api/dailyschedule` | — | `DailyScheduleItem[]` | daily_schedule.py:35 | DailyScheduleView.tsx, ScheduleBlockModal.tsx +1 |
| `dailyScheduleApi.create` | `POST` | `/api/dailyschedule` | `d` | `DailyScheduleItem` | daily_schedule.py:50 | DailyScheduleView.tsx |
| `dailyScheduleApi.stats` | `GET` | `/api/dailyschedule/stats` | — | `DailyScheduleStats` | daily_schedule.py:159 | DayProgressWidget.tsx |
| `dailyScheduleApi.remove` | `DELETE` | `/api/dailyschedule/{}` | — | `{ ok: boolean }` | daily_schedule.py:134 | DailyScheduleView.tsx |
| `dailyScheduleApi.update` | `PUT` | `/api/dailyschedule/{}` | `d` | `DailyScheduleItem` | daily_schedule.py:93 | DailyScheduleView.tsx |
| `dailyScheduleApi.toggle` | `POST` | `/api/dailyschedule/{}/toggle` | — | `DailyScheduleItem` | daily_schedule.py:146 | DailyScheduleView.tsx |

#### kbCaptureXpApi — 1 call sites (1 referenced by app code, **1 broken**)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `kbCaptureXpApi.award` | `POST` | `/api/api/kb/capture-xp` | — | `{ xp_awarded: number }` | **MISSING** (double `/api`, D-1) | QuestCard.tsx |

#### kbGraphApi — 2 call sites (0 referenced by app code, **2 broken**)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `kbGraphApi.list` | `GET` | `/api/api/kb/graph` | — | `KbGraphResponse` | **MISSING** (double `/api`, D-1) | **none** |
| `kbGraphApi.stats` | `GET` | `/api/api/kb/stats` | — | `KbStats` | **MISSING** (double `/api`, D-1) | **none** |

#### kbRelatedApi — 1 call sites (0 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `kbRelatedApi.forDocument` | `GET` | `/api/kb/documents/{}/related` | — | `KbRelatedResponse` | kb_related.py:23 | **none** |

#### kbSearchApi — 1 call sites (1 referenced by app code, **1 broken**)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `kbSearchApi.query` | `POST` | `/api/api/kb/search` | — | `KbSearchResponse` | **MISSING** (double `/api`, D-1) | Tutor.tsx |

#### moodApi — 1 call sites (1 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `moodApi.analytics` | `GET` | `/api/mood/analytics` | — | `MoodAnalytics` | mood.py:78 | Journal.tsx |

#### notificationApi — 6 call sites (6 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `notificationApi.clearAll` | `DELETE` | `/api/notifications` | — | `{ ok: boolean; deleted: number }` | notifications.py:90 | useNotifications.ts |
| `notificationApi.list` | `GET` | `/api/notifications` | — | `AppNotification[]` | notifications.py:18 | useNotifications.ts |
| `notificationApi.markAllRead` | `POST` | `/api/notifications/mark-all-read` | — | `{ ok: boolean }` | notifications.py:61 | useNotifications.ts |
| `notificationApi.unreadCount` | `GET` | `/api/notifications/unread-count` | — | `{ unread: number }` | notifications.py:31 | useNotifications.ts |
| `notificationApi.remove` | `DELETE` | `/api/notifications/{}` | — | `{ ok: boolean }` | notifications.py:73 | useNotifications.ts |
| `notificationApi.markRead` | `POST` | `/api/notifications/{}/read` | — | `AppNotification` | notifications.py:43 | useNotifications.ts |

#### profileApi — 4 call sites (3 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `profileApi.get` | `GET` | `/api/profile` | — | `{ user: User }` | profile.py:21 | ProfileContext.tsx |
| `profileApi.update` | `PUT` | `/api/profile` | — | `{ user: User }` | profile.py:55 | **none** |
| `profileApi.getPrefs` | `GET` | `/api/profile/prefs` | — | `{ prefs: Record<string, unknown> }` | profile.py:26 | Settings.tsx |
| `profileApi.updatePrefs` | `PUT` | `/api/profile/prefs` | — | `{ prefs: Record<string, unknown> }` | profile.py:38 | Settings.tsx |

#### quizzesHistoryApi — 2 call sites (1 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `quizzesHistoryApi.list` | `GET` | `/api/quizzes/history` | — | `QuizHistoryItem[]` | quizzes.py:72 | Quiz.tsx |
| `quizzesHistoryApi.create` | `POST` | `/api/quizzes/history` | — | `QuizHistoryItem \| null` | quizzes.py:105 | **none** |

#### uploadApi — 1 call sites (1 referenced by app code)

| Function | Method | Path | req | resp | backend | callers |
| --- | --- | --- | --- | --- | --- | --- |
| `uploadApi.upload` | `POST` | `/api/uploads` | — | _untyped_ | uploads.py:71 | _(test only)_ |

### Backend routes with no frontend caller

73 routes. Grouped by module; every entry was confirmed absent from the client by the extractor and by a second, independent grep over the whitespace-stripped `frontend/src` tree for the route's static prefix.

| Module | Routes | Detail |
| --- | --- | --- |
| `assignments.py` | 3 | `GET /api/assignments/analytics` l.28<br>`POST /api/assignments/{assignment_id}/plan` l.147<br>`DELETE /api/exams/{exam_id}` l.194 |
| `auth.py` | 5 | `PUT /api/auth/enrollment` l.184<br>`POST /api/auth/login` l.126<br>`POST /api/auth/logout` l.179<br>`GET /api/auth/me` l.174<br>`POST /api/auth/signup` l.79 |
| `auth_google.py` | 1 | `GET /api/auth/google/callback` l.29 |
| `characters.py` | 3 | `POST /api/characters` l.24<br>`PUT /api/characters/{user_id}` l.33<br>`GET /api/characters/{user_id}/stats` l.65 |
| `daily_quests.py` | 1 | `GET /api/daily-quests` l.20 |
| `fitness.py` | 8 | `DELETE /api/diet-plans/{plan_id}` l.354<br>`DELETE /api/fitness-goals/{goal_id}` l.110<br>`DELETE /api/muscle-groups/{group_id}` l.190<br>`PUT /api/muscle-groups/{group_id}` l.178<br>`DELETE /api/personal-records/{record_id}` l.308<br>`PUT /api/personal-records/{record_id}` l.296<br>`DELETE /api/workout-splits/{split_id}` l.241<br>`DELETE /api/workouts/{workout_id}` l.73 |
| `habits.py` | 1 | `GET /api/habits/{habit_id}` l.90 |
| `kb_attendance.py` | 3 | `POST /api/attendance` l.40<br>`GET /api/attendance/analytics` l.108<br>`GET /api/subjects/{subject_id}/attendance` l.85 |
| `kb_backup.py` | 1 | `POST /api/kb/backup/export` l.20 |
| `kb_capture_xp.py` | 1 | `POST /api/kb/capture-xp` l.25 |
| `kb_categorize.py` | 3 | `POST /api/kb/categorize/accept` l.36<br>`GET /api/kb/categorize/queue` l.27<br>`POST /api/kb/categorize/reject` l.47 |
| `kb_embedding_spaces.py` | 1 | `GET /api/kb/embedding-spaces/{space_id}` l.50 |
| `kb_graph.py` | 1 | `GET /api/kb/documents/{document_id}/neighbors` l.42 |
| `kb_labs.py` | 7 | `GET /api/labs` l.79<br>`DELETE /api/labs/{lab_id}` l.150<br>`PUT /api/labs/{lab_id}` l.114<br>`POST /api/labs/{lab_id}/complete` l.134<br>`GET /api/labs/{lab_id}/prep` l.162<br>`GET /api/subjects/{subject_id}/labs` l.66<br>`POST /api/subjects/{subject_id}/labs` l.91 |
| `kb_metadata.py` | 1 | `GET /api/kb/documents/{document_id}/metadata-proposal` l.16 |
| `kb_search.py` | 1 | `GET /api/kb/search` l.84 |
| `kb_study.py` | 11 | `GET /api/reviews/due` l.159<br>`POST /api/reviews/materialize` l.167<br>`GET /api/sessions/suggested` l.388<br>`GET /api/subjects-ai/next-action` l.278<br>`GET /api/subjects-ai/weak-topics` l.242<br>`GET /api/subjects-ai/{profile_id}/exam-prep` l.202<br>`POST /api/subjects-ai/{profile_id}/exam-prep` l.182<br>`GET /api/subjects-ai/{profile_id}/progress` l.225<br>`GET /api/subjects-ai/{profile_id}/study-plan` l.105<br>`POST /api/subjects-ai/{profile_id}/study-plan` l.82<br>`POST /api/topics/{topic_id}/review` l.134 |
| `mood.py` | 6 | `GET /api/mood` l.41<br>`POST /api/mood` l.27<br>`GET /api/mood/insights` l.88<br>`GET /api/mood/session-params` l.70<br>`GET /api/mood/weekly` l.83<br>`DELETE /api/mood/{mood_id}` l.56 |
| `pomodoro.py` | 1 | `DELETE /api/pomodoro-sessions/{session_id}` l.27 |
| `quests.py` | 4 | `POST /api/quest-tasks` l.99<br>`DELETE /api/quest-tasks/{task_id}` l.130<br>`PUT /api/quest-tasks/{task_id}` l.108<br>`GET /api/quests/{quest_id}/tasks` l.94 |
| `sleep.py` | 7 | `GET /api/sleep` l.44<br>`POST /api/sleep` l.30<br>`GET /api/sleep/analytics` l.86<br>`GET /api/sleep/recommendations` l.95<br>`GET /api/sleep/summary` l.119<br>`DELETE /api/sleep/{sleep_id}` l.72<br>`PUT /api/sleep/{sleep_id}` l.58 |
| `uploads.py` | 2 | `GET /api/uploads` l.108<br>`DELETE /api/uploads/{name}` l.129 |
| `weekly_reset.py` | 1 | `POST /api/weekly-reset` l.18 |

Sum check: 73 rows across 23 modules.

Two entries need a caveat: `POST /api/kb/capture-xp` and `GET /api/kb/search` are listed as uncalled only because the client requests them at `/api/api/...` (D-1), and `POST /api/kb/backup/export` only because the client sends `GET` (D-2). Effectively 70 routes have no client at all; 3 have a client that cannot reach them.

### Frontend endpoint functions with no app caller

96 of 536 functions exported from `services/api` are never referenced from `pages/`, `hooks/`, `components/` or `context/` (test files excluded).

| Domain | Unused functions |
| --- | --- |
| Knowledge base | `endpoints.kb.citations.list`, `endpoints.kb.context.get`, `endpoints.kb.context.put`, `endpoints.kb.dailyNotes.get`, `endpoints.kb.explain.personalized`, `endpoints.kb.folders.tree`, `endpoints.kb.jobs.get`, `endpoints.kb.links.accept`, `endpoints.kb.links.queue`, `endpoints.kb.links.reject`, `endpoints.kb.memory.bump`, `endpoints.kb.memory.decay`, `endpoints.kb.metadata.update`, `endpoints.kb.observability.feedback`, `endpoints.kb.observability.pinPrompt`, `endpoints.kb.observability.prompts`, `endpoints.kb.observability.report`, `endpoints.kb.preferences.nudge`, `endpoints.kb.quizzes.sourceDocument`, `endpoints.kb.reflections.goalProgress`, `endpoints.kb.reindex.documents`, `endpoints.kb.related.list`, `endpoints.kb.research.explain`, `endpoints.kb.research.related`, `endpoints.kb.search.events`, `endpoints.kb.search.purge`, `endpoints.kb.sources.get`, `endpoints.kb.triage.acceptAll`, `endpoints.kb.triage.applySubjects`, `endpoints.kb.triage.dismiss`, `endpoints.kb.triage.dismissAll`, `endpoints.kb.triage.list`, `endpoints.kb.triage.stats`, `endpoints.kb.triage.tag` |
| Fitness hub | `endpoints.fitnessHub.activeDietPlan`, `endpoints.fitnessHub.createDietPlan`, `endpoints.fitnessHub.createPersonalRecord`, `endpoints.fitnessHub.createWorkoutSplit`, `endpoints.fitnessHub.deleteExercise`, `endpoints.fitnessHub.expensesSummary`, `endpoints.fitnessHub.membership`, `endpoints.fitnessHub.personalRecords`, `endpoints.fitnessHub.updateDietPlan`, `endpoints.fitnessHub.updateExercise`, `endpoints.fitnessHub.updateWorkoutSplit`, `endpoints.fitnessHub.weightGoal`, `endpoints.fitnessHub.workoutSplits` |
| Flashcards | `endpoints.flashcards.cards`, `endpoints.flashcards.deleteCard`, `endpoints.flashcards.due`, `endpoints.flashcards.update` |
| Grades | `endpoints.grades.byCourse`, `endpoints.grades.calculate`, `endpoints.grades.update`, `endpoints.grades.updateWeight` |
| Assignments | `endpoints.assignments.byCourse`, `endpoints.assignments.delete`, `endpoints.assignments.update` |
| Courses | `endpoints.courses.delete`, `endpoints.courses.documents`, `endpoints.courses.get` |
| Events | `endpoints.events.create`, `endpoints.events.delete`, `endpoints.events.list` |
| Habits | `endpoints.habits.archive`, `endpoints.habits.byType`, `endpoints.habits.update` |
| Subjects | `endpoints.subjects.outcomes.get`, `endpoints.subjects.proposals`, `endpoints.subjects.topics.recompute` |
| Curriculum | `endpoints.curriculum.institution`, `endpoints.curriculum.program` |
| Daily logs | `endpoints.dailyLogs.delete`, `endpoints.dailyLogs.update` |
| kbGraphApi | `kbGraphApi.list`, `kbGraphApi.stats` |
| Projects | `endpoints.projects.deleteTask`, `endpoints.projects.summary` |
| Summaries | `endpoints.summaries.list`, `endpoints.summaries.remove` |
| bookGapApi | `bookGapApi.topics` |
| Exams | `endpoints.exams.byCourse` |
| Goals | `endpoints.goals.byHabit` |
| kbRelatedApi | `kbRelatedApi.forDocument` |
| Life areas | `endpoints.lifeAreas.goals` |
| Life planner | `endpoints.lifePlanner.quickTasks` |
| Materials | `endpoints.materials.detail` |
| Missions | `endpoints.missions.linked` |
| Notes | `endpoints.notes.byCourse` |
| profileApi | `profileApi.update` |
| Quest centre | `endpoints.questCentre.quickActions` |
| Quizzes | `endpoints.quizzes.analytics` |
| quizzesHistoryApi | `quizzesHistoryApi.create` |
| Reminders | `endpoints.reminders.create` |
| Study plans | `endpoints.studyPlans.get` |
| Users | `endpoints.users.gamification` |

### Upload, download and redirect call sites

| Kind | Client function | Wire request | Backend |
| --- | --- | --- | --- |
| upload (multipart) | `endpoints.materials.upload` | `POST /api/curriculum/units/{}/materials` (`FormData: file`) | `materials.py` |
| upload | `endpoints.assignments.attach` | `POST /api/assignments/{}/attachment` (`file`) | `assignments.py` |
| upload | `endpoints.kb.documents.upload` | `POST /api/kb/documents/upload?source_id=` (`file`) | `kb_documents.py` |
| upload | `endpoints.subjects.importFile` | `POST /api/subjects/import-file` (`file`) | `kb_subjects.py` |
| upload | `bookApi.uploadFile` | `POST /api/books/upload` (`file`) | `books.py` |
| upload | `endpoints.kb.backup.restore` | `POST /api/kb/backup/restore?replace_db=` (`file`) | `kb_backup.py` |
| upload | `uploadApi.upload` | `POST /api/uploads` (`file`, `kind`) | `uploads.py` |
| download | `endpoints.materials.downloadUrl` → `downloadAsFile` | `GET /api/materials/{}/download` | `materials.py` |
| download | `endpoints.kb.citations.exportUrl` | `GET /api/kb/citations/export?format=bibtex` | `kb_citations.py:71` |
| download | `endpoints.kb.mindmap.exportUrl` | `GET /api/kb/documents/{}/mindmap?format=markdown\|opml` | `kb_mindmap.py:17` |
| download | `endpoints.kb.backup.export` | `GET /api/kb/backup/export` — **server only has POST (D-2)** | `kb_backup.py:20` |
| redirect | `endpoints.google.connect` → `window.open(url)` | `GET /api/auth/google` returns an OAuth URL | `auth_google.py` |

### What this means for the Rust port

1. **Freeze 527 `(method, path)` pairs, not 595 routes.** Port the 522 that the client actually resolves (plus the 4 blocked by D-1 and the 1 blocked by D-2 once fixed). The 73 unused backend routes can be postponed per-feature; porting them first burns time on surface no screen calls.
2. **Auth is a database convention, not a middleware.** `current_user()` = "first row of `users`". 71 router modules depend on it. In Rust, implement one extractor that loads/creates that owner row and inject it; do not introduce tokens the client cannot send.
3. **The TS layer is the contract.** 337/595 routes have no `response_model`; 120 return bare `dict`. Generate Rust response structs from `services/api/types/*.ts` + captured golden JSON, and add `response_model`-equivalent typed serialisation on the way out so the 7 field-level drifts in D-4 cannot grow.
4. **Keep the error envelope.** `{detail: string}` (or `{detail: [{msg}]}`) on 4xx/5xx, JSON `{ok: true}` on deletes. Everything the SPA shows in a toast comes from these two shapes.
5. **Paths are `{}`-parameterised and snake_case end-to-end.** No camelCase query keys, no versioning prefix, no trailing-slash tolerance other than `/api/courses/` which the client normalises away. Route matching in Rust (axum/actix) must accept exactly the templates listed above.
6. **Single base `/api` + a static `/uploads` mount.** Files served by the backend are linked directly (`/uploads/...`) from the client, so the Rust service must serve that mount too.
7. **No streaming layer needed.** Polling endpoints (`/api/kb/jobs`, `/api/kb/automation/...`) carry all long-running work.

---

## 10. Baseline test run

### 10.1 Environment and exact commands

| | |
|---|---|
| Repo root | `/mnt/DataSSD/projects/cortex/productivity_app` |
| Interpreter | `backend/.venv/bin/python` — CPython **3.12.12** |
| Pytest | **9.1.1** (no `pytest-timeout`, no `pytest-xdist` installed) |
| Pytest config | root `pyproject.toml`: `testpaths = ["backend/tests"]`, `pythonpath = ["backend"]`, `addopts = "-m 'not live'"` |
| Working tree at run time | `backend/`: 13 modified + 4 untracked (the WIP catalogue in `docs/RUST_MIGRATION_PROGRESS.md`). Baseline is against the **dirty tree**, not `HEAD` (`675d2a1`). |

Commands, verbatim, from the repo root (the root is required — from `backend/`
pytest does not find the root `pyproject.toml` and silently loses `-m 'not live'`):

```bash
# Run A — the suite exactly as asked
backend/.venv/bin/python -m pytest -q

# Run B — same suite, minus one untracked WIP test file that cannot import
backend/.venv/bin/python -m pytest -q --ignore=backend/tests/test_kb_mcp_backlinks.py
```

No source file, test file or configuration was modified for either run; no
failure was fixed. `student_os.db` was opened by neither run (proof in §10.4).

### 10.2 Run A — red at collection (exit 2)

```text
==================================== ERRORS ====================================
___________ ERROR collecting backend/tests/test_kb_mcp_backlinks.py ____________
ImportError while importing test module '.../backend/tests/test_kb_mcp_backlinks.py'.
backend/tests/test_kb_mcp_backlinks.py:8: in <module>
    from app import mcp_server as m
backend/app/mcp_server.py:18: in <module>
    from mcp.server.fastmcp import FastMCP
E   ModuleNotFoundError: No module named 'mcp'
=========================== short test summary info ============================
ERROR backend/tests/test_kb_mcp_backlinks.py
!!!!!!!!!!!!!!!!!!!! Interrupted: 1 error during collection !!!!!!!!!!!!!!!!!!!!
6 deselected, 1 warning, 1 error in 0.63s
```

**Result: `0 passed, 0 failed, 0 skipped` — collection aborted after 0.63 s, `EXIT=2`.**

Root cause (verified, not guessed): `backend/requirements.txt` line 49 is
corrupted. The working-tree diff replaced the final line `# Pillow` (which had
no trailing newline) with `# Pillowmcp>=1.26,<2`, so the `mcp` dependency is
part of a comment and was never installed:

```diff
-# Pillow
\ No newline at end of file
+# Pillowmcp>=1.26,<2
```

`backend/.venv` therefore has no `mcp` module, and the untracked WIP test
`backend/tests/test_kb_mcp_backlinks.py` (also untracked, see §11.11) aborts the
whole session at import time. This is a **pre-existing defect in the dirty
tree**, not something these runs introduced, and it is not a code bug in the
app — `app/mcp_server.py` is never imported by `main.py`.

### 10.3 Run B — baseline for the tracked suite (exit 0)

```text
1788 passed, 1 skipped, 6 deselected, 79 warnings in 439.99s (0:07:19)
EXIT=0
```

Cross-checked with `--collect-only` on the same selection:

```text
1789/1795 tests collected (6 deselected) in 0.55s
```

so the accounting is exact: **1795 collected → 6 deselected (`-m 'not live'`) →
1789 selected → 1788 passed + 1 skipped + 0 failed + 0 errors.**

| Metric | Value |
|---|---|
| Passed | **1788** |
| Failed | **0** |
| Errors | **0** |
| Skipped | **1** |
| Deselected (`live` marker) | **6** |
| Warnings | 79 |
| Wall clock | 439.99 s (7 min 19 s) |
| Test modules executed | 172 (`backend/tests/test_*.py` minus the ignored file; 174 files incl. `conftest.py` and the ignored module) |

The single skip is unconditional and identified by re-running its module with `-rs`:

```text
SKIPPED [1] backend/tests/test_sleep.py:15: Sleep endpoints depend on health subsystem; skip during architecture refactor.
18 passed, 1 skipped, 1 warning in 2.36s
```

`test_sleep.py::test_hours_between_same_day` is the only `@pytest.mark.skip`
that fires; the other skip markers in the tree are conditional (AI-suggestion
availability, Playwright/Chromium, real embedding model presence) and did not
trigger. The 6 deselected tests are the `live`-marked ones
(`pytest -m live` runs them; they spawn uvicorn / hit external services).

The two untracked KB additions from the dirty tree **are** inside this baseline:
`backend/tests/test_kb_eval_graded.py` and `backend/tests/fixtures/kb_eval_real/`
collected and passed. Only the MCP test was excluded, and only because it cannot
import.

### 10.4 Hermeticity: `backend/student_os.db` untouched

Read-only checks around the full suite:

| Check | Before Run B | After Run B |
|---|---|---|
| `md5sum backend/student_os.db` | `d1a3404dd8d43244366bf2e0b9fba07a` | `d1a3404dd8d43244366bf2e0b9fba07a` |
| `stat` size | 181,653,504 | 181,653,504 |
| `stat` mtime | 2026-11-11 15:23:47.629 | 2026-11-11 15:23:47.629 |

Byte-identical and time-identical. The suite is hermetic for the reason
documented in `backend/tests/conftest.py`: `DATABASE_URL` and `UPLOAD_DIR` are
redirected to a `tempfile.mkdtemp()` directory **before** any `app.*` import, so
the app engine (and therefore lifespan `create_all` / `migrate_schema` /
`seed_database`) binds the throwaway file, while the `client` fixture overrides
`get_db` with an in-memory `StaticPool` engine.

Confirmed with a controlled experiment rather than inference — run a
`TestClient` test in isolation and watch all three files:

```text
stat before: student_os.db 1794390827 181653504 · -wal 1797074516 0 · -shm 1797074793 32768
backend/.venv/bin/python -m pytest -q backend/tests/test_health.py   # 2 passed
stat after:  student_os.db 1794390827 181653504 · -wal 1797074516 0 · -shm 1797074793 32768
```

All three epochs unchanged. Caveat worth recording: during the audit window the
`student_os.db-wal` / `student_os.db-shm` **sidecars** did get new mtimes from a
concurrent read-only inspection by another Phase 0 worker (the DB-inventory
slice). The main DB file was never modified — its content hash is identical —
and the isolation experiment above shows the test suite is not the process that
touches even the sidecars.

### 10.5 Reading of the baseline for the migration

- **The tracked Python suite is green**: 1788/1788 selected tests pass in ~7.3
  minutes, single-process, no xdist. That is the reference the Rust port has to
  keep green through `crates/api/tests/api_compat.rs` + `api_parity` work.
- **The only red in the tree is an untracked WIP test blocked by a corrupted
  requirements line**, not by application code. Fixing it needs two lines
  (`mcp>=1.26,<2` restored as its own line, then install) — deliberately **not**
  done here: this slice is read-only and the fix belongs to whoever owns the MCP
  workstream.
- **Determinism for re-runs:** the suite is safe to run repeatedly against the
  same worktree; it leaves no artifacts in `backend/` (temp DB and uploads are
  under `/tmp/slos-test-*` and removed at session end).

---

## 11. Backend route and service inventory

Generated by AST-parsing the backend (no app import for the route table, no DB
access, no source edits). Inputs: every `backend/app/routers/*.py`, `backend/main.py`,
`backend/app/services/**/*.py`, `backend/app/schemas/*.py`, `backend/app/mcp_server.py`.

### 11.1 Method and cross-check

1. **Declared routes (primary source).** `ast.parse` over the 103 router modules (excluding the `__init__.py` lazy registry) collects every `APIRouter(prefix=...)` instance and joins it with each `@<router>.<method>("path")` decorator, recording the handler name, line number, `status_code`, `response_model` and `Depends(...)` defaults. Nothing is read from a running server or from eyeballing.
2. **Independent verification.** `backend/main.py` was imported in `backend/.venv` (import only — the lifespan never runs, no DB is opened) and `app.openapi()` was generated; the (method, path) multisets were diffed.
3. **Result:** AST found **595** router operations; the live app serves **596** — exactly one extra, `GET /api/health`, which is declared directly on `app` in `main.py:226` and is not in any router module. Zero AST-only operations, zero live-only operations beyond that one, **zero duplicate (method, path) pairs**.

> **Third corroboration.** The pre-existing regex dump `docs/_routes_tmp.txt` holds exactly the same 595 (method, path) pairs as the AST pass — no extras, none missing (it lacks the trailing newline, hence `wc -l` = 594). Appendix A supersedes it: the dump carries no handler names, prefixes, tags, `status_code` or `response_model`.

> **Framework behaviour that bites route tooling.** FastAPI 0.140.7 no longer flattens `include_router` into `app.routes`: each of the 103 `include_router` calls appends a lazy `_IncludedRouter` object, so `len(app.routes) == 109` and only **5** of those are real `APIRoute`s (`/openapi.json`, `/docs`, `/docs/oauth2-redirect`, `/redoc`, `/api/health`). A `for r in app.routes` dump therefore reports 1 API route and 103 opaque objects. Use `app.openapi()` for any enumeration, or the AST method above; the two agree exactly.

### 11.2 Counts

| Metric | Value |
|---|---|
| Router modules (`backend/app/routers/*.py`, excl. `__init__.py`) | 103 |
| Routes declared in routers | **595** |
| App-level routes in `main.py` | 1 (`GET /api/health`) |
| **Total operations served** | **596** |
| Distinct paths (OpenAPI) | 486 |
| Router modules not mounted in `main.py` | 0 |
| Duplicate (method, path) pairs | 0 |
| GET / POST / PUT / PATCH / DELETE (served) | 262 / 231 / 49 / 2 / 52 |
| Sync vs async handlers | 593 sync / 2 async |
| Handlers with `Depends(get_db)` | 571 |
| Handlers with `Depends(current_user)` | 335 (56%) |
| Handlers declaring a pydantic request body | 194 |
| Handlers declaring `response_model` | 258 |
| Handlers overriding `status_code` | 10 (201×8, 202×2) |
| Paths with 0 / 1 / 2 path params | 319 / 263 / 13 |

**Mounting.** Every one of the 103 modules is included exactly once. `search.py` is the only aliased import: `main.py` imports it as `global_search` (`backend/app/routers/__init__.py` `_ALIASES`), so its tag is `search` and its paths live at `/api/search*`. There are **no dead/unmounted router files**, no router that declares two `APIRouter` instances, no `api_route(methods=[...])`, no nested `include_router` inside a router module, and no WebSocket routes.

### 11.3 Route volume by domain

| Domain | Router modules | Routes |
|---|---|---|
| Productivity & planning | 14 | 80 |
| Academics | 10 | 75 |
| Projects, goals & gamification | 10 | 59 |
| Learning & wellness | 9 | 78 |
| AI | 1 | 18 |
| Auth & integrations | 6 | 16 |
| Second Brain (KB) | 53 | 269 |
| **Total** | **103** | **595** (+ 1 app-level = 596) |

Largest routers: `fitness` 37 · `kb_subjects` 28 · `kb_personal` 23 · `habits` 20 · `ai` 18 · `kb_learning_plans` 18 · `kb_practice` 15 · `kb_study` 15 · `assignments` 14 · `courses` 14 · `curriculum` 14 · `flashcards` 12.

### 11.4 `main.py` lifespan side effects (startup / shutdown)

`backend/main.py:52–101`. Order matters: the DB schema exists before any router traffic, and the KB background machinery starts last.

| # | Step | Call | Test guard | Notes |
|---|---|---|---|---|
| 1 | Schema create | `Base.metadata.create_all(bind=engine)` | none | No-op for existing tables |
| 2 | Imperative migrations | `migrate_schema()` (`app/database.py`) | none | Idempotent `ALTER TABLE`s + index/trigger fixes |
| 3 | FTS5 schema | `fts.ensure_fts_schema(engine)` | `KB_FTS_ENABLED` | Virtual table + sync triggers |
| 4 | Upload dir | `os.makedirs(settings.UPLOAD_DIR)` | none | Mounted at `/uploads` (StaticFiles) |
| 5 | Seed | `seed_database(db)` | none | Reference data, idempotent |
| 6 | Demo seed | `seed_student_planar(db)` | none | STUDENT-PLANAR demo rows |
| 7 | Job recovery | `jobs.resume_interrupted_jobs()` | `"pytest" not in sys.modules` | `running`→`interrupted`, then re-dispatch queued |
| 8 | Dirty-doc catch-up | `lifecycle.schedule_pending()` | `"pytest" not in sys.modules` | Queues an `auto-refresh` reindex per user with dirty docs; gated by `KB_AUTO_REFRESH` |
| 9 | Folder watcher | `watcher.start_watcher()` | `KB_WATCH_ENABLED` **and** not pytest | Starts 3 daemon threads |
| 10 | Embedding warm-up | `embeddings._get_fastembed()` when `fastembed_available()` | not pytest | Best-effort, exceptions swallowed |
| 11 | Shutdown | `watcher.stop_watcher()` | — | Sets the stop event, joins threads |

Steps 5–6 (seeding) are **not** guarded, so `TestClient`-based tests execute them too — safely, because `backend/tests/conftest.py` redirects `DATABASE_URL` and `UPLOAD_DIR` to a temp directory before importing `app.*`. Steps 7–10 are the ones that would otherwise mutate the developer's real vault/DB during tests.

### 11.5 Services inventory

`backend/app/services/**/*.py`: **153 files, 42,835 LOC** (kb 112 files / 34,442 LOC · top-level 35 / 7,189 LOC · fsrs 6 / 1,204 LOC; LOC = `wc -l`). Most modules carry a module docstring and the purpose column quotes its first line verbatim, so it is the code's own words, not a paraphrase; a blank cell means the module has no docstring.

#### 11.5.1 Top-level services (domain-agnostic + academics/productivity domain logic)

| File | LOC | Purpose (module docstring, first line) |
|---|---|---|
| `services/__init__.py` | 1 | Query aggregation helpers shared by the quest-centre router. |
| `services/ai_cache.py` | 152 | AI response cache — QuestLog's ``ai.controller.js`` NodeCache pattern. |
| `services/ai_client.py` | 142 | AI client facade — provider-agnostic, local-first. |
| `services/ai_fallback.py` | 594 | Deterministic AI fallback generators. |
| `services/ai_insights.py` | 283 | AI productivity insights — QuestLog's ``getUserStats`` + ``getProductivityInsights``. |
| `services/ai_providers.py` | 757 | Configurable AI provider registry (local-first, single-user). |
| `services/analytics.py` | 149 | Study analytics aggregation (99-phase plan, Group 11). |
| `services/classroom_sync.py` | 178 | Google Classroom sync (idempotent merge into Course/Assignment). |
| `services/course_content.py` | 210 | Course content aggregate (Subject Details page payload). |
| `services/course_content_topics.py` | 557 | Subject topic-tree assembly from document outlines. |
| `services/course_derivation.py` | 669 | Derive Course rows from Second Brain tags + Google Classroom resources. |
| `services/curriculum.py` | 82 | Curriculum catalog query helpers used by the router. |
| `services/embeddings.py` | 469 | OpenAI-compatible embedding client (Second Brain Phase 2, Idea 11). |
| `services/enrollment_stats.py` | 142 | Enrollment progress analytics for SyllabusAI (G12). |
| `services/fitness_hub.py` | 312 | Fitness Hub aggregation helpers (99-phase plan, Phases 5-7, 35-38). |
| `services/flashcard_srs.py` | 126 | FSRS-powered flashcard scheduling (Idea 52 — vendored py-fsrs). |
| `services/google_oauth.py` | 206 | Google OAuth2 service (99-phase plan, Group 14). |
| `services/grade_calc.py` | 163 | Grade calculation math — exact port of Shiori-v1. |
| `services/habit_xp.py` | 150 | Gamification engine for the Gamified Habit Tracker ("Gold & Punishment"). |
| `services/ingestion.py` | 46 | Ingestion helpers for SyllabusAI materials. |
| `services/mood.py` | 175 | Mood-driven session design + mood analytics. |
| `services/path_utils.py` | 41 | Path sanitization utilities — single source of truth for turning a KbDocument |
| `services/prompts.py` | 494 | Prompt templates for AI-generated summaries and quizzes. |
| `services/quest_centre.py` | 172 | Aggregation helpers for the Gamified Quest Centre dashboard. |
| `services/quiz_stats.py` | 81 | Quiz attempt aggregation for reviewer analytics + gamification hooks. |
| `services/quizzes.py` | 120 | Quiz generation and scoring service. |
| `services/reading.py` | 43 | Reading tracker service: book insights computation. |
| `services/schedule_catalog.py` | 57 | Catalog constants and validation helpers for the daily schedule. |
| `services/security.py` | 79 | Security utilities kept for the pytest test shim. |
| `services/sleep.py` | 126 | Sleep analytics + bedtime/wake recommendations. |
| `services/srs.py` | 111 | Shared FSRS scheduling helpers (Idea 52 — spaced repetition). |
| `services/study_stats.py` | 43 | Study analytics: per-course assignment completion and aggregated stats. |
| `services/summaries.py` | 115 | Summary generation service with caching and fallback. |
| `services/text_extractor.py` | 93 | Text extraction from uploaded study documents (SyllabusAI materials). |
| `services/users.py` | 51 | Single-owner identity. |

#### 11.5.2 FSRS scheduler (`services/fsrs/`)

| File | LOC | Purpose (module docstring, first line) |
|---|---|---|
| `services/fsrs/__init__.py` | 26 | fsrs (vendored py-fsrs) |
| `services/fsrs/card.py` | 170 | fsrs.card |
| `services/fsrs/rating.py` | 15 |  |
| `services/fsrs/review_log.py` | 120 | fsrs.review_log |
| `services/fsrs/scheduler.py` | 859 | fsrs.scheduler |
| `services/fsrs/state.py` | 14 |  |

#### 11.5.3 KB / Second Brain services (`services/kb/`)

112 modules. Phase labels are the ones the modules declare in their own docstrings (Second Brain Phase 1–9); the unlabelled remainder is foundation (ingest/search/index), workflow glue, and the `auto_*` proposal jobs.

| Declared phase | Modules |
|---|---|
| Phase 1 | 1 |
| Phase 2 | 6 |
| Phase 3 | 6 |
| Phase 4 | 10 |
| Phase 5 | 6 |
| Phase 6 | 6 |
| Phase 7 | 9 |
| Phase 8 | 7 |
| Phase 9 | 11 |
| no phase label (foundation / glue / auto jobs) | 50 |

| File | LOC | Purpose (module docstring, first line) |
|---|---|---|
| `services/kb/__init__.py` | 174 | Second Brain Knowledge Core services (Phase 1, Ideas 1–10). |
| `services/kb/adapt.py` | 245 | Phase 8 adaptive learning paths (Idea 80, phrases 91–97). |
| `services/kb/adaptive.py` | 149 | Phase 7 adaptive question difficulty (Idea 67, phrases 61–70). |
| `services/kb/agents.py` | 359 | Idea 91 — multi-agent architecture. |
| `services/kb/ai_log.py` | 288 | Idea 100 — self-improving assistant + observability. |
| `services/kb/arxiv.py` | 75 | arXiv metadata lookup (Idea 5, phrases 45–48). |
| `services/kb/assignment_intel.py` | 200 | Phase 6 assignment intelligence (Idea 54). |
| `services/kb/auto_categorize.py` | 207 | Idea 81 — auto-categorize new notes into folders (Phase 9 Automation). |
| `services/kb/auto_course_sync.py` | 44 | Course sync automation job (Second Brain dynamic courses). |
| `services/kb/auto_duplicates.py` | 61 | Idea 84 — nightly duplicate scan (Phase 9 Automation). |
| `services/kb/auto_flashcards.py` | 123 | Idea 85 — auto-create flashcards from new notes (Phase 9 Automation). |
| `services/kb/auto_link.py` | 275 | Idea 83 — scheduled auto-link of related notes (Phase 9 Automation). |
| `services/kb/auto_mindmap.py` | 108 | Idea 87 — auto-generate mind maps, scheduled (Phase 9 Automation). |
| `services/kb/auto_plan_sync.py` | 174 | Idea 88 — auto-update study plans on new materials (Phase 9 Automation). |
| `services/kb/auto_revision.py` | 174 | Idea 90 — auto-create revision tasks (Phase 9 Automation). |
| `services/kb/auto_subject_detect.py` | 400 | Auto-detect course subjects from Second Brain documents. |
| `services/kb/auto_summary.py` | 98 | Idea 86 — auto-create summaries, scheduled (Phase 9 Automation). |
| `services/kb/auto_sync.py` | 489 | Idea 89 — auto-sync external repositories (Phase 9 Automation). |
| `services/kb/auto_tag.py` | 76 | Idea 82 — scheduled auto-tag of untagged documents (Phase 9 Automation). |
| `services/kb/automation.py` | 226 | Phase 9 automation registry + runner (Ideas 81–90). |
| `services/kb/backup.py` | 263 | Workflow glue — vault backup & restore. |
| `services/kb/book_gaps.py` | 1853 | Book Knowledge Gap Analyzer. |
| `services/kb/braindump_draft.py` | 234 | Brain dump → structured note migration (Phase 4, Idea 40). |
| `services/kb/budget.py` | 73 | Phase 4 shared generation budget (``KB_DAILY_GEN_LIMIT``). |
| `services/kb/capture_xp.py` | 57 | Phase 7 knowledge-capture & revision XP (Idea 69, phrases 81–90). |
| `services/kb/chunker.py` | 166 | Semantic (heading-aware) chunking (Idea 7). |
| `services/kb/citation_registry.py` | 326 | Citation registry (Phase 4, Idea 36). |
| `services/kb/citations.py` | 72 | Citation resolution (Phase 3, Idea 25, phrases 41–50). |
| `services/kb/concepts.py` | 366 | Concept extraction & canonicalization services (Phase 2, Idea 15, phrases 43-47). |
| `services/kb/connect.py` | 185 | Phase 8 connect-suggestions for new documents (Idea 76). |
| `services/kb/context.py` | 252 | Idea 95 — context-aware responses. |
| `services/kb/corpus.py` | 166 | Per-user corpus cache for the reindex pipeline (shared TF-IDF data). |
| `services/kb/daily_notes.py` | 268 | Daily-note integration (Phase 4, Idea 35). |
| `services/kb/dependencies.py` | 230 | Phase 5 topic dependency DAG (Idea 46, phrases 51–60). |
| `services/kb/domain_service.py` | 555 | Domain service — the Second Brain folder hierarchy as the canonical model. |
| `services/kb/embedder.py` | 353 | Embedding pipeline for the Knowledge Core (Second Brain Phase 2, Idea 11–12). |
| `services/kb/embedding_migration.py` | 846 | Safe, side-by-side embedding-model migration (Second Brain Phase 3). |
| `services/kb/embedding_space.py` | 538 | Embedding spaces: which model a stored vector came from, and which space |
| `services/kb/eval_harness.py` | 271 | Retrieval evaluation harness (Phase 3, Idea 26, phrases 51–60). |
| `services/kb/eval_metrics.py` | 105 | Retrieval evaluation metrics (Phase 3, Idea 26, phrase 54). |
| `services/kb/explain.py` | 254 | Grounded AI explanations (Phase 4 Idea 32, Phase 8 Idea 73). |
| `services/kb/flashcards.py` | 305 | Flashcard candidates from notes (Phase 4, Idea 34). |
| `services/kb/focus.py` | 96 | Focus/Readiness Loop workflow — "what should I study right now". |
| `services/kb/forecast.py` | 266 | Idea 99 — predictive analytics & learning-trajectory forecasting. |
| `services/kb/fts.py` | 372 | Full-text search (Idea 21). |
| `services/kb/fusion.py` | 269 | Idea 94 — knowledge-graph + vector fusion. |
| `services/kb/gap_domains.py` | 1154 | Curated target-domain knowledge base for the Gap Analysis engine. |
| `services/kb/gap_engine.py` | 1032 | Actionable learning/skill-gap engine — the redesigned Gap Analysis. |
| `services/kb/gap_history.py` | 143 | Gap Analysis history — a compact log of analyses per scope over time. |
| `services/kb/gaps.py` | 236 | Phase 8 concept-level knowledge-gap engine (Idea 72). |
| `services/kb/grading.py` | 85 | Phase 7 advanced answer grading (Idea 66, phrases 51–60). |
| `services/kb/graph.py` | 884 | Knowledge-graph helpers (Idea 16, phrases 51-58). |
| `services/kb/grounding.py` | 128 | Grounding: turn search hits into LLM context and map citations back. |
| `services/kb/health.py` | 324 | Knowledge health analysis (Phase 3, Idea 27, phrases 61–70). |
| `services/kb/health_audit.py` | 163 | Vault Health Audit workflow — one dashboard over the existing health signals. |
| `services/kb/integrity.py` | 484 | Index integrity: audit and repair (see decision record 0003). |
| `services/kb/interview.py` | 192 | Phase 7 interview preparation (Idea 65, phrases 41–50). |
| `services/kb/jobs.py` | 399 | Ingestion job queue & status (Idea 10). |
| `services/kb/learning_planner.py` | 1051 | Learning Path Planner service — a personal learning-path architect. |
| `services/kb/lifecycle.py` | 174 | Automatic index lifecycle: keep tags, concepts and graph links in step with |
| `services/kb/markdown_parser.py` | 162 | Markdown parser — frontmatter, wikilinks, tags, callouts, outline (Idea 4). |
| `services/kb/mastery.py` | 376 | Phase 6 mastery + learning-event spine (Ideas 57–58). |
| `services/kb/memory.py` | 197 | Phase 8 long-term learning memory store (Idea 79). |
| `services/kb/memory_longterm.py` | 333 | Idea 92 — long-term memory system. |
| `services/kb/metadata/__init__.py` | 39 | KB document metadata package. |
| `services/kb/metadata/core.py` | 502 | Metadata extraction & enrichment (Idea 13, phrases 22-27, 30). |
| `services/kb/metadata/frontmatter.py` | 86 | Frontmatter parsing helpers — extracted from ``course_derivation.py`` (F4). |
| `services/kb/migrate.py` | 469 | One-time Second Brain vault migration — ``notes/`` + ``daily-life/`` separation. |
| `services/kb/mindmap.py` | 178 | Mind-map generation (Phase 4, Idea 38). |
| `services/kb/mission_tasks.py` | 149 | Vault-derived subtask suggestions for a Mission (audit defect #80). |
| `services/kb/mistakes.py` | 126 | Phase 7 explain-my-mistake analysis (Idea 68, phrases 71–80). |
| `services/kb/mocks.py` | 264 | Phase 7 mock tests & exam simulations (Idea 64, phrases 31–40). |
| `services/kb/neardup.py` | 476 | Near-duplicate detection service (Phase 2, Idea 19, phrases 82-86). |
| `services/kb/next_action.py` | 163 | Phase 6 "what should I study right now" engine (Idea 59), extended in |
| `services/kb/note_quizzes.py` | 135 | Note-generated quizzes (Phase 4, Idea 33). |
| `services/kb/ocr.py` | 85 | OCR for scanned/image-only documents (Idea 6). |
| `services/kb/outdated.py` | 312 | Phase 8 outdated-note detection (Idea 78). |
| `services/kb/pipeline.py` | 322 | Per-document ingestion pipeline (Idea 10, phrase 96). |
| `services/kb/plans.py` | 283 | Phase 6 personalized study plans + exam prep (Ideas 51, 53). |
| `services/kb/portswigger_session.py` | 894 | PortSwigger sign-in session support for the Learning Path Planner. |
| `services/kb/preferences.py` | 204 | Phase 8 learning-preference profile (Idea 71). |
| `services/kb/quality.py` | 288 | Note-quality scoring (Phase 4, Idea 39). |
| `services/kb/query.py` | 137 | Query normalization + expansion (Idea 24). |
| `services/kb/questions.py` | 227 | Phase 7 practice-question bank (Idea 63, phrases 21–30). |
| `services/kb/rag.py` | 324 | Idea 93 — full RAG pipeline hardening. |
| `services/kb/recommendations.py` | 233 | Idea 97 — intelligent recommendation engine. |
| `services/kb/reflections.py` | 405 | Idea 98 — goal planning & reflection system. |
| `services/kb/reindex.py` | 236 | Incremental re-index coordinator (Second Brain Phase 2, Idea 20, phrases 91-98). |
| `services/kb/related.py` | 215 | Related-document inference (Second Brain Phase 2, Idea 17, phrases 61-70). |
| `services/kb/research.py` | 291 | Idea 96 — research assistant. |
| `services/kb/revision.py` | 231 | Phase 6 revision scheduling — FSRS (Idea 52). |
| `services/kb/roadmap.py` | 198 | Phase 5 learning roadmap generation (Idea 47, phrases 61–70). |
| `services/kb/roadmap_schedule.py` | 494 | Roadmap → Study Schedule service. |
| `services/kb/scanner.py` | 535 | Folder watcher scanning (Idea 3). |
| `services/kb/search.py` | 530 | Search orchestration (Phase 3, Ideas 22–23). |
| `services/kb/sessions.py` | 122 | Phase 6 micro-sessions (Idea 60). |
| `services/kb/skills.py` | 198 | Phase 7 skill mapping (Idea 70, phrases 91–99). |
| `services/kb/source_crawler.py` | 815 | Source crawler — Layer 1: discover and persist the REAL platform structure. |
| `services/kb/study_loop.py` | 243 | Study-Session Loop workflow — learning plan × micro-sessions. |
| `services/kb/subjects.py` | 218 | Phase 5 subject service (Ideas 41, 43). |
| `services/kb/suggestions.py` | 246 | Phase 8 missing-note suggestions (Idea 77). |
| `services/kb/summarize.py` | 166 | Document summaries (Phase 4, Idea 31). |
| `services/kb/syllabus.py` | 163 | Phase 5 syllabus parsing pipeline (Idea 42, phrases 11–20). |
| `services/kb/tagger.py` | 554 | Auto-tagging service (Phase 2, Idea 14, phrases 31-40). |
| `services/kb/today.py` | 206 | Workflow glue — the daily "Today" command center. |
| `services/kb/topics.py` | 341 | Phase 5 topic service (Ideas 44, 48, 49, 50). |
| `services/kb/triage.py` | 361 | Workflow glue — new-note triage queue. |
| `services/kb/tutor.py` | 538 | Phase 7 AI tutor — RAG-grounded answers with mandatory citations (Idea 61). |
| `services/kb/units.py` | 174 | Phase 5 unit & lecture segmentation (Idea 45, phrases 41–50). |
| `services/kb/vector_index.py` | 242 | In-process vector index over ``kb_embeddings``. |
| `services/kb/watcher.py` | 396 | Folder watcher (Idea 3, phrases 28–29). |
| `services/kb/weekly_review.py` | 225 | Workflow glue — weekly review ritual. |

The 10 largest service modules (the Rust port's critical path):

| File | LOC |
|---|---|
| `services/kb/book_gaps.py` | 1853 |
| `services/kb/gap_domains.py` | 1154 |
| `services/kb/learning_planner.py` | 1051 |
| `services/kb/gap_engine.py` | 1032 |
| `services/kb/portswigger_session.py` | 894 |
| `services/kb/graph.py` | 884 |
| `services/fsrs/scheduler.py` | 859 |
| `services/kb/embedding_migration.py` | 846 |
| `services/kb/source_crawler.py` | 815 |
| `services/ai_providers.py` | 757 |

### 11.6 Schemas & validation rules

33 schema modules, **150 pydantic models** (150 with declared fields). Validation is deliberately thin: only **11 fields** carry `Field(...)` constraints and only **7 models** use validators. Everything else is either a bare type annotation (pydantic rejects wrong types with FastAPI's 422) or a business rule enforced imperatively in the handler via `HTTPException`.

Fields with explicit constraints:

| Schema file | Model | Field | Type | Constraint |
|---|---|---|---|---|
| `schemas/kb.py` | KbMetadataUpdate | `reading_time_seconds` | `int | None` | `ge=0` |
| `schemas/kb.py` | KbSearchRequest | `query` | `str` | `min_length=1, max_length=500` |
| `schemas/kb.py` | KbSearchRequest | `page` | `int` | `ge=1` |
| `schemas/kb.py` | KbSearchRequest | `page_size` | `int` | `ge=1, le=100` |
| `schemas/kb.py` | KbSearchRequest | `doc_type` | `str | None` | `max_length=20` |
| `schemas/kb.py` | KbSearchRequest | `folder` | `str | None` | `max_length=500` |
| `schemas/kb.py` | KbSearchRequest | `tag` | `str | None` | `max_length=100` |
| `schemas/kb.py` | KbCaptureXpRequest | `amount` | `int` | `ge=0, le=10000` |
| `schemas/mood.py` | MoodCreate | `energy` | `int` | `ge=1, le=5` |
| `schemas/sleep.py` | SleepCreate | `quality` | `int` | `ge=1, le=5` |
| `schemas/sleep.py` | SleepUpdate | `quality` | `Optional[int]` | `ge=1, le=5` |

Models with validators:

| Schema file | Model | Validator decorators |
|---|---|---|
| `schemas/kb.py` | KbSourceResponse | `field_validator('sync_cursor', mode='before')`, `classmethod` |
| `schemas/kb.py` | KbDocumentResponse | `field_validator('quality_detail', mode='before')`, `classmethod`, `field_validator('frontmatter', 'metadata', mode='before')`, `classmethod`, `field_validator('outline', mode='before')`, `classmethod` |
| `schemas/kb.py` | KbJobResponse | `field_validator('summary', mode='before')`, `classmethod` |
| `schemas/kb.py` | KbConceptResponse | `field_validator('aliases', mode='before')`, `classmethod` |
| `schemas/mood.py` | MoodCreate | `field_validator('mood')`, `classmethod` |
| `schemas/sleep.py` | SleepCreate | `field_validator('bedtime', 'wake_time')`, `classmethod` |
| `schemas/sleep.py` | SleepUpdate | `field_validator('bedtime', 'wake_time')`, `classmethod` |

258 of 595 handlers also declare a `response_model`, so the serialized contract (and the OpenAPI schema the frontend mirrors) is mostly generated from these models. The Rust port must reproduce field names, nullability and the 422 error envelope; `docs/API_COMPATIBILITY.md` owns that matrix.

### 11.7 Background work (verified by grep, not assumption)

There is **no** APScheduler, no Celery/RQ, no `asyncio.create_task`, and no FastAPI `BackgroundTasks` anywhere under `backend/app` or `backend/main.py`. All asynchronous work is `threading` + `concurrent.futures`, in three places:

**a) Ingestion job executor — `services/kb/jobs.py`**

- `ThreadPoolExecutor(max_workers=2, thread_name_prefix="kb-jobs")`, created lazily by `get_executor()`.
- `sync_mode()` returns True under pytest **or** when `KB_JOBS_SYNC=true` → jobs run inline; deliberately independent of `AI_ENABLED`.
- Job rows live in `kb_jobs` with a `dedup_key` (the reindex events are deduped as `auto-refresh`), one DB session per batch, never the request session.
- `_reindex_lock = threading.RLock()` serializes reindex jobs (re-entrant: inline mode can nest).
- `resume_interrupted_jobs()` runs at boot: flips stuck `running`→`interrupted`, then re-dispatches every `queued`/`interrupted` job.

**b) Folder watcher — `services/kb/watcher.py`** (started from lifespan, never under pytest)

| Thread | Function | Cadence |
|---|---|---|
| `kb-watcher` (poll) | `_poll_loop` | `KB_WATCH_POLL_INTERVAL` = 30 s; floored to 300 s while the watchdog observer is active |
| event worker | `_event_loop` | debounce `EVENT_DEBOUNCE_SECONDS` = 2 s, hard ceiling `EVENT_MAX_DELAY_SECONDS` = 15 s per burst |
| automation timer | `_auto_loop` | `KB_AUTO_RUN_INTERVAL_SECONDS` = 3600 s (0 disables) |

- One scan at a time (`_scan_lock`); filesystem events only *request* a scan, so an editor's write-rename-touch saves collapse into one pass. Only `created|modified|deleted|moved` are content events.
- `watchdog` is import-guarded; when absent the polling loop is the only trigger and also notices newly added sources.
- All DB writes retry on SQLite `database is locked` (`_retry_locked`, 3 attempts, exponential backoff) because the API server writes the same file.

**c) Automation registry — `services/kb/automation.py`**

- `@auto_job(...)` decorator registers the Phase 9 jobs (auto-tag, auto-categorize, auto-link, auto-duplicates, auto-flashcards, auto-summary, auto-mindmap, plan-sync, course-sync, revision tasks, …) from the modules listed in `FEATURE_MODULES`.
- `run_all(db, user_id)` is driven by the watcher's automation timer; each job is gated by its own `KB_AUTO_*` toggle and a per-run budget, writes a `kb_jobs` row for auditability, and only ever *proposes* rows for a review queue — nothing auto-commits.

**Nightly semantics are timer-based, not cron-based.** The "nightly" jobs (summary, tag, duplicate scan) are the same automation pass on the 1-hour timer; there is no wall-clock schedule to reproduce. `lifecycle.schedule_pending()` at boot is the only startup catch-up.

### 11.8 Auth model — tokenless single user (confirmed)

- **Production is tokenless.** `app/services/users.py:current_user()` returns the first `users` row, creating a minimal `User(name="Owner")` if the table is empty (self-healing), and *never* inspects credentials. Its own docstring says so; 335 of 595 handlers depend on it purely to obtain the owner for `user_id` scoping. No route rejects a request for a missing/invalid token.
- **`app/services/security.py` is a test shim.** `hash_password`/`verify_password` (bcrypt) and `create_bearer_token`/`decode_bearer_token` (HMAC-SHA256, `APP_SECRET`, `exp` claim) exist only so the legacy `_signup` test helpers and per-user isolation tests keep working. The module docstring states they are never used by the application itself.
- **`app/routers/auth.py` (5 routes).** `POST /api/auth/signup` (201; teacher signup requires `TEACHER_SECRET_KEY`, duplicate username/email → 409), `POST /api/auth/login` (no-body legacy login returns the first user + token; credential login verifies bcrypt → 401 on mismatch), `GET /api/auth/me`, `POST /api/auth/logout` (always `{"ok": true}`), `PUT /api/auth/enrollment` (validates institution/program exist and are active → 404).
- **Only real enforcement in the tree:** in-memory per-client-IP login throttling — 10 failures / 60 s window → 429 (`_LOGIN_WINDOW_SECONDS`, `_LOGIN_MAX_FAILURES`), state capped at 10 000 IPs, reset on success. The tokenless legacy login path is exempt.
- **Test shim override.** `backend/tests/conftest.py` replaces `current_user` with `_test_current_user`, which honours a valid bearer token if one is sent (so per-user tests can scope to a second user) and otherwise falls back to the single owner. That override, not the app, is where token verification happens.

Consequence for the Rust port: there is no session, cookie, CSRF or rate-limit middleware to migrate, and no `Authorization` header flows in production. The `/api/auth/*` surface must still exist and return the same shapes because the frontend calls it on boot.

### 11.9 Google integrations (OAuth + Classroom / Gmail / Calendar)

- `services/google_oauth.py` — authorization-code flow against `accounts.google.com`, `oauth2.googleapis.com/token`, `openidconnect.googleapis.com/v1/userinfo`. CSRF `state` is an in-memory dict with a 600 s TTL. Scopes: `classroom.courses.readonly`, `classroom.coursework.me.readonly`, `classroom.student-submissions.me.readonly`, `gmail.readonly`, `calendar.readonly`, `userinfo.profile`, `userinfo.email` — all read-only.
- Tokens persist in a `google_tokens` row (`_save_tokens`), refreshed on demand (`_refresh`), cleared by `clear_token`; `authorized_get()` is the single HTTP wrapper all readers use, and `status()` backs the frontend's connect/disconnect card. Everything is import-guarded: with `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` unset, `is_configured()` is False and the routes return a not-configured status instead of crashing.
- Routers: `auth_google.py` 4 routes (`GET /api/auth/google`, `/callback`, `/status`, `POST /disconnect`); `classroom.py` 2 (`GET /api/classroom/courses`, `/assignments`); `gmail.py` 2 (`GET /api/gmail/unread`, `/messages`); `calendar.py` 1 (`GET /api/calendar/events`). Total 9 routes, all read-only GETs except disconnect.
- `services/classroom_sync.py` (178 LOC) maps Classroom courses/coursework onto the local course/assignment model; it is the only integration that writes domain rows.

### 11.10 Embeddings and vector index (substrate the Rust port must match)

- `services/embeddings.py` (469 LOC) supports three backends behind one interface: `fastembed` (default, local ONNX, GPU via `fastembed-gpu` + CUDA-12 `onnxruntime-gpu`, `EMBEDDINGS_DIM` = 384), an OpenAI-compatible HTTP endpoint taken from the active AI provider (`ai_providers.active_endpoint()` or `AI_BASE_URL`), and a deterministic `hash` backend used by tests (`EMBEDDINGS_BACKEND=hash`). The shared `TextEmbedding` instance is loaded once under a lock and warmed at boot.
- `services/kb/embedding_space.py` records which model produced a vector; `services/kb/embedding_migration.py` moves rows between spaces. The live DB has **no `space` column yet** (see the database inventory, `docs/DATABASE_MIGRATION.md` and the audit's DB section) — that column is uncommitted WIP, so nothing may assume it.
- `services/kb/vector_index.py` keeps an in-process index over `kb_embeddings` keyed by `(engine, user, space)` with a signature check and a generation counter; it is invalidated on writes and by the test fixture between tests. The Rust port needs an equivalent cache or it will pay a full matrix build per search.

### 11.11 MCP server — `backend/app/mcp_server.py` (untracked WIP, inventory only)

- 189 LOC, **untracked in git**, **not imported by `main.py`** and therefore not mounted: it is a separate stdio process (`python -m app.mcp_server`).
- `FastMCP("cortex-second-brain")` exposing 4 tools, all read-only: `search_knowledge` (keyword/semantic/hybrid/graph_fused via the same `run_pipeline` as `POST /api/kb/search`), `get_document`, `get_backlinks` (paged `{total, items}`), `list_documents`.
- Ownership: `resolve_user_id()` uses `CORTEX_MCP_USER_ID` when set (must be an existing user) else the single owner — same tokenless model.
- Guards: `check_schema()` refuses to run against an un-migrated DB (requires `kb_documents`, `kb_chunks`, `kb_edges`, `kb_embedding_spaces`); `_safe` logs and masks any non-`ToolError` exception so SQL/tracebacks never reach the MCP client; `limit` is validated to 1..50.
- **It does not run today:** `mcp` is not installed in `backend/.venv`, and `backend/requirements.txt` line 49 is corrupted — `# Pillow` lost its newline and became `# Pillowmcp>=1.26,<2`, so the `mcp` requirement is commented out. That is also why the untracked `backend/tests/test_kb_mcp_backlinks.py` fails collection (see §10).

### 11.12 Notes for the Rust port

- 596 operations is the cutover surface; the domain split in §11.3 is the natural fan-out order, and the KB block (53 routers, 269 routes) is the part that cannot be ported without the search/embedding stack.
- Route paths carry no global `/api` prefix in code — each router's `prefix` includes it. The Rust router must register the same absolute paths, including the 30 modules whose prefix is exactly `/api` (no sub-prefix): `assignments.py`, `books.py`, `characters.py`, `daily_logs.py`, `daily_quests.py`, `eisenhower.py`, `events.py`, `fitness.py`, `fitness_hub.py`, `habit_tracker.py`, `habits.py`, `journal.py`, `kb_attendance.py`, `kb_labs.py`, `kb_personal.py`, `kb_study.py`, `life_areas.py`, `life_planner.py`, `materials.py`, `missions.py`, `notes.py`, `pomodoro.py`, `projects.py`, `quest_centre.py`, `quests.py`, `rewards.py`, `schedule_events.py`, `search.py`, `tasks.py`, `weekly_reset.py`.
- Ordering is contract: FastAPI matches routes in include order, and several `/api`-prefixed routers declare literals next to parameterised siblings (e.g. `/api/courses/{course_id}/assignments` vs `/api/assignments`). Appendix A lists include order, so the axum `Router` can be built in the same sequence.
- 571 of 595 handlers take `Session` from `Depends(get_db)`; the Rust handlers need an extractor with the same lifetime, not a per-call connection.

### Appendix A — full route table (596 operations, generated)

`#` = position in the served sequence (router include order from `main.py`, then declaration order inside each module). `Status`/`Response` are the decorator overrides; blank means the FastAPI default (200 + inferred model).

| # | Method | Path | Handler | File | Router var | Async | Status | Response model |
|---|---|---|---|---|---|---|---|---|
| 1 | GET | `/api/assignments/analytics` | `assignment_analytics` | `assignments.py` | `router` | sync |  | `AssignmentAnalyticsResponse` |
| 2 | GET | `/api/assignments` | `list_assignments` | `assignments.py` | `router` | sync |  | `List[AssignmentResponse]` |
| 3 | GET | `/api/courses/{course_id}/assignments` | `list_course_assignments` | `assignments.py` | `router` | sync |  | `List[AssignmentResponse]` |
| 4 | POST | `/api/assignments` | `create_assignment` | `assignments.py` | `router` | sync |  | `AssignmentResponse` |
| 5 | PUT | `/api/assignments/{assignment_id}` | `update_assignment` | `assignments.py` | `router` | sync |  | `AssignmentResponse` |
| 6 | POST | `/api/assignments/{assignment_id}/status` | `update_assignment_status` | `assignments.py` | `router` | sync |  | `AssignmentResponse` |
| 7 | POST | `/api/assignments/{assignment_id}/complete` | `complete_assignment` | `assignments.py` | `router` | sync |  | `AssignmentResponse` |
| 8 | POST | `/api/assignments/{assignment_id}/attachment` | `upload_assignment_attachment` | `assignments.py` | `router` | sync |  | `AssignmentResponse` |
| 9 | POST | `/api/assignments/{assignment_id}/plan` | `plan_assignment_endpoint` | `assignments.py` | `router` | sync |  |  |
| 10 | GET | `/api/exams` | `list_exams` | `assignments.py` | `router` | sync |  | `List[ExamResponse]` |
| 11 | GET | `/api/courses/{course_id}/exams` | `list_course_exams` | `assignments.py` | `router` | sync |  | `List[ExamResponse]` |
| 12 | DELETE | `/api/assignments/{assignment_id}` | `delete_assignment` | `assignments.py` | `router` | sync |  |  |
| 13 | DELETE | `/api/exams/{exam_id}` | `delete_exam` | `assignments.py` | `router` | sync |  |  |
| 14 | POST | `/api/exams` | `create_exam` | `assignments.py` | `router` | sync |  | `ExamResponse` |
| 15 | GET | `/api/profile` | `get_profile` | `profile.py` | `router` | sync |  | `dict` |
| 16 | GET | `/api/profile/prefs` | `get_prefs` | `profile.py` | `router` | sync |  | `dict` |
| 17 | PUT | `/api/profile/prefs` | `update_prefs` | `profile.py` | `router` | sync |  | `dict` |
| 18 | PUT | `/api/profile` | `update_profile` | `profile.py` | `router` | sync |  | `dict` |
| 19 | PUT | `/api/profile/enrollment` | `update_enrollment` | `profile.py` | `router` | sync |  | `dict` |
| 20 | GET | `/api/courses/` | `list_courses` | `courses.py` | `router` | sync |  | `List[CourseResponse]` |
| 21 | GET | `/api/courses/sync-status` | `courses_sync_status` | `courses.py` | `router` | sync |  |  |
| 22 | GET | `/api/courses/resources` | `course_resources` | `courses.py` | `router` | sync |  |  |
| 23 | GET | `/api/courses/{course_id}` | `get_course` | `courses.py` | `router` | sync |  | `CourseResponse` |
| 24 | POST | `/api/courses/` | `create_course` | `courses.py` | `router` | sync |  | `CourseResponse` |
| 25 | PUT | `/api/courses/{course_id}` | `update_course` | `courses.py` | `router` | sync |  | `CourseResponse` |
| 26 | DELETE | `/api/courses/{course_id}` | `delete_course` | `courses.py` | `router` | sync |  |  |
| 27 | GET | `/api/courses/{course_id}/documents` | `course_documents_endpoint` | `courses.py` | `router` | sync |  |  |
| 28 | GET | `/api/courses/{course_id}/content` | `course_content_endpoint` | `courses.py` | `router` | sync |  |  |
| 29 | GET | `/api/courses/{course_id}/gaps` | `course_gaps_endpoint` | `courses.py` | `router` | sync |  |  |
| 30 | POST | `/api/courses/{course_id}/gaps/analyze` | `course_gaps_reanalyze` | `courses.py` | `router` | sync |  |  |
| 31 | GET | `/api/courses/{course_id}/gaps/history` | `course_gaps_history` | `courses.py` | `router` | sync |  |  |
| 32 | POST | `/api/courses/{course_id}/resync` | `resync_course` | `courses.py` | `router` | sync |  |  |
| 33 | POST | `/api/courses/sync-kb` | `sync_courses_from_kb` | `courses.py` | `router` | sync |  |  |
| 34 | GET | `/api/notes` | `list_notes` | `notes.py` | `router` | sync |  | `List[NoteResponse]` |
| 35 | GET | `/api/courses/{course_id}/notes` | `list_course_notes` | `notes.py` | `router` | sync |  | `List[NoteResponse]` |
| 36 | POST | `/api/notes` | `create_note` | `notes.py` | `router` | sync |  | `NoteResponse` |
| 37 | PUT | `/api/notes/{note_id}` | `update_note` | `notes.py` | `router` | sync |  | `NoteResponse` |
| 38 | PUT | `/api/notes/{note_id}/pin` | `pin_note` | `notes.py` | `router` | sync |  | `NotePinResponse` |
| 39 | DELETE | `/api/notes/{note_id}` | `delete_note` | `notes.py` | `router` | sync |  |  |
| 40 | DELETE | `/api/goals/{goal_id}` | `delete_goal` | `notes.py` | `router` | sync |  |  |
| 41 | GET | `/api/goals` | `list_goals` | `notes.py` | `router` | sync |  | `List[GoalResponse]` |
| 42 | POST | `/api/goals` | `create_goal` | `notes.py` | `router` | sync |  | `GoalResponse` |
| 43 | PUT | `/api/goals/{goal_id}` | `update_goal` | `notes.py` | `router` | sync |  | `GoalResponse` |
| 44 | POST | `/api/goals/{goal_id}/complete` | `complete_goal` | `notes.py` | `router` | sync |  | `GoalResponse` |
| 45 | GET | `/api/tasks` | `list_tasks` | `tasks.py` | `router` | sync |  | `List[TaskResponse]` |
| 46 | POST | `/api/tasks` | `create_task` | `tasks.py` | `router` | sync |  | `TaskResponse` |
| 47 | PUT | `/api/tasks/{task_id}` | `update_task` | `tasks.py` | `router` | sync |  | `TaskResponse` |
| 48 | DELETE | `/api/tasks/{task_id}` | `delete_task` | `tasks.py` | `router` | sync |  |  |
| 49 | GET | `/api/reminders` | `list_reminders` | `tasks.py` | `router` | sync |  | `List[ReminderResponse]` |
| 50 | POST | `/api/reminders` | `create_reminder` | `tasks.py` | `router` | sync |  | `ReminderResponse` |
| 51 | PUT | `/api/reminders/{reminder_id}` | `update_reminder` | `tasks.py` | `router` | sync |  | `ReminderResponse` |
| 52 | GET | `/api/habits` | `list_habits` | `habits.py` | `router` | sync |  | `List[HabitResponse]` |
| 53 | GET | `/api/habits/good` | `list_good_habits` | `habits.py` | `router` | sync |  | `List[HabitResponse]` |
| 54 | GET | `/api/habits/bad` | `list_bad_habits` | `habits.py` | `router` | sync |  | `List[HabitResponse]` |
| 55 | GET | `/api/habits/today` | `habits_today` | `habits.py` | `router` | sync |  |  |
| 56 | GET | `/api/habits/heatmaps` | `habit_heatmaps_batch` | `habits.py` | `router` | sync |  |  |
| 57 | GET | `/api/habits/{habit_id}` | `get_habit` | `habits.py` | `router` | sync |  | `HabitResponse` |
| 58 | POST | `/api/habits` | `create_habit` | `habits.py` | `router` | sync |  | `HabitResponse` |
| 59 | PUT | `/api/habits/{habit_id}` | `update_habit` | `habits.py` | `router` | sync |  | `HabitResponse` |
| 60 | PUT | `/api/habits/{habit_id}/goal` | `update_habit_goal` | `habits.py` | `router` | sync |  | `HabitResponse` |
| 61 | DELETE | `/api/habits/{habit_id}` | `delete_habit` | `habits.py` | `router` | sync |  |  |
| 62 | POST | `/api/habits/{habit_id}/archive` | `archive_habit` | `habits.py` | `router` | sync |  | `HabitResponse` |
| 63 | POST | `/api/habits/{habit_id}/unarchive` | `unarchive_habit` | `habits.py` | `router` | sync |  | `HabitResponse` |
| 64 | GET | `/api/habits/{habit_id}/logs` | `list_habit_logs` | `habits.py` | `router` | sync |  | `List[HabitLogResponse]` |
| 65 | POST | `/api/habit-logs` | `create_habit_log` | `habits.py` | `router` | sync |  | `HabitLogResponse` |
| 66 | PUT | `/api/habit-logs/{log_id}` | `update_habit_log` | `habits.py` | `router` | sync |  | `HabitLogResponse` |
| 67 | DELETE | `/api/habit-logs/{log_id}` | `delete_habit_log` | `habits.py` | `router` | sync |  |  |
| 68 | GET | `/api/habit-logs/calendar` | `habit_logs_calendar` | `habits.py` | `router` | sync |  |  |
| 69 | POST | `/api/habit-logs/reorder` | `reorder_habit_logs` | `habits.py` | `router` | sync |  |  |
| 70 | GET | `/api/habits/{habit_id}/stats` | `habit_stats` | `habits.py` | `router` | sync |  |  |
| 71 | GET | `/api/habits/{habit_id}/heatmap` | `habit_heatmap` | `habits.py` | `router` | sync |  |  |
| 72 | GET | `/api/pomodoro-sessions` | `list_sessions` | `pomodoro.py` | `router` | sync |  | `List[PomodoroSessionResponse]` |
| 73 | POST | `/api/pomodoro-sessions` | `create_session` | `pomodoro.py` | `router` | sync |  | `PomodoroSessionResponse` |
| 74 | DELETE | `/api/pomodoro-sessions/{session_id}` | `delete_pomodoro_session` | `pomodoro.py` | `router` | sync |  |  |
| 75 | GET | `/api/workouts` | `list_workouts` | `fitness.py` | `router` | sync |  | `List[WorkoutResponse]` |
| 76 | GET | `/api/fitness/week-actuals` | `get_week_actuals` | `fitness.py` | `router` | sync |  |  |
| 77 | POST | `/api/workouts` | `create_workout` | `fitness.py` | `router` | sync |  | `WorkoutResponse` |
| 78 | DELETE | `/api/workouts/{workout_id}` | `delete_workout` | `fitness.py` | `router` | sync |  |  |
| 79 | GET | `/api/fitness-goals` | `list_fitness_goals` | `fitness.py` | `router` | sync |  | `List[FitnessGoalResponse]` |
| 80 | POST | `/api/fitness-goals` | `create_fitness_goal` | `fitness.py` | `router` | sync |  | `FitnessGoalResponse` |
| 81 | PUT | `/api/fitness-goals/{goal_id}` | `update_fitness_goal` | `fitness.py` | `router` | sync |  | `FitnessGoalResponse` |
| 82 | DELETE | `/api/fitness-goals/{goal_id}` | `delete_fitness_goal` | `fitness.py` | `router` | sync |  |  |
| 83 | GET | `/api/exercises` | `list_exercises` | `fitness.py` | `router` | sync |  | `List[ExerciseResponse]` |
| 84 | POST | `/api/exercises` | `create_exercise` | `fitness.py` | `router` | sync |  | `ExerciseResponse` |
| 85 | PUT | `/api/exercises/{exercise_id}` | `update_exercise` | `fitness.py` | `router` | sync |  | `ExerciseResponse` |
| 86 | DELETE | `/api/exercises/{exercise_id}` | `delete_exercise` | `fitness.py` | `router` | sync |  |  |
| 87 | GET | `/api/muscle-groups` | `list_muscle_groups` | `fitness.py` | `router` | sync |  | `List[MuscleGroupResponse]` |
| 88 | POST | `/api/muscle-groups` | `create_muscle_group` | `fitness.py` | `router` | sync |  | `MuscleGroupResponse` |
| 89 | PUT | `/api/muscle-groups/{group_id}` | `update_muscle_group` | `fitness.py` | `router` | sync |  | `MuscleGroupResponse` |
| 90 | DELETE | `/api/muscle-groups/{group_id}` | `delete_muscle_group` | `fitness.py` | `router` | sync |  |  |
| 91 | GET | `/api/muscle-groups/{group_id}/exercises` | `muscle_group_exercises` | `fitness.py` | `router` | sync |  | `List[ExerciseResponse]` |
| 92 | GET | `/api/workout-splits` | `list_workout_splits` | `fitness.py` | `router` | sync |  | `List[WorkoutSplitResponse]` |
| 93 | POST | `/api/workout-splits` | `create_workout_split` | `fitness.py` | `router` | sync |  | `WorkoutSplitResponse` |
| 94 | PUT | `/api/workout-splits/{split_id}` | `update_workout_split` | `fitness.py` | `router` | sync |  | `WorkoutSplitResponse` |
| 95 | DELETE | `/api/workout-splits/{split_id}` | `delete_workout_split` | `fitness.py` | `router` | sync |  |  |
| 96 | GET | `/api/expenses` | `list_expenses` | `fitness.py` | `router` | sync |  | `List[ExpenseResponse]` |
| 97 | GET | `/api/expenses/summary` | `get_expenses_summary` | `fitness.py` | `router` | sync |  | `ExpenseSummary` |
| 98 | POST | `/api/expenses` | `create_expense` | `fitness.py` | `router` | sync |  | `ExpenseResponse` |
| 99 | DELETE | `/api/expenses/{expense_id}` | `delete_expense` | `fitness.py` | `router` | sync |  |  |
| 100 | GET | `/api/personal-records` | `list_personal_records` | `fitness.py` | `router` | sync |  | `List[PersonalRecordResponse]` |
| 101 | POST | `/api/personal-records` | `create_personal_record` | `fitness.py` | `router` | sync |  | `PersonalRecordResponse` |
| 102 | PUT | `/api/personal-records/{record_id}` | `update_personal_record` | `fitness.py` | `router` | sync |  | `PersonalRecordResponse` |
| 103 | DELETE | `/api/personal-records/{record_id}` | `delete_personal_record` | `fitness.py` | `router` | sync |  |  |
| 104 | GET | `/api/diet-plans` | `list_diet_plans` | `fitness.py` | `router` | sync |  | `List[DietPlanResponse]` |
| 105 | GET | `/api/diet-plans/active` | `get_active_diet_plan` | `fitness.py` | `router` | sync |  | `Optional[DietPlanResponse]` |
| 106 | POST | `/api/diet-plans` | `create_diet_plan` | `fitness.py` | `router` | sync |  | `DietPlanResponse` |
| 107 | PUT | `/api/diet-plans/{plan_id}` | `update_diet_plan` | `fitness.py` | `router` | sync |  | `DietPlanResponse` |
| 108 | DELETE | `/api/diet-plans/{plan_id}` | `delete_diet_plan` | `fitness.py` | `router` | sync |  |  |
| 109 | GET | `/api/users/{user_id}/weight-goal` | `get_weight_goal` | `fitness.py` | `router` | sync |  |  |
| 110 | PUT | `/api/users/{user_id}/weight-goal` | `update_weight_goal` | `fitness.py` | `router` | sync |  |  |
| 111 | GET | `/api/users/{user_id}/membership` | `get_membership` | `fitness.py` | `router` | sync |  |  |
| 112 | GET | `/api/journal-entries` | `list_entries` | `journal.py` | `router` | sync |  | `List[JournalEntryResponse]` |
| 113 | POST | `/api/journal-entries` | `create_entry` | `journal.py` | `router` | sync |  | `JournalEntryResponse` |
| 114 | PUT | `/api/journal-entries/{entry_id}` | `update_entry` | `journal.py` | `router` | sync |  | `JournalEntryResponse` |
| 115 | DELETE | `/api/journal-entries/{entry_id}` | `delete_journal_entry` | `journal.py` | `router` | sync |  |  |
| 116 | GET | `/api/quests` | `list_quests` | `quests.py` | `router` | sync |  | `List[QuestResponse]` |
| 117 | POST | `/api/quests` | `create_quest` | `quests.py` | `router` | sync |  | `QuestResponse` |
| 118 | PUT | `/api/quests/{quest_id}` | `update_quest` | `quests.py` | `router` | sync |  | `QuestResponse` |
| 119 | POST | `/api/quests/{quest_id}/complete` | `complete_quest` | `quests.py` | `router` | sync |  | `QuestResponse` |
| 120 | GET | `/api/quests/{quest_id}/tasks` | `list_quest_tasks` | `quests.py` | `router` | sync |  | `List[QuestTaskResponse]` |
| 121 | POST | `/api/quest-tasks` | `create_quest_task` | `quests.py` | `router` | sync |  | `QuestTaskResponse` |
| 122 | PUT | `/api/quest-tasks/{task_id}` | `update_quest_task` | `quests.py` | `router` | sync |  | `QuestTaskResponse` |
| 123 | DELETE | `/api/quests/{quest_id}` | `delete_quest` | `quests.py` | `router` | sync |  |  |
| 124 | DELETE | `/api/quest-tasks/{task_id}` | `delete_quest_task` | `quests.py` | `router` | sync |  |  |
| 125 | GET | `/api/projects` | `list_projects` | `projects.py` | `router` | sync |  | `List[ProjectResponse]` |
| 126 | POST | `/api/projects` | `create_project` | `projects.py` | `router` | sync |  | `ProjectResponse` |
| 127 | PUT | `/api/projects/{project_id}` | `update_project` | `projects.py` | `router` | sync |  | `ProjectResponse` |
| 128 | GET | `/api/projects/{project_id}/tasks` | `list_project_tasks` | `projects.py` | `router` | sync |  | `List[ProjectTaskResponse]` |
| 129 | POST | `/api/project-tasks` | `create_project_task` | `projects.py` | `router` | sync |  | `ProjectTaskResponse` |
| 130 | PUT | `/api/project-tasks/{task_id}` | `update_project_task` | `projects.py` | `router` | sync |  | `ProjectTaskResponse` |
| 131 | DELETE | `/api/projects/{project_id}` | `delete_project` | `projects.py` | `router` | sync |  |  |
| 132 | DELETE | `/api/project-tasks/{task_id}` | `delete_project_task` | `projects.py` | `router` | sync |  |  |
| 133 | GET | `/api/projects/summaries` | `project_summaries_batch` | `projects.py` | `router` | sync |  |  |
| 134 | GET | `/api/projects/{project_id}/summary` | `project_summary` | `projects.py` | `router` | sync |  |  |
| 135 | GET | `/api/life-areas` | `list_life_areas` | `life_areas.py` | `router` | sync |  | `List[LifeAreaResponse]` |
| 136 | POST | `/api/life-areas` | `create_life_area` | `life_areas.py` | `router` | sync |  | `LifeAreaResponse` |
| 137 | PUT | `/api/life-areas/{area_id}` | `update_life_area` | `life_areas.py` | `router` | sync |  | `LifeAreaResponse` |
| 138 | DELETE | `/api/life-areas/{area_id}` | `delete_life_area` | `life_areas.py` | `router` | sync |  |  |
| 139 | GET | `/api/life-areas/{area_id}/goals` | `life_area_goals` | `life_areas.py` | `router` | sync |  | `List[GoalResponse]` |
| 140 | POST | `/api/life-areas/{area_id}/complete` | `complete_life_area` | `life_areas.py` | `router` | sync |  | `LifeAreaResponse` |
| 141 | GET | `/api/characters/{user_id}` | `get_character` | `characters.py` | `router` | sync |  | `CharacterResponse` |
| 142 | POST | `/api/characters` | `create_character` | `characters.py` | `router` | sync |  | `CharacterResponse` |
| 143 | PUT | `/api/characters/{user_id}` | `update_character` | `characters.py` | `router` | sync |  | `CharacterResponse` |
| 144 | POST | `/api/characters/{user_id}/xp` | `add_xp` | `characters.py` | `router` | sync |  | `CharacterResponse` |
| 145 | GET | `/api/characters/{user_id}/stats` | `get_character_stats` | `characters.py` | `router` | sync |  | `CharacterResponse` |
| 146 | GET | `/api/rewards` | `list_rewards` | `rewards.py` | `router` | sync |  | `List[RewardResponse]` |
| 147 | POST | `/api/rewards` | `create_reward` | `rewards.py` | `router` | sync |  | `RewardResponse` |
| 148 | PUT | `/api/rewards/{reward_id}` | `update_reward` | `rewards.py` | `router` | sync |  | `RewardResponse` |
| 149 | DELETE | `/api/rewards/{reward_id}` | `delete_reward` | `rewards.py` | `router` | sync |  |  |
| 150 | POST | `/api/rewards/{reward_id}/claim` | `claim_reward` | `rewards.py` | `router` | sync |  | `ClaimRewardResponse` |
| 151 | GET | `/api/rewards/claimed` | `list_claimed_rewards` | `rewards.py` | `router` | sync |  | `List[RewardResponse]` |
| 152 | GET | `/api/missions` | `list_missions` | `missions.py` | `router` | sync |  | `List[MissionResponse]` |
| 153 | POST | `/api/missions` | `create_mission` | `missions.py` | `router` | sync |  | `MissionResponse` |
| 154 | PUT | `/api/missions/{mission_id}` | `update_mission` | `missions.py` | `router` | sync |  | `MissionResponse` |
| 155 | DELETE | `/api/missions/{mission_id}` | `delete_mission` | `missions.py` | `router` | sync |  |  |
| 156 | POST | `/api/missions/{mission_id}/complete` | `complete_mission` | `missions.py` | `router` | sync |  | `MissionResponse` |
| 157 | GET | `/api/missions/{mission_id}/linked` | `mission_linked_quests` | `missions.py` | `router` | sync |  | `List[QuestResponse]` |
| 158 | GET | `/api/missions/{mission_id}/vault-tasks` | `list_vault_task_suggestions` | `missions.py` | `router` | sync |  |  |
| 159 | GET | `/api/missions/{mission_id}/tasks` | `list_mission_tasks` | `missions.py` | `router` | sync |  | `List[MissionTaskResponse]` |
| 160 | POST | `/api/missions/{mission_id}/tasks` | `create_mission_task` | `missions.py` | `router` | sync |  | `MissionTaskResponse` |
| 161 | PUT | `/api/mission-tasks/{task_id}` | `update_mission_task` | `missions.py` | `router` | sync |  | `MissionTaskResponse` |
| 162 | DELETE | `/api/mission-tasks/{task_id}` | `delete_mission_task` | `missions.py` | `router` | sync |  |  |
| 163 | GET | `/api/schedule` | `list_schedule_events` | `schedule_events.py` | `router` | sync |  | `List[ScheduleEventResponse]` |
| 164 | POST | `/api/schedule` | `create_schedule_event` | `schedule_events.py` | `router` | sync |  | `ScheduleEventResponse` |
| 165 | PUT | `/api/schedule/{event_id}` | `update_schedule_event` | `schedule_events.py` | `router` | sync |  | `ScheduleEventResponse` |
| 166 | DELETE | `/api/schedule/{event_id}` | `delete_schedule_event` | `schedule_events.py` | `router` | sync |  |  |
| 167 | GET | `/api/daily-quests` | `get_or_create_daily_quests` | `daily_quests.py` | `router` | sync |  | `List[QuestResponse]` |
| 168 | POST | `/api/weekly-reset` | `weekly_reset` | `weekly_reset.py` | `router` | sync |  | `dict` |
| 169 | GET | `/api/vault/summary` | `vault_summary` | `vault.py` | `router` | sync |  |  |
| 170 | GET | `/api/vault/tasks` | `vault_tasks` | `vault.py` | `router` | sync |  | `List[TaskResponse]` |
| 171 | GET | `/api/vault/calendar` | `vault_calendar` | `vault.py` | `router` | sync |  |  |
| 172 | GET | `/api/vault/database` | `vault_database_counts` | `vault.py` | `router` | sync |  |  |
| 173 | GET | `/api/daily-logs` | `list_daily_logs` | `daily_logs.py` | `router` | sync |  | `List[DailyLogResponse]` |
| 174 | POST | `/api/daily-logs` | `create_daily_log` | `daily_logs.py` | `router` | sync |  | `DailyLogResponse` |
| 175 | PUT | `/api/daily-logs/{log_id}` | `update_daily_log` | `daily_logs.py` | `router` | sync |  | `DailyLogResponse` |
| 176 | DELETE | `/api/daily-logs/{log_id}` | `delete_daily_log` | `daily_logs.py` | `router` | sync |  |  |
| 177 | GET | `/api/daily-logs/stats` | `daily_log_stats` | `daily_logs.py` | `router` | sync |  |  |
| 178 | GET | `/api/events` | `list_events` | `events.py` | `router` | sync |  | `List[EventResponse]` |
| 179 | POST | `/api/events` | `create_event` | `events.py` | `router` | sync |  | `EventResponse` |
| 180 | PUT | `/api/events/{event_id}` | `update_event` | `events.py` | `router` | sync |  | `EventResponse` |
| 181 | DELETE | `/api/events/{event_id}` | `delete_event` | `events.py` | `router` | sync |  |  |
| 182 | GET | `/api/events/today` | `events_today` | `events.py` | `router` | sync |  | `List[EventResponse]` |
| 183 | GET | `/api/life-planner/summary` | `life_planner_summary` | `life_planner.py` | `router` | sync |  |  |
| 184 | GET | `/api/quick-tasks` | `quick_tasks` | `life_planner.py` | `router` | sync |  |  |
| 185 | GET | `/api/eisenhower/matrix` | `eisenhower_matrix` | `eisenhower.py` | `router` | sync |  |  |
| 186 | POST | `/api/eisenhower/tasks/{task_id}/complete` | `complete_eisenhower_task` | `eisenhower.py` | `router` | sync |  | `TaskResponse` |
| 187 | GET | `/api/quest-centre/status-window` | `get_status_window` | `quest_centre.py` | `router` | sync |  |  |
| 188 | GET | `/api/quest-centre/progress` | `get_progress` | `quest_centre.py` | `router` | sync |  |  |
| 189 | GET | `/api/quest-centre/priority-window` | `get_priority_window` | `quest_centre.py` | `router` | sync |  |  |
| 190 | GET | `/api/quest-centre/quick-actions` | `get_quick_actions` | `quest_centre.py` | `router` | sync |  |  |
| 191 | GET | `/api/quest-centre/life-areas` | `get_quest_centre_life_areas` | `quest_centre.py` | `router` | sync |  |  |
| 192 | GET | `/api/quest-centre/calendar` | `get_quest_centre_calendar` | `quest_centre.py` | `router` | sync |  |  |
| 193 | GET | `/api/quest-centre/board` | `get_board` | `quest_centre.py` | `router` | sync |  |  |
| 194 | GET | `/api/quest-centre/gamification` | `get_gamification_profile` | `quest_centre.py` | `router` | sync |  |  |
| 195 | GET | `/api/habit-tracker/status-window` | `habit_tracker_status_window` | `habit_tracker.py` | `router` | sync |  |  |
| 196 | GET | `/api/habit-tracker/summary` | `habit_tracker_summary` | `habit_tracker.py` | `router` | sync |  |  |
| 197 | GET | `/api/fitness-hub/summary` | `get_fitness_hub_summary` | `fitness_hub.py` | `router` | sync |  |  |
| 198 | GET | `/api/ai/health` | `ai_health` | `ai.py` | `router` | sync |  |  |
| 199 | GET | `/api/ai/budget` | `ai_budget` | `ai.py` | `router` | sync |  |  |
| 200 | GET | `/api/ai/models` | `ai_models` | `ai.py` | `router` | sync |  |  |
| 201 | GET | `/api/ai/providers` | `list_providers` | `ai.py` | `router` | sync |  |  |
| 202 | POST | `/api/ai/providers` | `create_provider` | `ai.py` | `router` | sync | 201 |  |
| 203 | PUT | `/api/ai/providers/{provider_id}` | `update_provider` | `ai.py` | `router` | sync |  |  |
| 204 | DELETE | `/api/ai/providers/{provider_id}` | `delete_provider` | `ai.py` | `router` | sync |  |  |
| 205 | POST | `/api/ai/providers/{provider_id}/test` | `test_provider` | `ai.py` | `router` | sync |  |  |
| 206 | POST | `/api/ai/providers/{provider_id}/refresh-models` | `refresh_provider_models` | `ai.py` | `router` | sync |  |  |
| 207 | POST | `/api/ai/providers/{provider_id}/default` | `set_default_provider` | `ai.py` | `router` | sync |  |  |
| 208 | POST | `/api/ai/complete` | `ai_complete` | `ai.py` | `router` | sync |  | `CompleteResponse` |
| 209 | POST | `/api/ai/quiz` | `ai_quiz` | `ai.py` | `router` | sync |  |  |
| 210 | POST | `/api/ai/flashcards` | `ai_flashcards` | `ai.py` | `router` | sync |  |  |
| 211 | POST | `/api/ai/study-plan` | `ai_study_plan` | `ai.py` | `router` | sync |  |  |
| 212 | POST | `/api/ai/syllabus` | `ai_syllabus` | `ai.py` | `router` | sync |  |  |
| 213 | POST | `/api/ai/insights` | `ai_insights` | `ai.py` | `router` | sync |  |  |
| 214 | POST | `/api/ai/chat` | `ai_chat` | `ai.py` | `router` | sync |  | `ChatResponse` |
| 215 | POST | `/api/ai/grade-answer` | `ai_grade_answer` | `ai.py` | `router` | sync |  |  |
| 216 | GET | `/api/grades` | `list_grades` | `grades.py` | `router` | sync |  | `List[GradeResponse]` |
| 217 | GET | `/api/grades/courses/{course_id}` | `list_course_grades` | `grades.py` | `router` | sync |  | `List[GradeResponse]` |
| 218 | POST | `/api/grades` | `create_grade` | `grades.py` | `router` | sync |  | `GradeResponse` |
| 219 | PUT | `/api/grades/{grade_id}` | `update_grade` | `grades.py` | `router` | sync |  | `GradeResponse` |
| 220 | DELETE | `/api/grades/{grade_id}` | `delete_grade` | `grades.py` | `router` | sync |  |  |
| 221 | GET | `/api/grades/courses/{course_id}/weights` | `list_course_weights` | `grades.py` | `router` | sync |  | `List[CourseWeightResponse]` |
| 222 | POST | `/api/grades/weights` | `create_weight` | `grades.py` | `router` | sync |  | `CourseWeightResponse` |
| 223 | PUT | `/api/grades/weights/{weight_id}` | `update_weight` | `grades.py` | `router` | sync |  | `CourseWeightResponse` |
| 224 | DELETE | `/api/grades/weights/{weight_id}` | `delete_weight` | `grades.py` | `router` | sync |  |  |
| 225 | POST | `/api/grades/calculate` | `calculate_course` | `grades.py` | `router` | sync |  | `GradeCalculateResponse` |
| 226 | GET | `/api/grades/gpa` | `cumulative_gpa` | `grades.py` | `router` | sync |  | `GPAResponse` |
| 227 | POST | `/api/grades/needed-on-final` | `needed_on_final` | `grades.py` | `router` | sync |  | `NeededOnFinalResponse` |
| 228 | GET | `/api/flashcard-decks/due` | `list_due_cards` | `flashcards.py` | `router` | sync |  |  |
| 229 | GET | `/api/flashcard-decks/due-counts` | `due_counts` | `flashcards.py` | `router` | sync |  |  |
| 230 | GET | `/api/flashcard-decks` | `list_decks` | `flashcards.py` | `router` | sync |  | `List[FlashcardDeckSummary]` |
| 231 | GET | `/api/flashcard-decks/{deck_id}` | `get_deck` | `flashcards.py` | `router` | sync |  | `FlashcardDeckResponse` |
| 232 | POST | `/api/flashcard-decks` | `create_deck` | `flashcards.py` | `router` | sync |  | `FlashcardDeckResponse` |
| 233 | PUT | `/api/flashcard-decks/{deck_id}` | `update_deck` | `flashcards.py` | `router` | sync |  | `FlashcardDeckResponse` |
| 234 | DELETE | `/api/flashcard-decks/{deck_id}` | `delete_deck` | `flashcards.py` | `router` | sync |  |  |
| 235 | GET | `/api/flashcard-decks/{deck_id}/cards` | `list_cards` | `flashcards.py` | `router` | sync |  | `List[FlashcardResponse]` |
| 236 | POST | `/api/flashcard-decks/{deck_id}/cards` | `create_card` | `flashcards.py` | `router` | sync |  | `FlashcardResponse` |
| 237 | PUT | `/api/flashcard-decks/{deck_id}/cards/{card_id}` | `update_card` | `flashcards.py` | `router` | sync |  | `FlashcardResponse` |
| 238 | DELETE | `/api/flashcard-decks/{deck_id}/cards/{card_id}` | `delete_card` | `flashcards.py` | `router` | sync |  |  |
| 239 | POST | `/api/flashcard-decks/{deck_id}/cards/{card_id}/review` | `review_card` | `flashcards.py` | `router` | sync |  |  |
| 240 | GET | `/api/study-plans` | `list_study_plans` | `study_plans.py` | `router` | sync |  | `List[StudyPlanResponse]` |
| 241 | GET | `/api/study-plans/{plan_id}` | `get_study_plan` | `study_plans.py` | `router` | sync |  | `StudyPlanResponse` |
| 242 | POST | `/api/study-plans` | `create_study_plan` | `study_plans.py` | `router` | sync |  | `StudyPlanResponse` |
| 243 | DELETE | `/api/study-plans/{plan_id}` | `delete_study_plan` | `study_plans.py` | `router` | sync |  |  |
| 244 | GET | `/api/analytics/summary` | `summary` | `analytics.py` | `router` | sync |  |  |
| 245 | GET | `/api/analytics/weekly-focus` | `weekly_focus` | `analytics.py` | `router` | sync |  |  |
| 246 | GET | `/api/analytics/heatmap` | `heatmap` | `analytics.py` | `router` | sync |  |  |
| 247 | POST | `/api/auth/signup` | `signup` | `auth.py` | `router` | sync | expr | `dict` |
| 248 | POST | `/api/auth/login` | `login` | `auth.py` | `router` | async |  | `dict` |
| 249 | GET | `/api/auth/me` | `me` | `auth.py` | `router` | sync |  | `dict` |
| 250 | POST | `/api/auth/logout` | `logout` | `auth.py` | `router` | sync |  | `dict` |
| 251 | PUT | `/api/auth/enrollment` | `update_enrollment` | `auth.py` | `router` | sync |  | `dict` |
| 252 | GET | `/api/auth/google` | `google_connect` | `auth_google.py` | `router` | sync |  |  |
| 253 | GET | `/api/auth/google/callback` | `google_callback` | `auth_google.py` | `router` | sync |  |  |
| 254 | GET | `/api/auth/google/status` | `google_status` | `auth_google.py` | `router` | sync |  |  |
| 255 | POST | `/api/auth/google/disconnect` | `google_disconnect` | `auth_google.py` | `router` | sync |  |  |
| 256 | GET | `/api/classroom/courses` | `classroom_courses` | `classroom.py` | `router` | sync |  |  |
| 257 | GET | `/api/classroom/assignments` | `classroom_assignments` | `classroom.py` | `router` | sync |  |  |
| 258 | GET | `/api/gmail/unread` | `gmail_unread` | `gmail.py` | `router` | sync |  |  |
| 259 | GET | `/api/gmail/messages` | `gmail_messages` | `gmail.py` | `router` | sync |  |  |
| 260 | GET | `/api/calendar/events` | `calendar_events` | `calendar.py` | `router` | sync |  |  |
| 261 | POST | `/api/uploads` | `upload` | `uploads.py` | `router` | sync | 201 |  |
| 262 | GET | `/api/uploads` | `list_uploads` | `uploads.py` | `router` | sync |  |  |
| 263 | DELETE | `/api/uploads/{name}` | `delete_upload` | `uploads.py` | `router` | sync |  |  |
| 264 | GET | `/api/curriculum/institutions` | `list_institutions` | `curriculum.py` | `router` | sync |  | `List[InstitutionResponse]` |
| 265 | GET | `/api/curriculum/institutions/{institution_id}` | `get_institution` | `curriculum.py` | `router` | sync |  | `InstitutionResponse` |
| 266 | GET | `/api/curriculum/institutions/{institution_id}/programs` | `list_institution_programs` | `curriculum.py` | `router` | sync |  | `List[ProgramResponse]` |
| 267 | GET | `/api/curriculum/programs/{program_id}` | `get_program` | `curriculum.py` | `router` | sync |  | `ProgramResponse` |
| 268 | GET | `/api/curriculum/programs/{program_id}/subjects` | `list_program_subjects` | `curriculum.py` | `router` | sync |  | `List[SubjectResponse]` |
| 269 | GET | `/api/curriculum/subjects/{subject_id}` | `get_subject` | `curriculum.py` | `router` | sync |  | `SubjectResponse` |
| 270 | GET | `/api/curriculum/subjects/{subject_id}/units` | `list_subject_units` | `curriculum.py` | `router` | sync |  | `List[CurriculumResponse]` |
| 271 | GET | `/api/curriculum/units/{unit_id}` | `get_unit` | `curriculum.py` | `router` | sync |  | `CurriculumResponse` |
| 272 | GET | `/api/curriculum/institutions/admin/all` | `list_all_institutions_admin` | `curriculum.py` | `router` | sync |  | `List[InstitutionResponse]` |
| 273 | POST | `/api/curriculum/institutions` | `create_institution` | `curriculum.py` | `router` | sync |  | `InstitutionResponse` |
| 274 | PATCH | `/api/curriculum/institutions/{institution_id}/status` | `toggle_institution_status` | `curriculum.py` | `router` | sync |  |  |
| 275 | POST | `/api/curriculum/institutions/{institution_id}/programs` | `create_institution_program` | `curriculum.py` | `router` | sync |  | `ProgramResponse` |
| 276 | POST | `/api/curriculum/programs/{program_id}/subjects` | `create_program_subject` | `curriculum.py` | `router` | sync |  | `SubjectResponse` |
| 277 | POST | `/api/curriculum/subjects/{subject_id}/units` | `create_subject_unit` | `curriculum.py` | `router` | sync |  | `CurriculumResponse` |
| 278 | GET | `/api/curriculum/units/{unit_id}/materials` | `list_unit_materials` | `materials.py` | `router` | sync |  | `dict` |
| 279 | GET | `/api/materials/{material_id}` | `get_material` | `materials.py` | `router` | sync |  | `MaterialResponse` |
| 280 | GET | `/api/materials/{material_id}/download` | `download_material` | `materials.py` | `router` | sync |  |  |
| 281 | POST | `/api/curriculum/units/{unit_id}/materials` | `upload_material` | `materials.py` | `router` | sync |  | `MaterialResponse` |
| 282 | POST | `/api/summaries` | `create_summary` | `summaries.py` | `router` | sync |  |  |
| 283 | GET | `/api/summaries` | `get_summaries` | `summaries.py` | `router` | sync |  | `list[SummaryListItem]` |
| 284 | DELETE | `/api/summaries/{summary_id}` | `remove_summary` | `summaries.py` | `router` | sync |  |  |
| 285 | POST | `/api/quizzes` | `create_quiz` | `quizzes.py` | `router` | sync |  |  |
| 286 | POST | `/api/quizzes/{quiz_id}/attempt` | `attempt_quiz` | `quizzes.py` | `router` | sync |  | `QuizAttemptResult` |
| 287 | GET | `/api/quizzes/history` | `quiz_history` | `quizzes.py` | `router` | sync |  | `list[HistoryItem]` |
| 288 | GET | `/api/quizzes/analytics` | `quiz_analytics` | `quizzes.py` | `router` | sync |  |  |
| 289 | POST | `/api/quizzes/history` | `create_quiz_history` | `quizzes.py` | `router` | sync |  | `HistoryItem \| None` |
| 290 | POST | `/api/mood` | `create_mood` | `mood.py` | `router` | sync |  | `MoodResponse` |
| 291 | GET | `/api/mood` | `list_moods` | `mood.py` | `router` | sync |  | `list[MoodResponse]` |
| 292 | DELETE | `/api/mood/{mood_id}` | `delete_mood` | `mood.py` | `router` | sync |  |  |
| 293 | GET | `/api/mood/session-params` | `get_session_params` | `mood.py` | `router` | sync |  | `SessionParams` |
| 294 | GET | `/api/mood/analytics` | `get_analytics` | `mood.py` | `router` | sync |  | `MoodAnalytics` |
| 295 | GET | `/api/mood/weekly` | `get_weekly` | `mood.py` | `router` | sync |  | `MoodWeekly` |
| 296 | GET | `/api/mood/insights` | `get_insights` | `mood.py` | `router` | sync |  | `list[MoodInsight]` |
| 297 | POST | `/api/sleep` | `create_sleep` | `sleep.py` | `router` | sync |  | `SleepResponse` |
| 298 | GET | `/api/sleep` | `list_sleep` | `sleep.py` | `router` | sync |  | `list[SleepResponse]` |
| 299 | PUT | `/api/sleep/{sleep_id}` | `update_sleep` | `sleep.py` | `router` | sync |  | `SleepResponse` |
| 300 | DELETE | `/api/sleep/{sleep_id}` | `delete_sleep` | `sleep.py` | `router` | sync |  |  |
| 301 | GET | `/api/sleep/analytics` | `get_analytics` | `sleep.py` | `router` | sync |  | `SleepAnalytics` |
| 302 | GET | `/api/sleep/recommendations` | `get_recommendations` | `sleep.py` | `router` | sync |  | `SleepRecommendation` |
| 303 | GET | `/api/sleep/summary` | `get_summary` | `sleep.py` | `router` | sync |  | `SleepSummary` |
| 304 | GET | `/api/books` | `list_books` | `books.py` | `router` | sync |  | `dict` |
| 305 | POST | `/api/books` | `create_book` | `books.py` | `router` | sync | 201 | `BookResponse` |
| 306 | PUT | `/api/books/{book_id}` | `update_book` | `books.py` | `router` | sync |  | `BookResponse` |
| 307 | DELETE | `/api/books/{book_id}` | `delete_book` | `books.py` | `router` | sync |  |  |
| 308 | POST | `/api/books/upload` | `upload_book_file` | `books.py` | `router` | sync | 201 |  |
| 309 | GET | `/api/books/insights` | `book_insights` | `books.py` | `router` | sync |  | `BookInsights` |
| 310 | GET | `/api/braindumps/` | `get_braindump` | `braindumps.py` | `router` | sync |  | `dict` |
| 311 | PUT | `/api/braindumps/` | `upsert_braindump` | `braindumps.py` | `router` | sync |  | `BrainDumpResponse` |
| 312 | GET | `/api/dailyschedule` | `list_schedule` | `daily_schedule.py` | `router` | sync |  | `list[DailyScheduleItemResponse]` |
| 313 | POST | `/api/dailyschedule` | `create_schedule` | `daily_schedule.py` | `router` | sync | expr | `DailyScheduleItemResponse` |
| 314 | PUT | `/api/dailyschedule/{item_id}` | `update_schedule` | `daily_schedule.py` | `router` | sync |  | `DailyScheduleItemResponse` |
| 315 | DELETE | `/api/dailyschedule/{item_id}` | `delete_schedule` | `daily_schedule.py` | `router` | sync |  | `dict` |
| 316 | POST | `/api/dailyschedule/{item_id}/toggle` | `toggle_schedule` | `daily_schedule.py` | `router` | sync |  | `DailyScheduleItemResponse` |
| 317 | GET | `/api/dailyschedule/stats` | `schedule_stats` | `daily_schedule.py` | `router` | sync |  | `DailyScheduleStats` |
| 318 | GET | `/api/notifications` | `list_notifications` | `notifications.py` | `router` | sync |  | `List[NotificationResponse]` |
| 319 | GET | `/api/notifications/unread-count` | `unread_count` | `notifications.py` | `router` | sync |  | `NotificationUnreadCount` |
| 320 | POST | `/api/notifications/{notification_id}/read` | `mark_read` | `notifications.py` | `router` | sync |  | `NotificationResponse` |
| 321 | POST | `/api/notifications/mark-all-read` | `mark_all_read` | `notifications.py` | `router` | sync |  |  |
| 322 | DELETE | `/api/notifications/{notification_id}` | `delete_notification` | `notifications.py` | `router` | sync |  |  |
| 323 | DELETE | `/api/notifications` | `clear_all_notifications` | `notifications.py` | `router` | sync |  |  |
| 324 | GET | `/api/enrollment/summary` | `summary` | `enrollment.py` | `router` | sync |  |  |
| 325 | POST | `/api/kb/sources` | `create_source` | `kb_sources.py` | `router` | sync | 201 | `KbSourceResponse` |
| 326 | GET | `/api/kb/sources` | `list_sources` | `kb_sources.py` | `router` | sync |  | `dict` |
| 327 | GET | `/api/kb/sources/validate` | `validate_source_path` | `kb_sources.py` | `router` | sync |  | `dict` |
| 328 | GET | `/api/kb/sources/{source_id}` | `get_source` | `kb_sources.py` | `router` | sync |  | `KbSourceResponse` |
| 329 | PUT | `/api/kb/sources/{source_id}` | `update_source` | `kb_sources.py` | `router` | sync |  | `KbSourceResponse` |
| 330 | DELETE | `/api/kb/sources/{source_id}` | `delete_source` | `kb_sources.py` | `router` | sync |  |  |
| 331 | POST | `/api/kb/sources/{source_id}/scan` | `scan_source` | `kb_sources.py` | `router` | sync |  | `KbScanResult` |
| 332 | POST | `/api/kb/sources/{source_id}/sync` | `sync_source` | `kb_sources.py` | `router` | sync |  | `dict` |
| 333 | GET | `/api/kb/sources/{source_id}/sync-status` | `sync_status` | `kb_sources.py` | `router` | sync |  | `dict` |
| 334 | GET | `/api/kb/documents` | `list_documents` | `kb_documents.py` | `router` | sync |  | `KbDocumentListResponse` |
| 335 | GET | `/api/kb/documents/{document_id}` | `get_document` | `kb_documents.py` | `router` | sync |  | `KbDocumentResponse` |
| 336 | DELETE | `/api/kb/documents/{document_id}` | `delete_document` | `kb_documents.py` | `router` | sync |  |  |
| 337 | POST | `/api/kb/documents/upload` | `upload_document` | `kb_documents.py` | `router` | sync | 201 | `KbUploadResult` |
| 338 | GET | `/api/kb/documents/{document_id}/chunks` | `list_chunks` | `kb_documents.py` | `router` | sync |  | `list[KbChunkResponse]` |
| 339 | POST | `/api/kb/documents/{document_id}/reindex` | `reindex_document` | `kb_documents.py` | `router` | sync |  | `KbJobResponse` |
| 340 | POST | `/api/kb/documents/{document_id}/file` | `file_braindump_draft` | `kb_documents.py` | `router` | sync |  | `KbDocumentResponse` |
| 341 | GET | `/api/kb/documents/{document_id}/versions` | `list_versions` | `kb_documents.py` | `router` | sync |  | `list[KbVersionResponse]` |
| 342 | GET | `/api/kb/documents/{document_id}/diff` | `diff_versions` | `kb_documents.py` | `router` | sync |  | `KbDiffResponse` |
| 343 | POST | `/api/kb/documents/{document_id}/restore` | `restore_version` | `kb_documents.py` | `router` | sync |  | `KbRestoreResponse` |
| 344 | POST | `/api/kb/papers/import` | `import_paper` | `kb_papers.py` | `router` | sync | 201 | `KbPaperImportResult` |
| 345 | GET | `/api/kb/jobs` | `list_jobs` | `kb_jobs.py` | `router` | sync |  | `dict` |
| 346 | GET | `/api/kb/jobs/{job_id}` | `get_job` | `kb_jobs.py` | `router` | sync |  | `KbJobResponse` |
| 347 | GET | `/api/kb/stats` | `kb_stats` | `kb_stats.py` | `router` | sync |  | `KbStatsResponse` |
| 348 | GET | `/api/kb/documents/{document_id}/metadata-proposal` | `get_metadata_proposal` | `kb_metadata.py` | `router` | sync |  | `KbMetadataProposal` |
| 349 | PUT | `/api/kb/documents/{document_id}/metadata` | `update_metadata` | `kb_metadata.py` | `router` | sync |  | `dict` |
| 350 | GET | `/api/kb/documents/{document_id}/tags` | `get_document_tags` | `kb_tags.py` | `router` | sync |  | `KbDocumentTagsResponse` |
| 351 | POST | `/api/kb/documents/{document_id}/tags/propose` | `propose_document_tags` | `kb_tags.py` | `router` | sync |  | `KbDocumentTagsResponse` |
| 352 | POST | `/api/kb/documents/{document_id}/tags` | `apply_document_tags` | `kb_tags.py` | `router` | sync |  | `KbDocumentTagsResponse` |
| 353 | POST | `/api/kb/documents/{document_id}/tags/create` | `create_document_tag_endpoint` | `kb_tags.py` | `router` | sync |  | `KbDocumentTagsResponse` |
| 354 | DELETE | `/api/kb/documents/{document_id}/tags/{tag_id}` | `reject_document_tag` | `kb_tags.py` | `router` | sync |  |  |
| 355 | GET | `/api/kb/concepts` | `list_concepts` | `kb_concepts.py` | `router` | sync |  | `dict` |
| 356 | GET | `/api/kb/graph` | `get_graph` | `kb_graph.py` | `router` | sync |  | `KbGraphResponse` |
| 357 | GET | `/api/kb/documents/{document_id}/neighbors` | `get_neighbors` | `kb_graph.py` | `router` | sync |  |  |
| 358 | GET | `/api/kb/documents/{document_id}/related` | `get_related` | `kb_related.py` | `router` | sync |  | `KbRelatedResponse` |
| 359 | GET | `/api/kb/duplicates` | `get_duplicates` | `kb_duplicates.py` | `router` | sync |  | `ScanResult` |
| 360 | POST | `/api/kb/duplicates/scan` | `post_scan` | `kb_duplicates.py` | `router` | sync |  | `ScanResult` |
| 361 | POST | `/api/kb/duplicates/merge` | `post_merge` | `kb_duplicates.py` | `router` | sync |  |  |
| 362 | POST | `/api/kb/duplicates/{document_id}/archive` | `post_archive` | `kb_duplicates.py` | `router` | sync |  |  |
| 363 | POST | `/api/kb/admin/reindex` | `admin_reindex` | `kb_reindex.py` | `router` | sync |  | `KbJobResponse` |
| 364 | POST | `/api/kb/admin/backfill` | `admin_backfill` | `kb_reindex.py` | `router` | sync |  | `KbJobResponse` |
| 365 | POST | `/api/kb/search` | `search` | `kb_search.py` | `router` | sync |  | `KbSearchResponse` |
| 366 | GET | `/api/kb/search` | `search_get` | `kb_search.py` | `router` | sync |  | `KbSearchResponse` |
| 367 | POST | `/api/kb/search/feedback` | `search_feedback` | `kb_search.py` | `router` | sync |  | `dict` |
| 368 | GET | `/api/kb/search/events` | `search_events` | `kb_search.py` | `router` | sync |  | `dict` |
| 369 | DELETE | `/api/kb/search/events` | `purge_search_events` | `kb_search.py` | `router` | sync |  | `dict` |
| 370 | GET | `/api/kb/integrity` | `kb_integrity` | `kb_health.py` | `router` | sync |  | `dict` |
| 371 | POST | `/api/kb/integrity/repair` | `kb_integrity_repair` | `kb_health.py` | `router` | sync |  | `dict` |
| 372 | GET | `/api/kb/health` | `kb_health` | `kb_health.py` | `router` | sync |  | `dict` |
| 373 | GET | `/api/kb/gaps` | `kb_gaps` | `kb_health.py` | `router` | sync |  | `dict` |
| 374 | GET | `/api/kb/embedding-spaces` | `list_spaces` | `kb_embedding_spaces.py` | `router` | sync |  | `dict` |
| 375 | GET | `/api/kb/embedding-spaces/{space_id}` | `get_space` | `kb_embedding_spaces.py` | `router` | sync |  | `dict` |
| 376 | POST | `/api/kb/embedding-spaces/migrate` | `start_migration` | `kb_embedding_spaces.py` | `router` | sync | 202 | `dict` |
| 377 | POST | `/api/kb/embedding-spaces/{space_id}/resume` | `resume_migration` | `kb_embedding_spaces.py` | `router` | sync | 202 | `dict` |
| 378 | POST | `/api/kb/embedding-spaces/{space_id}/cancel` | `cancel_migration` | `kb_embedding_spaces.py` | `router` | sync |  | `dict` |
| 379 | POST | `/api/kb/embedding-spaces/{space_id}/validate` | `validate_space` | `kb_embedding_spaces.py` | `router` | sync |  | `dict` |
| 380 | POST | `/api/kb/embedding-spaces/{space_id}/activate` | `activate_space` | `kb_embedding_spaces.py` | `router` | sync |  | `dict` |
| 381 | POST | `/api/kb/embedding-spaces/rollback` | `rollback_space` | `kb_embedding_spaces.py` | `router` | sync |  | `dict` |
| 382 | POST | `/api/kb/embedding-spaces/{space_id}/purge` | `purge_space` | `kb_embedding_spaces.py` | `router` | sync |  | `dict` |
| 383 | POST | `/api/search` | `global_search` | `search.py` | `router` | sync |  | `dict` |
| 384 | GET | `/api/kb/documents/{document_id}/summary` | `get_document_summary` | `kb_content.py` | `router` | sync |  |  |
| 385 | POST | `/api/kb/documents/{document_id}/summary` | `regenerate_document_summary` | `kb_content.py` | `router` | sync |  |  |
| 386 | POST | `/api/kb/explain` | `post_explain` | `kb_content.py` | `router` | sync |  |  |
| 387 | POST | `/api/kb/quizzes` | `create_note_quiz` | `kb_content.py` | `router` | sync |  |  |
| 388 | GET | `/api/kb/quizzes/{quiz_id}/document` | `quiz_source_document` | `kb_content.py` | `router` | sync |  | `KbDocumentResponse \| None` |
| 389 | POST | `/api/kb/documents/{document_id}/flashcards` | `generate_flashcards` | `kb_content.py` | `router` | sync |  |  |
| 390 | GET | `/api/kb/flashcards/candidates` | `list_flashcard_candidates` | `kb_content.py` | `router` | sync |  |  |
| 391 | POST | `/api/kb/flashcards/review` | `review_flashcards` | `kb_content.py` | `router` | sync |  |  |
| 392 | POST | `/api/kb/documents/{document_id}/split` | `split_braindump_document` | `kb_content.py` | `router` | sync |  |  |
| 393 | GET | `/api/kb/daily-notes` | `daily_notes` | `kb_daily_notes.py` | `router` | sync |  |  |
| 394 | GET | `/api/kb/daily-notes/today` | `daily_notes_today` | `kb_daily_notes.py` | `router` | sync |  |  |
| 395 | POST | `/api/kb/daily-notes/complete-task` | `complete_task_in_daily_note` | `kb_daily_notes.py` | `router` | sync |  |  |
| 396 | GET | `/api/kb/citations` | `citations` | `kb_citations.py` | `router` | sync |  |  |
| 397 | GET | `/api/kb/documents/{document_id}/citations` | `document_citations` | `kb_citations.py` | `router` | sync |  |  |
| 398 | GET | `/api/kb/citations/export` | `export_citations` | `kb_citations.py` | `router` | sync |  |  |
| 399 | POST | `/api/kb/edges` | `create_edge` | `kb_edges.py` | `router` | sync |  |  |
| 400 | DELETE | `/api/kb/edges/{edge_id}` | `delete_edge` | `kb_edges.py` | `router` | sync |  |  |
| 401 | GET | `/api/kb/documents/{document_id}/links` | `document_links` | `kb_edges.py` | `router` | sync |  |  |
| 402 | GET | `/api/kb/documents/{document_id}/backlinks` | `document_backlinks` | `kb_edges.py` | `router` | sync |  |  |
| 403 | GET | `/api/kb/documents/{document_id}/mindmap` | `document_mindmap` | `kb_mindmap.py` | `router` | sync |  |  |
| 404 | GET | `/api/kb/documents/{document_id}/quality` | `document_quality` | `kb_quality.py` | `router` | sync |  |  |
| 405 | GET | `/api/kb/quality` | `quality_list` | `kb_quality.py` | `router` | sync |  |  |
| 406 | POST | `/api/kb/documents/{document_id}/quality/suggestions` | `quality_suggestions_generate` | `kb_quality.py` | `router` | sync |  |  |
| 407 | POST | `/api/kb/quality/suggestions/{suggestion_id}/dismiss` | `quality_suggestion_dismiss` | `kb_quality.py` | `router` | sync |  |  |
| 408 | POST | `/api/subjects/import` | `import_syllabus` | `kb_subjects.py` | `router` | sync |  |  |
| 409 | POST | `/api/subjects/import-file` | `import_syllabus_file` | `kb_subjects.py` | `router` | async |  |  |
| 410 | GET | `/api/subjects/proposals` | `list_proposals` | `kb_subjects.py` | `router` | sync |  |  |
| 411 | GET | `/api/subjects` | `list_subjects` | `kb_subjects.py` | `router` | sync |  |  |
| 412 | GET | `/api/subjects/{profile_id}` | `get_profile` | `kb_subjects.py` | `router` | sync |  |  |
| 413 | POST | `/api/subjects/{profile_id}/confirm` | `confirm_proposal` | `kb_subjects.py` | `router` | sync |  |  |
| 414 | POST | `/api/subjects/{profile_id}/reject` | `reject_proposal` | `kb_subjects.py` | `router` | sync |  |  |
| 415 | POST | `/api/subjects/{profile_id}/topics/generate` | `generate_topics` | `kb_subjects.py` | `router` | sync |  |  |
| 416 | GET | `/api/subjects/{profile_id}/topics` | `list_topics` | `kb_subjects.py` | `router` | sync |  |  |
| 417 | POST | `/api/subjects/{profile_id}/topics/{topic_id}/confirm` | `confirm_topic` | `kb_subjects.py` | `router` | sync |  |  |
| 418 | POST | `/api/subjects/{profile_id}/topics/{topic_id}/reject` | `reject_topic` | `kb_subjects.py` | `router` | sync |  |  |
| 419 | POST | `/api/subjects/{profile_id}/topics/{topic_id}/merge` | `merge_topic` | `kb_subjects.py` | `router` | sync |  |  |
| 420 | GET | `/api/subjects/{profile_id}/match-units` | `match_units` | `kb_subjects.py` | `router` | sync |  |  |
| 421 | POST | `/api/subjects/{profile_id}/match-units/confirm` | `confirm_unit_match` | `kb_subjects.py` | `router` | sync |  |  |
| 422 | GET | `/api/subjects/{profile_id}/dependencies` | `get_dependencies` | `kb_subjects.py` | `router` | sync |  |  |
| 423 | POST | `/api/subjects/{profile_id}/dependencies/generate` | `seed_dependencies` | `kb_subjects.py` | `router` | sync |  |  |
| 424 | POST | `/api/subjects/{profile_id}/dependencies` | `add_dependency` | `kb_subjects.py` | `router` | sync |  |  |
| 425 | DELETE | `/api/subjects/dependencies/{dep_id}` | `delete_dependency` | `kb_subjects.py` | `router` | sync |  |  |
| 426 | POST | `/api/subjects/{profile_id}/roadmap/generate` | `generate_roadmap` | `kb_subjects.py` | `router` | sync |  |  |
| 427 | GET | `/api/subjects/{profile_id}/roadmap` | `get_roadmap` | `kb_subjects.py` | `router` | sync |  |  |
| 428 | PATCH | `/api/subjects/topics/{topic_id}` | `patch_topic` | `kb_subjects.py` | `router` | sync |  |  |
| 429 | POST | `/api/subjects/topics/{topic_id}/recompute` | `recompute_topic` | `kb_subjects.py` | `router` | sync |  |  |
| 430 | GET | `/api/subjects/{profile_id}/time-budget` | `time_budget` | `kb_subjects.py` | `router` | sync |  |  |
| 431 | PUT | `/api/subjects/me/pacing` | `set_pacing` | `kb_subjects.py` | `router` | sync |  |  |
| 432 | GET | `/api/subjects/topics/{topic_id}/outcomes` | `get_outcomes` | `kb_subjects.py` | `router` | sync |  |  |
| 433 | POST | `/api/subjects/topics/{topic_id}/outcomes` | `add_outcome` | `kb_subjects.py` | `router` | sync |  |  |
| 434 | POST | `/api/subjects/topics/{topic_id}/outcomes/expand` | `expand_outcomes` | `kb_subjects.py` | `router` | sync |  |  |
| 435 | POST | `/api/subjects/topics/{topic_id}/outcomes/{index}/complete` | `complete_outcome` | `kb_subjects.py` | `router` | sync |  |  |
| 436 | POST | `/api/subjects-ai/{profile_id}/study-plan` | `generate_study_plan` | `kb_study.py` | `router` | sync |  |  |
| 437 | GET | `/api/subjects-ai/{profile_id}/study-plan` | `get_study_plan` | `kb_study.py` | `router` | sync |  |  |
| 438 | POST | `/api/topics/{topic_id}/review` | `review_topic` | `kb_study.py` | `router` | sync |  |  |
| 439 | GET | `/api/reviews/due` | `get_due_reviews` | `kb_study.py` | `router` | sync |  |  |
| 440 | POST | `/api/reviews/materialize` | `materialize_reviews` | `kb_study.py` | `router` | sync |  |  |
| 441 | POST | `/api/subjects-ai/{profile_id}/exam-prep` | `generate_exam_prep` | `kb_study.py` | `router` | sync |  |  |
| 442 | GET | `/api/subjects-ai/{profile_id}/exam-prep` | `get_exam_prep` | `kb_study.py` | `router` | sync |  |  |
| 443 | GET | `/api/subjects-ai/{profile_id}/progress` | `subject_progress` | `kb_study.py` | `router` | sync |  |  |
| 444 | GET | `/api/subjects-ai/weak-topics` | `weak_topics` | `kb_study.py` | `router` | sync |  |  |
| 445 | GET | `/api/subjects-ai/next-action` | `next_action` | `kb_study.py` | `router` | sync |  |  |
| 446 | POST | `/api/subjects-ai/{profile_id}/roadmap/adapt` | `adapt_roadmap` | `kb_study.py` | `router` | sync |  |  |
| 447 | POST | `/api/sessions/start` | `start_session` | `kb_study.py` | `router` | sync |  |  |
| 448 | POST | `/api/sessions/{session_id}/complete` | `complete_session` | `kb_study.py` | `router` | sync |  |  |
| 449 | POST | `/api/sessions/{session_id}/pomodoro` | `session_pomodoro` | `kb_study.py` | `router` | sync |  |  |
| 450 | GET | `/api/sessions/suggested` | `suggested_sessions` | `kb_study.py` | `router` | sync |  |  |
| 451 | GET | `/api/subjects/{subject_id}/labs` | `list_labs` | `kb_labs.py` | `router` | sync |  |  |
| 452 | GET | `/api/labs` | `list_all_labs` | `kb_labs.py` | `router` | sync |  |  |
| 453 | POST | `/api/subjects/{subject_id}/labs` | `create_lab` | `kb_labs.py` | `router` | sync | 201 |  |
| 454 | PUT | `/api/labs/{lab_id}` | `update_lab` | `kb_labs.py` | `router` | sync |  |  |
| 455 | POST | `/api/labs/{lab_id}/complete` | `complete_lab` | `kb_labs.py` | `router` | sync |  |  |
| 456 | DELETE | `/api/labs/{lab_id}` | `delete_lab` | `kb_labs.py` | `router` | sync |  |  |
| 457 | GET | `/api/labs/{lab_id}/prep` | `lab_prep` | `kb_labs.py` | `router` | sync |  |  |
| 458 | POST | `/api/attendance` | `mark_attendance` | `kb_attendance.py` | `router` | sync |  |  |
| 459 | GET | `/api/subjects/{subject_id}/attendance` | `attendance_history` | `kb_attendance.py` | `router` | sync |  |  |
| 460 | GET | `/api/attendance/analytics` | `attendance_analytics` | `kb_attendance.py` | `router` | sync |  |  |
| 461 | POST | `/api/kb/tutor/chat` | `tutor_chat` | `kb_tutor.py` | `router` | sync |  |  |
| 462 | POST | `/api/kb/tutor/doubt` | `tutor_doubt` | `kb_tutor.py` | `router` | sync |  |  |
| 463 | GET | `/api/kb/tutor/sessions` | `tutor_sessions` | `kb_tutor.py` | `router` | sync |  |  |
| 464 | POST | `/api/kb/practice/generate` | `generate_questions` | `kb_practice.py` | `router` | sync |  |  |
| 465 | GET | `/api/kb/practice/questions` | `list_questions` | `kb_practice.py` | `router` | sync |  |  |
| 466 | POST | `/api/kb/practice/{question_id}/approve` | `approve_question` | `kb_practice.py` | `router` | sync |  |  |
| 467 | POST | `/api/kb/practice/{question_id}/reject` | `reject_question` | `kb_practice.py` | `router` | sync |  |  |
| 468 | POST | `/api/kb/practice/session` | `practice_session` | `kb_practice.py` | `router` | sync |  |  |
| 469 | POST | `/api/kb/practice/answer` | `practice_answer` | `kb_practice.py` | `router` | sync |  |  |
| 470 | POST | `/api/kb/practice/mistake-analysis` | `mistake_analysis` | `kb_practice.py` | `router` | sync |  |  |
| 471 | POST | `/api/kb/mocks/build` | `build_mock` | `kb_practice.py` | `router` | sync |  |  |
| 472 | GET | `/api/kb/mocks` | `list_mocks` | `kb_practice.py` | `router` | sync |  |  |
| 473 | POST | `/api/kb/mocks/{mock_id}/start` | `start_mock` | `kb_practice.py` | `router` | sync |  |  |
| 474 | POST | `/api/kb/mocks/attempts/{attempt_id}/submit` | `submit_mock` | `kb_practice.py` | `router` | sync |  |  |
| 475 | GET | `/api/kb/mocks/{mock_id}/attempts` | `mock_attempts` | `kb_practice.py` | `router` | sync |  |  |
| 476 | POST | `/api/kb/interview/start` | `interview_start` | `kb_practice.py` | `router` | sync |  |  |
| 477 | POST | `/api/kb/interview/{session_id}/answer` | `interview_answer` | `kb_practice.py` | `router` | sync |  |  |
| 478 | POST | `/api/kb/interview/{session_id}/finish` | `interview_finish` | `kb_practice.py` | `router` | sync |  |  |
| 479 | POST | `/api/kb/skills/map` | `map_subject_skills` | `kb_skills.py` | `router` | sync |  |  |
| 480 | GET | `/api/kb/skills` | `get_skills` | `kb_skills.py` | `router` | sync |  |  |
| 481 | GET | `/api/kb/skills/export` | `export_skills` | `kb_skills.py` | `router` | sync |  |  |
| 482 | GET | `/api/kb/automation/jobs` | `list_automation_jobs` | `kb_automation.py` | `router` | sync |  | `dict` |
| 483 | POST | `/api/kb/automation/run` | `run_automation` | `kb_automation.py` | `router` | sync |  | `dict` |
| 484 | GET | `/api/kb/categorize/queue` | `get_queue` | `kb_categorize.py` | `router` | sync |  |  |
| 485 | POST | `/api/kb/categorize/accept` | `accept` | `kb_categorize.py` | `router` | sync |  |  |
| 486 | POST | `/api/kb/categorize/reject` | `reject` | `kb_categorize.py` | `router` | sync |  |  |
| 487 | GET | `/api/kb/links/queue` | `get_queue` | `kb_links.py` | `router` | sync |  |  |
| 488 | POST | `/api/kb/links/auto` | `run_auto_link` | `kb_links.py` | `router` | sync |  |  |
| 489 | POST | `/api/kb/links/accept` | `accept` | `kb_links.py` | `router` | sync |  |  |
| 490 | POST | `/api/kb/links/reject` | `reject` | `kb_links.py` | `router` | sync |  |  |
| 491 | GET | `/api/users/me/preferences` | `get_my_preferences` | `kb_personal.py` | `router` | sync |  |  |
| 492 | PUT | `/api/users/me/preferences` | `update_my_preferences` | `kb_personal.py` | `router` | sync |  |  |
| 493 | POST | `/api/kb/preferences/nudge` | `nudge_preferences` | `kb_personal.py` | `router` | sync |  |  |
| 494 | GET | `/api/kb/gaps/concepts` | `get_concept_gaps` | `kb_personal.py` | `router` | sync |  |  |
| 495 | GET | `/api/kb/gaps/domains` | `get_gap_domains` | `kb_personal.py` | `router` | sync |  |  |
| 496 | GET | `/api/kb/gaps/goal` | `get_goal_gaps` | `kb_personal.py` | `router` | sync |  |  |
| 497 | GET | `/api/kb/gaps/goal/history` | `goal_gaps_history` | `kb_personal.py` | `router` | sync |  |  |
| 498 | POST | `/api/kb/gaps/goal/analyze` | `reanalyze_goal_gaps` | `kb_personal.py` | `router` | sync |  |  |
| 499 | POST | `/api/kb/gaps/note` | `create_gap_note` | `kb_personal.py` | `router` | sync |  |  |
| 500 | POST | `/api/kb/explain/personalized` | `explain_personalized` | `kb_personal.py` | `router` | sync |  |  |
| 501 | GET | `/api/kb/memory` | `get_memory` | `kb_personal.py` | `router` | sync |  |  |
| 502 | POST | `/api/kb/memory/bump` | `bump_memory` | `kb_personal.py` | `router` | sync |  |  |
| 503 | POST | `/api/kb/memory/decay` | `decay_memory` | `kb_personal.py` | `router` | sync |  |  |
| 504 | GET | `/api/kb/recommend/next` | `recommend_next` | `kb_personal.py` | `router` | sync |  |  |
| 505 | GET | `/api/kb/documents/{document_id}/connect-suggestions` | `connect_suggestions` | `kb_personal.py` | `router` | sync |  |  |
| 506 | POST | `/api/kb/documents/{document_id}/connect` | `confirm_connect` | `kb_personal.py` | `router` | sync |  |  |
| 507 | GET | `/api/kb/suggestions/missing-notes` | `list_missing_notes` | `kb_personal.py` | `router` | sync |  |  |
| 508 | POST | `/api/kb/suggestions/missing-notes` | `suggest_missing_notes` | `kb_personal.py` | `router` | sync |  |  |
| 509 | POST | `/api/kb/suggestions/{suggestion_id}/accept` | `accept_suggestion` | `kb_personal.py` | `router` | sync |  |  |
| 510 | POST | `/api/kb/suggestions/{suggestion_id}/dismiss` | `dismiss_suggestion` | `kb_personal.py` | `router` | sync |  |  |
| 511 | POST | `/api/kb/outdated/scan` | `scan_outdated` | `kb_personal.py` | `router` | sync |  |  |
| 512 | GET | `/api/kb/outdated/review` | `outdated_review` | `kb_personal.py` | `router` | sync |  |  |
| 513 | POST | `/api/kb/outdated/{note_id}/resolve` | `resolve_outdated` | `kb_personal.py` | `router` | sync |  |  |
| 514 | GET | `/api/kb/auto-subjects/preview` | `preview_subjects` | `kb_auto_subjects.py` | `router` | sync |  |  |
| 515 | POST | `/api/kb/auto-subjects/detect` | `detect_and_tag_subjects` | `kb_auto_subjects.py` | `router` | sync |  |  |
| 516 | GET | `/api/kb/books/overview` | `overview` | `kb_book_gaps.py` | `router` | sync |  |  |
| 517 | POST | `/api/kb/books/{book_id}/analyze` | `analyze` | `kb_book_gaps.py` | `router` | sync |  |  |
| 518 | GET | `/api/kb/books/{book_id}/topics` | `topics` | `kb_book_gaps.py` | `router` | sync |  |  |
| 519 | POST | `/api/kb/books/{book_id}/topics/{topic_id}/analyze` | `analyze_topic_deep` | `kb_book_gaps.py` | `router` | sync |  |  |
| 520 | POST | `/api/kb/books/{book_id}/topics/{topic_id}/add-to-brain` | `add_topic_to_brain` | `kb_book_gaps.py` | `router` | sync |  |  |
| 521 | GET | `/api/kb/books/{book_id}/dashboard` | `dashboard` | `kb_book_gaps.py` | `router` | sync |  |  |
| 522 | GET | `/api/kb/books/{book_id}/items` | `items` | `kb_book_gaps.py` | `router` | sync |  |  |
| 523 | GET | `/api/kb/books/{book_id}/queue` | `queue` | `kb_book_gaps.py` | `router` | sync |  |  |
| 524 | POST | `/api/kb/books/{book_id}/items/{item_id}/status` | `set_status` | `kb_book_gaps.py` | `router` | sync |  |  |
| 525 | POST | `/api/kb/agents/run` | `run_agents` | `kb_agents.py` | `router` | sync |  |  |
| 526 | GET | `/api/kb/agents/runs` | `list_runs` | `kb_agents.py` | `router` | sync |  |  |
| 527 | GET | `/api/kb/memory/timeline` | `memory_timeline` | `kb_memory.py` | `router` | sync |  |  |
| 528 | POST | `/api/kb/memory/consolidate` | `run_consolidation` | `kb_memory.py` | `router` | sync |  |  |
| 529 | GET | `/api/kb/context` | `get_context` | `kb_context.py` | `router` | sync |  |  |
| 530 | PUT | `/api/kb/context` | `put_context` | `kb_context.py` | `router` | sync |  |  |
| 531 | POST | `/api/kb/research/explain` | `research_explain` | `kb_research.py` | `router` | sync |  |  |
| 532 | GET | `/api/kb/research/related` | `research_related` | `kb_research.py` | `router` | sync |  |  |
| 533 | GET | `/api/kb/recommendations` | `list_recommendations` | `kb_recommendations.py` | `router` | sync |  |  |
| 534 | POST | `/api/kb/recommendations/{item_id}/feedback` | `recommendation_feedback` | `kb_recommendations.py` | `router` | sync |  |  |
| 535 | GET | `/api/kb/reflections` | `list_reflections` | `kb_reflections.py` | `router` | sync |  |  |
| 536 | POST | `/api/kb/reflections/generate` | `generate_reflection` | `kb_reflections.py` | `router` | sync |  |  |
| 537 | POST | `/api/kb/reflections` | `create_reflection` | `kb_reflections.py` | `router` | sync |  |  |
| 538 | POST | `/api/kb/reflections/adjust` | `adjust_plans` | `kb_reflections.py` | `router` | sync |  |  |
| 539 | GET | `/api/kb/goals/derived` | `derived_goals` | `kb_reflections.py` | `router` | sync |  |  |
| 540 | POST | `/api/kb/goals/derived/confirm` | `confirm_derived_goal` | `kb_reflections.py` | `router` | sync |  |  |
| 541 | GET | `/api/kb/goals` | `list_goals` | `kb_reflections.py` | `router` | sync |  |  |
| 542 | GET | `/api/kb/goals/{goal_id}/progress` | `goal_progress` | `kb_reflections.py` | `router` | sync |  |  |
| 543 | GET | `/api/kb/forecast/{subject_id}` | `get_forecast` | `kb_forecast.py` | `router` | sync |  |  |
| 544 | POST | `/api/kb/forecast/scan` | `scan_forecast` | `kb_forecast.py` | `router` | sync |  |  |
| 545 | GET | `/api/kb/observability` | `observability` | `kb_observability.py` | `router` | sync |  |  |
| 546 | GET | `/api/kb/observability/report` | `weekly_report` | `kb_observability.py` | `router` | sync |  |  |
| 547 | POST | `/api/kb/observability/{log_id}/feedback` | `log_feedback` | `kb_observability.py` | `router` | sync |  |  |
| 548 | GET | `/api/kb/prompts` | `list_prompts` | `kb_observability.py` | `router` | sync |  |  |
| 549 | POST | `/api/kb/prompts` | `pin_prompt` | `kb_observability.py` | `router` | sync |  |  |
| 550 | GET | `/api/kb/today` | `get_today_overview` | `kb_today.py` | `router` | sync |  |  |
| 551 | GET | `/api/kb/triage` | `triage_queue` | `kb_triage.py` | `router` | sync |  |  |
| 552 | GET | `/api/kb/triage/stats` | `triage_stats` | `kb_triage.py` | `router` | sync |  |  |
| 553 | POST | `/api/kb/triage/{document_id}/apply-subjects` | `apply_detected_subjects` | `kb_triage.py` | `router` | sync |  |  |
| 554 | POST | `/api/kb/triage/{document_id}/tag` | `manual_tag` | `kb_triage.py` | `router` | sync |  |  |
| 555 | POST | `/api/kb/triage/{document_id}/dismiss` | `dismiss_document` | `kb_triage.py` | `router` | sync |  |  |
| 556 | POST | `/api/kb/triage/accept-all` | `accept_all_subjects` | `kb_triage.py` | `router` | sync |  |  |
| 557 | POST | `/api/kb/triage/dismiss-all` | `dismiss_all_documents` | `kb_triage.py` | `router` | sync |  |  |
| 558 | POST | `/api/kb/backup/export` | `export_backup` | `kb_backup.py` | `router` | sync |  |  |
| 559 | POST | `/api/kb/backup/restore` | `restore_backup` | `kb_backup.py` | `router` | sync |  |  |
| 560 | GET | `/api/kb/weekly-review` | `get_weekly_review` | `kb_weekly_review.py` | `router` | sync |  |  |
| 561 | POST | `/api/kb/weekly-review/generate-reflection` | `generate_weekly_reflection` | `kb_weekly_review.py` | `router` | sync |  |  |
| 562 | POST | `/api/kb/weekly-review/goals/confirm` | `confirm_goal` | `kb_weekly_review.py` | `router` | sync |  |  |
| 563 | POST | `/api/kb/learning-plans` | `create_plan` | `kb_learning_plans.py` | `router` | sync |  |  |
| 564 | POST | `/api/kb/learning-plans/discover` | `discover_source` | `kb_learning_plans.py` | `router` | sync |  |  |
| 565 | GET | `/api/kb/learning-plans/session` | `session_status` | `kb_learning_plans.py` | `router` | sync |  |  |
| 566 | POST | `/api/kb/learning-plans/session/login` | `session_login` | `kb_learning_plans.py` | `router` | sync |  |  |
| 567 | POST | `/api/kb/learning-plans/session/logout` | `session_logout` | `kb_learning_plans.py` | `router` | sync |  |  |
| 568 | POST | `/api/kb/learning-plans/{plan_id}/generate` | `generate_roadmap` | `kb_learning_plans.py` | `router` | sync |  |  |
| 569 | GET | `/api/kb/learning-plans/{plan_id}/schedule` | `get_schedule` | `kb_learning_plans.py` | `router` | sync |  |  |
| 570 | POST | `/api/kb/learning-plans/{plan_id}/schedule` | `create_schedule` | `kb_learning_plans.py` | `router` | sync |  |  |
| 571 | DELETE | `/api/kb/learning-plans/{plan_id}/schedule` | `clear_schedule` | `kb_learning_plans.py` | `router` | sync |  |  |
| 572 | GET | `/api/kb/learning-plans` | `list_plans` | `kb_learning_plans.py` | `router` | sync |  |  |
| 573 | GET | `/api/kb/learning-plans/{plan_id}` | `get_plan` | `kb_learning_plans.py` | `router` | sync |  |  |
| 574 | POST | `/api/kb/learning-plans/{plan_id}/reverify` | `reverify_resources` | `kb_learning_plans.py` | `router` | sync |  |  |
| 575 | GET | `/api/kb/learning-plans/{plan_id}/session` | `plan_session_state` | `kb_learning_plans.py` | `router` | sync |  |  |
| 576 | POST | `/api/kb/learning-plans/{plan_id}/session/start` | `start_plan_session` | `kb_learning_plans.py` | `router` | sync |  |  |
| 577 | POST | `/api/kb/learning-plans/{plan_id}/session/{session_id}/complete` | `complete_plan_session` | `kb_learning_plans.py` | `router` | sync |  |  |
| 578 | POST | `/api/kb/learning-plans/{plan_id}/resync` | `resync_plan` | `kb_learning_plans.py` | `router` | sync |  |  |
| 579 | POST | `/api/kb/learning-plans/{plan_id}/tasks/{task_id}/toggle` | `toggle_task` | `kb_learning_plans.py` | `router` | sync |  |  |
| 580 | DELETE | `/api/kb/learning-plans/{plan_id}` | `delete_plan` | `kb_learning_plans.py` | `router` | sync |  |  |
| 581 | GET | `/api/kb/health-audit` | `health_audit` | `kb_health_audit.py` | `router` | sync |  |  |
| 582 | POST | `/api/kb/health-audit/rescan` | `rescan` | `kb_health_audit.py` | `router` | sync |  |  |
| 583 | POST | `/api/kb/health-audit/outdated/{note_id}/resolve` | `resolve_outdated` | `kb_health_audit.py` | `router` | sync |  |  |
| 584 | POST | `/api/kb/health-audit/missing/{suggestion_id}/dismiss` | `dismiss_missing` | `kb_health_audit.py` | `router` | sync |  |  |
| 585 | POST | `/api/kb/health-audit/duplicates/{document_id}/archive` | `archive_duplicate` | `kb_health_audit.py` | `router` | sync |  |  |
| 586 | GET | `/api/kb/focus` | `focus_board` | `kb_focus.py` | `router` | sync |  |  |
| 587 | POST | `/api/kb/focus/start` | `start_focus_session` | `kb_focus.py` | `router` | sync |  |  |
| 588 | GET | `/api/kb/folders` | `list_domains` | `kb_folders.py` | `router` | sync |  |  |
| 589 | GET | `/api/kb/folders/{folder_id}` | `get_domain` | `kb_folders.py` | `router` | sync |  |  |
| 590 | GET | `/api/kb/folders/{folder_id}/gaps` | `domain_gaps_endpoint` | `kb_folders.py` | `router` | sync |  |  |
| 591 | POST | `/api/kb/folders/{folder_id}/gaps/analyze` | `domain_gaps_reanalyze` | `kb_folders.py` | `router` | sync |  |  |
| 592 | GET | `/api/kb/domains` | `get_domains` | `kb_domains.py` | `router` | sync |  |  |
| 593 | POST | `/api/kb/capture-xp` | `post_capture_xp` | `kb_capture_xp.py` | `router` | sync |  | `KbCaptureXpResponse` |
| 594 | GET | `/api/kb/mastery` | `get_mastery` | `kb_mastery.py` | `router` | sync |  |  |
| 595 | GET | `/api/leaderboard` | `leaderboard` | `leaderboard.py` | `router` | sync |  |  |
| 596 | GET | `/api/health` | `health` | `main.py` | `app` | sync |  |  |

### Appendix B — per-file route counts (103 modules)

| # | Module | Prefix | Tags | Routes | Include order | Methods |
|---|---|---|---|---|---|---|
| 1 | `fitness` | `/api` | fitness | 37 | 8 | DELETE:8 GET:14 POST:8 PUT:7 |
| 2 | `kb_subjects` | `/api/subjects` | kb-subjects | 28 | 71 | DELETE:1 GET:9 PATCH:1 POST:16 PUT:1 |
| 3 | `kb_personal` | `/api` | kb-personal | 23 | 81 | GET:10 POST:12 PUT:1 |
| 4 | `habits` | `/api` | habits | 20 | 6 | DELETE:2 GET:10 POST:5 PUT:3 |
| 5 | `ai` | `/api/ai` | ai | 18 | 27 | DELETE:1 GET:4 POST:12 PUT:1 |
| 6 | `kb_learning_plans` | `/api/kb/learning-plans` | kb-learning-plans | 18 | 96 | DELETE:2 GET:5 POST:11 |
| 7 | `kb_practice` | `/api/kb` | kb-practice | 15 | 76 | GET:3 POST:12 |
| 8 | `kb_study` | `/api` | kb-study | 15 | 72 | GET:7 POST:8 |
| 9 | `assignments` | `/api` | assignments | 14 | 1 | DELETE:2 GET:5 POST:6 PUT:1 |
| 10 | `courses` | `/api/courses` | courses | 14 | 3 | DELETE:1 GET:8 POST:4 PUT:1 |
| 11 | `curriculum` | `/api/curriculum` | curriculum | 14 | 38 | GET:9 PATCH:1 POST:4 |
| 12 | `flashcards` | `/api/flashcard-decks` | flashcards | 12 | 29 | DELETE:2 GET:5 POST:3 PUT:2 |
| 13 | `grades` | `/api/grades` | grades | 12 | 28 | DELETE:2 GET:4 POST:4 PUT:2 |
| 14 | `missions` | `/api` | missions | 11 | 15 | DELETE:2 GET:4 POST:3 PUT:2 |
| 15 | `notes` | `/api` | notes | 11 | 4 | DELETE:2 GET:3 POST:3 PUT:3 |
| 16 | `kb_documents` | `/api/kb` | kb-documents | 10 | 50 | DELETE:1 GET:5 POST:4 |
| 17 | `projects` | `/api` | projects | 10 | 11 | DELETE:2 GET:4 POST:2 PUT:2 |
| 18 | `kb_book_gaps` | `/api/kb/books` | kb-book-gaps | 9 | 83 | GET:5 POST:4 |
| 19 | `kb_content` | `/api/kb` | kb-content | 9 | 65 | GET:3 POST:6 |
| 20 | `kb_embedding_spaces` | `/api/kb/embedding-spaces` | kb-embedding-spaces | 9 | 63 | GET:2 POST:7 |
| 21 | `kb_sources` | `/api/kb` | kb-sources | 9 | 49 | DELETE:1 GET:4 POST:3 PUT:1 |
| 22 | `quests` | `/api` | quests | 9 | 10 | DELETE:2 GET:2 POST:3 PUT:2 |
| 23 | `kb_reflections` | `/api/kb` | kb-reflections | 8 | 89 | GET:4 POST:4 |
| 24 | `quest_centre` | `/api` | quest-centre | 8 | 24 | GET:8 |
| 25 | `kb_labs` | `/api` | kb-labs | 7 | 73 | DELETE:1 GET:3 POST:2 PUT:1 |
| 26 | `kb_triage` | `/api/kb` | kb-triage | 7 | 93 | GET:2 POST:5 |
| 27 | `mood` | `/api/mood` | mood | 7 | 42 | DELETE:1 GET:5 POST:1 |
| 28 | `sleep` | `/api/sleep` | sleep | 7 | 43 | DELETE:1 GET:4 POST:1 PUT:1 |
| 29 | `tasks` | `/api` | tasks | 7 | 5 | DELETE:1 GET:2 POST:2 PUT:2 |
| 30 | `books` | `/api` | books | 6 | 44 | DELETE:1 GET:2 POST:2 PUT:1 |
| 31 | `daily_schedule` | `/api/dailyschedule` | daily-schedule | 6 | 46 | DELETE:1 GET:2 POST:2 PUT:1 |
| 32 | `life_areas` | `/api` | life-areas | 6 | 12 | DELETE:1 GET:2 POST:2 PUT:1 |
| 33 | `notifications` | `/api/notifications` | notifications | 6 | 47 | DELETE:2 GET:2 POST:2 |
| 34 | `rewards` | `/api` | rewards | 6 | 14 | DELETE:1 GET:2 POST:2 PUT:1 |
| 35 | `auth` | `/api/auth` | auth | 5 | 32 | GET:1 POST:3 PUT:1 |
| 36 | `characters` | `/api` | characters | 5 | 13 | GET:2 POST:2 PUT:1 |
| 37 | `daily_logs` | `/api` | daily-logs | 5 | 20 | DELETE:1 GET:2 POST:1 PUT:1 |
| 38 | `events` | `/api` | events | 5 | 21 | DELETE:1 GET:2 POST:1 PUT:1 |
| 39 | `kb_health_audit` | `/api/kb/health-audit` | kb-health-audit | 5 | 97 | GET:1 POST:4 |
| 40 | `kb_observability` | `/api/kb` | kb-observability | 5 | 91 | GET:3 POST:2 |
| 41 | `kb_search` | `/api/kb` | kb-search | 5 | 61 | DELETE:1 GET:2 POST:2 |
| 42 | `kb_tags` | `/api/kb` | kb-tags | 5 | 55 | DELETE:1 GET:1 POST:3 |
| 43 | `profile` | `/api/profile` | profile | 5 | 2 | GET:2 PUT:3 |
| 44 | `quizzes` | `/api/quizzes` | quizzes | 5 | 41 | GET:2 POST:3 |
| 45 | `auth_google` | `/api/auth/google` | google-auth | 4 | 33 | GET:3 POST:1 |
| 46 | `journal` | `/api` | journal | 4 | 9 | DELETE:1 GET:1 POST:1 PUT:1 |
| 47 | `kb_duplicates` | `/api/kb` | kb-duplicates | 4 | 59 | GET:1 POST:3 |
| 48 | `kb_edges` | `/api/kb` | kb-edges | 4 | 68 | DELETE:1 GET:2 POST:1 |
| 49 | `kb_folders` | `/api/kb/folders` | kb-folders | 4 | 99 | GET:3 POST:1 |
| 50 | `kb_health` | `/api/kb` | kb-health | 4 | 62 | GET:3 POST:1 |
| 51 | `kb_links` | `/api/kb/links` | kb-links | 4 | 80 | GET:1 POST:3 |
| 52 | `kb_quality` | `/api/kb` | kb-quality | 4 | 70 | GET:2 POST:2 |
| 53 | `materials` | `/api` | materials | 4 | 39 | GET:3 POST:1 |
| 54 | `schedule_events` | `/api` | schedule-events | 4 | 16 | DELETE:1 GET:1 POST:1 PUT:1 |
| 55 | `study_plans` | `/api/study-plans` | study-plans | 4 | 30 | DELETE:1 GET:2 POST:1 |
| 56 | `vault` | `/api/vault` | vault | 4 | 19 | GET:4 |
| 57 | `analytics` | `/api/analytics` | analytics | 3 | 31 | GET:3 |
| 58 | `kb_attendance` | `/api` | kb-attendance | 3 | 74 | GET:2 POST:1 |
| 59 | `kb_categorize` | `/api/kb/categorize` | kb-categorize | 3 | 79 | GET:1 POST:2 |
| 60 | `kb_citations` | `/api/kb` | kb-citations | 3 | 67 | GET:3 |
| 61 | `kb_daily_notes` | `/api/kb` | kb-daily-notes | 3 | 66 | GET:2 POST:1 |
| 62 | `kb_skills` | `/api/kb` | kb-skills | 3 | 77 | GET:2 POST:1 |
| 63 | `kb_tutor` | `/api/kb` | kb-tutor | 3 | 75 | GET:1 POST:2 |
| 64 | `kb_weekly_review` | `/api/kb` | kb-weekly-review | 3 | 95 | GET:1 POST:2 |
| 65 | `pomodoro` | `/api` | pomodoro | 3 | 7 | DELETE:1 GET:1 POST:1 |
| 66 | `summaries` | `/api/summaries` | summaries | 3 | 40 | DELETE:1 GET:1 POST:1 |
| 67 | `uploads` | `/api/uploads` | uploads | 3 | 37 | DELETE:1 GET:1 POST:1 |
| 68 | `braindumps` | `/api/braindumps` | braindumps | 2 | 45 | GET:1 PUT:1 |
| 69 | `classroom` | `/api/classroom` | classroom | 2 | 34 | GET:2 |
| 70 | `eisenhower` | `/api` | eisenhower | 2 | 23 | GET:1 POST:1 |
| 71 | `gmail` | `/api/gmail` | gmail | 2 | 35 | GET:2 |
| 72 | `habit_tracker` | `/api` | habit-tracker | 2 | 25 | GET:2 |
| 73 | `kb_agents` | `/api/kb` | kb-agents | 2 | 84 | GET:1 POST:1 |
| 74 | `kb_auto_subjects` | `/api/kb` | kb-auto-subjects | 2 | 82 | GET:1 POST:1 |
| 75 | `kb_automation` | `/api/kb/automation` | kb-automation | 2 | 78 | GET:1 POST:1 |
| 76 | `kb_backup` | `/api/kb` | kb-backup | 2 | 94 | POST:2 |
| 77 | `kb_context` | `/api/kb` | kb-context | 2 | 86 | GET:1 PUT:1 |
| 78 | `kb_focus` | `/api/kb/focus` | kb-focus | 2 | 98 | GET:1 POST:1 |
| 79 | `kb_forecast` | `/api/kb` | kb-forecast | 2 | 90 | GET:1 POST:1 |
| 80 | `kb_graph` | `/api/kb` | kb-graph | 2 | 57 | GET:2 |
| 81 | `kb_jobs` | `/api/kb` | kb-jobs | 2 | 52 | GET:2 |
| 82 | `kb_memory` | `/api/kb` | kb-memory | 2 | 85 | GET:1 POST:1 |
| 83 | `kb_metadata` | `/api/kb` | kb-metadata | 2 | 54 | GET:1 PUT:1 |
| 84 | `kb_recommendations` | `/api/kb` | kb-recommendations | 2 | 88 | GET:1 POST:1 |
| 85 | `kb_reindex` | `/api/kb` | kb-reindex | 2 | 60 | POST:2 |
| 86 | `kb_research` | `/api/kb` | kb-research | 2 | 87 | GET:1 POST:1 |
| 87 | `life_planner` | `/api` | life-planner | 2 | 22 | GET:2 |
| 88 | `calendar` | `/api/calendar` | calendar | 1 | 36 | GET:1 |
| 89 | `daily_quests` | `/api` | daily-quests | 1 | 17 | GET:1 |
| 90 | `enrollment` | `/api/enrollment` | enrollment | 1 | 48 | GET:1 |
| 91 | `fitness_hub` | `/api` | fitness-hub | 1 | 26 | GET:1 |
| 92 | `kb_capture_xp` | `/api/kb` | kb-capture-xp | 1 | 101 | POST:1 |
| 93 | `kb_concepts` | `/api/kb` | kb-concepts | 1 | 56 | GET:1 |
| 94 | `kb_domains` | `/api/kb` | kb-domains | 1 | 100 | GET:1 |
| 95 | `kb_mastery` | `/api/kb` | kb-mastery | 1 | 102 | GET:1 |
| 96 | `kb_mindmap` | `/api/kb` | kb-mindmap | 1 | 69 | GET:1 |
| 97 | `kb_papers` | `/api/kb` | kb-papers | 1 | 51 | POST:1 |
| 98 | `kb_related` | `/api/kb` | kb-related | 1 | 58 | GET:1 |
| 99 | `kb_stats` | `/api/kb` | kb-stats | 1 | 53 | GET:1 |
| 100 | `kb_today` | `/api/kb` | kb-today | 1 | 92 | GET:1 |
| 101 | `leaderboard` | `/api/leaderboard` | leaderboard | 1 | 103 | GET:1 |
| 102 | `search` | `/api` | search | 1 | 64 | POST:1 |
| 103 | `weekly_reset` | `/api` | weekly-reset | 1 | 18 | POST:1 |

Total: **595** routes across **103** modules.

## 13. Database schema and migration inventory

**Worker:** `t_17d0f380` (data-architect) · **Measured:** 2026-12-12, read-only · **Re-appended:** 2026-12-12 by `t_2c991962` from the surviving evidence set — this section was lost when a concurrent slice overwrote the shared file; the analysis was not re-done, and every number below is re-derived from the same evidence.
**Scope:** the live SQLite file `backend/student_os.db` against the 120 SQLAlchemy models in `backend/app/models/*.py`, plus the frozen Rust baseline `migrations/20261212000000_baseline.sql`.
**Sources:** `backend/app/database.py` (`COLUMN_MIGRATIONS`, `migrate_schema`), `backend/app/models/*.py`, `backend/app/services/kb/fts.py` (`ensure_fts_schema`), `migrations/20261212000000_baseline.sql`, and the live database file.
**Evidence (absolute paths):** `/home/hemanth/.hermes/profiles/data-architect/cache/scratch/cortex-db-audit/` — `declared.json` (model metadata), `live.json` (live schema, pragmas, per-table row counts), `diff.txt` (declared↔live diff), `probe2.txt`–`probe5.txt` (integrity, storage shapes, FK/orphan census, type census), `probe9.txt` (`sqlite_stat1`), `exp_baseline.py` + `exp_fts_gap.py` + `exp_vacuum.py` with their `.out` logs (baseline experiments, run on copies), `rowcount_table.md`, `facts.json`, `verify_doc.py`.

> **Read-only guarantee.** The live file was never opened for writing. Schema, row counts and content shapes were read through `file:…?mode=ro` connections; the two experiments that need a writable database ran on copies (`exp/fresh.db`, `exp/live_copy.db`, `exp/vacuumed.db`). Throughout the run the file stayed at **181,653,504 bytes**, mtime **2026-11-11 15:23:47 +0530**, sha256 **`7d798d36…f513a1`**. Its 0-byte `-wal` and 32 KiB `-shm` sidecars (a fully checkpointed WAL) were removed by a concurrent reader's clean close during the run; the database file itself is byte-identical.

### 13.1 Headline numbers

| Metric | Value |
| --- | --- |
| Model-declared tables | **120** |
| Model-declared columns | **1,115** |
| Business tables present in the live file | **119** |
| Columns present in those tables | **1,093 of 1,115** (**98.0%**) |
| Declared tables missing from the live file | **1** — `kb_embedding_spaces` (18 columns) |
| Live tables no model declares | **1** virtual table (`kb_fts`) + **5** FTS5 shadow tables |
| Rows across the 119 business tables | **80,249** |
| Rows including `kb_fts` and its shadow tables | 100,229 |
| Empty business tables | **38** of 119 |
| Index objects in `sqlite_master` | **342** (310 explicitly created + 32 UNIQUE-constraint autoindexes) |
| Index objects the models declare | 330 |
| Foreign-key constraints live / declared | **162 / 179** (**17 absent**) |
| Rows violating a live FK (`PRAGMA foreign_key_check`) | **4,357** (`document_tags` 4,350, `kb_citations` 7) |
| Triggers | **3** (`kb_fts_ai`, `kb_fts_ad`, `kb_fts_au`) |
| Views | 0 |
| CHECK constraints declared | 0 |
| Tables using `AUTOINCREMENT` | 0 |
| `PRAGMA user_version` | **0** — no versioned migration has ever been recorded |
| `_sqlx_migrations` present | **no** |
| File size / free pages | 173.24 MiB / **101.58 MiB (58.6%)** in the freelist |
| `PRAGMA quick_check` | `ok` |

**Drift at a glance — the five classes.** Every difference between the models and the file falls into exactly one of these; each is detailed in §13.5–§13.9.

| # | Drift class | Declared | Live | Delta | Detail |
| ---: | --- | ---: | ---: | ---: | --- |
| 1 | Tables | 120 | 119 | **−1** | §13.5 |
| 2 | Columns (presence + nullability) | 1,097 on shared tables | 1,093 | **−4** (+2 nullability relaxations) | §13.6 |
| 3 | Index objects | 330 declared objects | 342 live (310 explicit + 32 autoindex) | **16** declared objects absent | §13.7 |
| 4 | UNIQUE constraints | 35 declared | 32 enforced | **−3** | §13.7 |
| 5 | Foreign-key constraints | 179 | 162 | **−17** (+4,357 rows already violating live FKs) | §13.9 |

### 13.2 How the numbers were produced

Two independent descriptions of the schema were built and then diffed — never one compared against itself:

1. **Declared** — `backend/app/models/*.py` imported with the application venv; every `Table` read out of `Base.metadata` (columns, types, nullability, defaults, indexes, unique constraints, FKs, CHECKs) → `declared.json`.
2. **Live** — `sqlite_master` DDL plus `PRAGMA table_info` / `index_list` / `index_info` / `foreign_key_list` for every table, plus one `SELECT COUNT(*)` per table, all over a `mode=ro` URI → `live.json`.
3. **Diff** — `diff.py` compares by *identity* (table name, index name, FK edge) and by *shape* (column presence, nullability, unique column-sets) → `diff.txt`. Index comparison is name-based because SQLite names UNIQUE-constraint indexes `sqlite_autoindex_<table>_<n>` unless the model supplied a name; the unique column-set comparison is done separately to see through that.

Conventions used in this section:

- **Business table** = a table carrying application data. `kb_fts` (FTS5 virtual table) and its five shadow tables (`kb_fts_config`, `kb_fts_content`, `kb_fts_data`, `kb_fts_docsize`, `kb_fts_idx`) are excluded from the 119 and from the 80,249 row total, and are called out separately because a Rust port must recreate them.
- **"Declared"** always means the SQLAlchemy models; **"live"** always means the file on disk. Where they disagree, the live file is the compatibility target for Phases 0–2 and the models are the intended target of the M1 migration (§13.10).
- Counts are exact (`COUNT(*)`, `PRAGMA`, `sqlite_master`), not sampled or estimated.

### 13.3 The 119-table inventory

Row counts descending, then table name. `Model cols` is the SQLAlchemy declaration; `Live cols` comes from `PRAGMA table_info`; `FKs` from `PRAGMA foreign_key_list`; `Indexes` counts **explicit `CREATE INDEX` objects only** (`origin='c'`) — the 32 UNIQUE-constraint autoindexes (`origin='u'`) are counted separately, which is why this column sums to **310** while the file holds **342** index objects.

| # | Table | Rows | Model cols | Live cols | FKs | Indexes |
|---:|---|---:|---:|---:|---:|---:|
| 1 | `kb_edges` | 23,358 | 10 | 10 | 3 | 6 |
| 2 | `document_tags` | 18,920 | 5 | 5 | 3 | 5 |
| 3 | `kb_concepts` | 10,661 | 7 | 7 | 1 | 2 |
| 4 | `kb_tags` | 8,644 | 4 | 4 | 1 | 2 |
| 5 | `kb_chunks` | 5,772 | 9 | 9 | 2 | 4 |
| 6 | `kb_embeddings` | 5,772 | 9 | 8 | 2 | 5 |
| 7 | `learning_path_resources` | 1,740 | 5 | 5 | 2 | 3 |
| 8 | `learning_resources` | 1,740 | 16 | 16 | 2 | 5 |
| 9 | `kb_documents` | 1,572 | 33 | 33 | 2 | 6 |
| 10 | `habit_logs` | 757 | 9 | 9 | 1 | 1 |
| 11 | `book_gap_items` | 200 | 21 | 21 | 2 | 3 |
| 12 | `mood_logs` | 127 | 6 | 6 | 0 | 3 |
| 13 | `kb_jobs` | 118 | 14 | 13 | 1 | 3 |
| 14 | `learning_tasks` | 91 | 21 | 21 | 2 | 3 |
| 15 | `courses` | 80 | 20 | 20 | 1 | 1 |
| 16 | `daily_logs` | 56 | 7 | 7 | 1 | 1 |
| 17 | `assignments` | 55 | 11 | 11 | 1 | 1 |
| 18 | `daily_schedule_items` | 54 | 13 | 13 | 1 | 3 |
| 19 | `sleep_logs` | 54 | 7 | 7 | 0 | 3 |
| 20 | `learning_paths` | 51 | 18 | 18 | 2 | 4 |
| 21 | `kb_search_events` | 44 | 8 | 8 | 1 | 3 |
| 22 | `kb_generation_logs` | 39 | 4 | 4 | 1 | 3 |
| 23 | `curriculum_units` | 21 | 8 | 8 | 1 | 1 |
| 24 | `exercises` | 21 | 7 | 7 | 2 | 1 |
| 25 | `materials` | 21 | 14 | 14 | 2 | 1 |
| 26 | `habits` | 18 | 19 | 19 | 1 | 1 |
| 27 | `learning_dependencies` | 15 | 11 | 11 | 2 | 3 |
| 28 | `tasks` | 15 | 9 | 9 | 1 | 1 |
| 29 | `schedules` | 13 | 5 | 5 | 0 | 1 |
| 30 | `muscle_groups` | 12 | 6 | 6 | 1 | 1 |
| 31 | `schedule_events` | 12 | 12 | 12 | 1 | 1 |
| 32 | `workout_splits` | 12 | 6 | 6 | 1 | 1 |
| 33 | `kb_folders` | 11 | 14 | 14 | 4 | 6 |
| 34 | `project_tasks` | 10 | 4 | 4 | 1 | 1 |
| 35 | `flashcards` | 9 | 14 | 14 | 1 | 2 |
| 36 | `goals` | 8 | 11 | 11 | 0 | 1 |
| 37 | `quests` | 8 | 12 | 12 | 1 | 1 |
| 38 | `rewards` | 8 | 10 | 10 | 1 | 1 |
| 39 | `events` | 7 | 9 | 9 | 1 | 1 |
| 40 | `kb_citations` | 7 | 12 | 12 | 2 | 3 |
| 41 | `kb_summaries` | 7 | 11 | 11 | 2 | 4 |
| 42 | `grades` | 6 | 8 | 8 | 2 | 2 |
| 43 | `pomodoro_sessions` | 6 | 7 | 7 | 1 | 1 |
| 44 | `curriculum_subjects` | 5 | 10 | 10 | 1 | 1 |
| 45 | `exams` | 5 | 5 | 5 | 1 | 1 |
| 46 | `mission_tasks` | 5 | 6 | 6 | 1 | 1 |
| 47 | `notes` | 5 | 7 | 7 | 1 | 1 |
| 48 | `books` | 4 | 8 | 8 | 1 | 2 |
| 49 | `course_gap_analysis` | 4 | 5 | 5 | 2 | 3 |
| 50 | `course_weights` | 4 | 4 | 4 | 1 | 2 |
| 51 | `diet_plans` | 4 | 5 | 5 | 1 | 1 |
| 52 | `expenses` | 4 | 6 | 6 | 1 | 1 |
| 53 | `gap_analysis_history` | 4 | 7 | 7 | 1 | 7 |
| 54 | `learning_plans` | 4 | 14 | 14 | 1 | 4 |
| 55 | `life_areas` | 4 | 14 | 14 | 1 | 1 |
| 56 | `kb_versions` | 3 | 7 | 7 | 2 | 4 |
| 57 | `projects` | 3 | 6 | 6 | 1 | 1 |
| 58 | `quest_tasks` | 3 | 4 | 4 | 1 | 1 |
| 59 | `reminders` | 3 | 5 | 5 | 0 | 1 |
| 60 | `users` | 3 | 22 | 22 | 0 | 1 |
| 61 | `workouts` | 3 | 7 | 7 | 1 | 1 |
| 62 | `course_sync_log` | 2 | 12 | 12 | 1 | 2 |
| 63 | `fitness_goals` | 2 | 6 | 6 | 1 | 1 |
| 64 | `flashcard_decks` | 2 | 4 | 4 | 1 | 1 |
| 65 | `journal_entries` | 2 | 6 | 6 | 1 | 1 |
| 66 | `kb_eval_runs` | 2 | 12 | 10 | 0 | 3 |
| 67 | `missions` | 2 | 12 | 12 | 1 | 1 |
| 68 | `personal_records` | 2 | 6 | 6 | 1 | 1 |
| 69 | `ai_insights` | 1 | 6 | 6 | 1 | 2 |
| 70 | `ai_logs` | 1 | 12 | 12 | 1 | 5 |
| 71 | `book_concept_state` | 1 | 7 | 7 | 1 | 2 |
| 72 | `book_gap_analysis` | 1 | 17 | 17 | 2 | 3 |
| 73 | `braindumps` | 1 | 4 | 4 | 1 | 2 |
| 74 | `characters` | 1 | 13 | 13 | 1 | 1 |
| 75 | `curriculum_courses` | 1 | 8 | 8 | 1 | 1 |
| 76 | `goal_gap_analysis` | 1 | 5 | 5 | 1 | 3 |
| 77 | `google_tokens` | 1 | 8 | 8 | 0 | 1 |
| 78 | `institutions` | 1 | 6 | 6 | 0 | 1 |
| 79 | `kb_sources` | 1 | 16 | 16 | 1 | 2 |
| 80 | `reflections` | 1 | 6 | 6 | 1 | 3 |
| 81 | `study_plans` | 1 | 6 | 6 | 0 | 1 |
| 82 | `agent_runs` | 0 | 11 | 11 | 1 | 3 |
| 83 | `attendance` | 0 | 7 | 7 | 2 | 4 |
| 84 | `book_gap_topics` | 0 | 16 | 16 | 2 | 3 |
| 85 | `capture_xp_grants` | 0 | 6 | 6 | 1 | 3 |
| 86 | `categorize_suggestions` | 0 | 7 | 7 | 2 | 5 |
| 87 | `episodic_memory` | 0 | 6 | 6 | 1 | 4 |
| 88 | `folder_gap_analysis` | 0 | 5 | 5 | 2 | 3 |
| 89 | `interview_sessions` | 0 | 9 | 9 | 1 | 3 |
| 90 | `kb_context_overrides` | 0 | 5 | 5 | 1 | 2 |
| 91 | `kb_flashcard_candidates` | 0 | 10 | 10 | 2 | 5 |
| 92 | `kb_quality_suggestions` | 0 | 7 | 7 | 2 | 5 |
| 93 | `kb_quiz_links` | 0 | 5 | 5 | 3 | 5 |
| 94 | `labs` | 0 | 10 | 10 | 2 | 5 |
| 95 | `learning_events` | 0 | 6 | 6 | 2 | 5 |
| 96 | `micro_sessions` | 0 | 11 | 11 | 3 | 4 |
| 97 | `missing_note_suggestions` | 0 | 9 | 9 | 3 | 6 |
| 98 | `mistake_analyses` | 0 | 10 | 10 | 2 | 3 |
| 99 | `mock_test_attempts` | 0 | 10 | 10 | 2 | 3 |
| 100 | `mock_tests` | 0 | 8 | 8 | 2 | 4 |
| 101 | `notifications` | 0 | 9 | 9 | 1 | 2 |
| 102 | `outdated_notes` | 0 | 7 | 7 | 2 | 6 |
| 103 | `portswigger_sessions` | 0 | 8 | 8 | 1 | 2 |
| 104 | `practice_adaptive_state` | 0 | 8 | 8 | 2 | 3 |
| 105 | `practice_questions` | 0 | 13 | 13 | 2 | 5 |
| 106 | `prompt_versions` | 0 | 6 | 6 | 0 | 2 |
| 107 | `quiz_attempts` | 0 | 7 | 7 | 2 | 1 |
| 108 | `quizzes` | 0 | 5 | 5 | 1 | 0 |
| 109 | `revision_schedule` | 0 | 12 | 12 | 2 | 4 |
| 110 | `roadmaps` | 0 | 7 | 7 | 2 | 4 |
| 111 | `subject_profiles` | 0 | 9 | 9 | 2 | 3 |
| 112 | `summaries` | 0 | 6 | 6 | 0 | 2 |
| 113 | `topic_dependencies` | 0 | 8 | 8 | 4 | 5 |
| 114 | `topics` | 0 | 17 | 17 | 3 | 6 |
| 115 | `tutor_messages` | 0 | 7 | 7 | 2 | 3 |
| 116 | `tutor_sessions` | 0 | 4 | 4 | 1 | 2 |
| 117 | `user_memory` | 0 | 8 | 8 | 2 | 4 |
| 118 | `user_preferences` | 0 | 11 | 11 | 1 | 2 |
| 119 | `user_skills` | 0 | 7 | 7 | 1 | 3 |

Column sums over these 119 rows: **80,249** rows · **1,097** model columns · **1,093** live columns · **162** FKs · **310** explicit indexes. Three tables account for the whole column delta — `kb_embeddings` 9→8, `kb_jobs` 14→13, `kb_eval_runs` 12→10 (the four never-applied columns, §13.6). The 18 columns of `kb_embedding_spaces` are the difference between 1,097 (shared tables) and 1,115 (all declared tables).

### 13.4 What is actually populated

80,249 rows across 119 tables, but the distribution is extremely top-heavy: **61,583 of 80,249 rows (76.7%)** live in four knowledge-base tables.

| Table | Rows | Share |
| --- | ---: | ---: |
| `kb_edges` | 23,358 | 29.1% |
| `document_tags` | 18,920 | 23.6% |
| `kb_concepts` | 10,661 | 13.3% |
| `kb_tags` | 8,644 | 10.8% |
| `kb_chunks` | 5,772 | 7.2% |
| `kb_embeddings` | 5,772 | 7.2% |
| `learning_path_resources` / `learning_resources` | 1,740 each | 2.2% each |
| `kb_documents` | 1,572 | 2.0% |
| `habit_logs` | 757 | 0.9% |
| `book_gap_items` | 200 | 0.2% |
| everything else (108 tables) | 1,113 | 1.4% |

- **81 tables are non-empty; 38 are empty.** The empty set is not random: it is almost entirely the tutor, practice, mock-test, roadmap, agent/episodic-memory, notification and suggestion surfaces (`quizzes`, `quiz_attempts`, `practice_questions`, `practice_adaptive_state`, `mock_tests`, `mock_test_attempts`, `topics`, `topic_dependencies`, `revision_schedule`, `roadmaps`, `tutor_sessions`, `tutor_messages`, `user_memory`, `user_skills`, `agent_runs`, `episodic_memory`, `notifications`, `categorize_suggestions`, `missing_note_suggestions`, `outdated_notes`, `kb_quality_suggestions`, `kb_flashcard_candidates`, `kb_context_overrides`, `kb_quiz_links`, `summaries`, `subject_profiles`, `micro_sessions`, `learning_events`, `labs`, `interview_sessions`, `portswigger_sessions`, `practice_*`, `book_gap_topics`, `capture_xp_grants`, `attendance`, `folder_gap_analysis`, `prompt_versions`, `mistake_analyses`, `user_preferences`).
- **Port order implication.** The Rust port can be verified feature-by-feature against real data for academics/tasks/KB, but for the 38 empty tables the only available oracle is the Python code path that would write them. They are cheap to port (schema only) and expensive to verify; porting them last, with a test-only seeding path, is the lower-risk order.
- **13 tables hold exactly one row** (`ai_insights`, `ai_logs`, `book_concept_state`, `book_gap_analysis`, `braindumps`, `characters`, `curriculum_courses`, `goal_gap_analysis`, `google_tokens`, `institutions`, `kb_sources`, `reflections`, `study_plans`). For these, "verify against live data" means verifying one row's serialisation — most of the real coverage has to come from seeded test fixtures, not from the existing file.

### 13.5 Drift class 1 — table presence

| Direction | Object | Detail |
| --- | --- | --- |
| Declared, **absent** live | `kb_embedding_spaces` | 18 columns; 5 index objects (3 plain, 2 UNIQUE: `uq_kb_embedding_spaces_one_active` on `user_id`, `uq_kb_embedding_spaces_user_key` on `(user_id, space_key)`); 1 FK → `users.id` |
| Live, **undeclared** | `kb_fts` | FTS5 virtual table over `kb_chunks`: `content`, `user_id UNINDEXED`, `document_id UNINDEXED`, `chunk_id UNINDEXED`, `seq UNINDEXED`, `tokenize='porter unicode61'` |
| Live, **undeclared** | `kb_fts_config`, `kb_fts_content`, `kb_fts_data`, `kb_fts_docsize`, `kb_fts_idx` | FTS5 shadow tables, created automatically by SQLite |
| Live, **undeclared** | `kb_fts_ai`, `kb_fts_ad`, `kb_fts_au` (triggers) | Keep `kb_fts` in sync with `kb_chunks` on INSERT / DELETE / UPDATE; created imperatively by `services/kb/fts.py::ensure_fts_schema`, never by `create_all()` |
| Live, internal | `sqlite_stat1` | 6 rows, all for `kb_documents` (see §13.13) |

`kb_embedding_spaces` is the Phase-3 multi-space design: it records which embedding space (provider/model/dim/status) is active per user. **It has never existed in this file**, so no row anywhere references it and no code path that writes it has ever run here. Its absence is why the `space` column on `kb_embeddings` (§13.6) was never applied either — `COLUMN_MIGRATIONS` adds the column but the migration that would have created the table was never part of the create-all path.

The reverse direction matters just as much: the FTS layer exists **only** in the live file. `Base.metadata` knows nothing about `kb_fts` or the three triggers, so any schema generated from the models silently loses keyword search.

### 13.6 Drift class 2 — column presence and nullability

**Four declared columns have never been applied.** All four are `ALTER TABLE … ADD COLUMN` entries in `COLUMN_MIGRATIONS` (`backend/app/database.py`) that the frozen baseline does not contain:

| Table | Column | Declared type | Why it is missing |
| --- | --- | --- | --- |
| `kb_embeddings` | `space` | `VARCHAR(200)` | multi-space migration never ran; its companion table `kb_embedding_spaces` does not exist either |
| `kb_eval_runs` | `config_json` | `TEXT` | eval harness added after this database was last migrated |
| `kb_eval_runs` | `metrics_json` | `TEXT` | same |
| `kb_jobs` | `dedup_key` | `VARCHAR(64)` | job-deduplication feature added after this database was last migrated |

There are **zero columns live that the models do not declare** — the drift is entirely one-directional (features shipped in code but never migrated into this file). `migrate_schema()` would add the four on the next backend start; it has not run on this copy.

**Two nullability relaxations** — the model says `NOT NULL`, the file says nullable:

| Table | Column | Declared | Live |
| --- | --- | --- | --- |
| `quizzes` | `questions` | `JSON NOT NULL` | nullable |
| `quizzes` | `difficulty` | `VARCHAR(20) NOT NULL` | nullable |

`quizzes` is the only table whose live DDL was written by hand rather than by `create_all()` — its body is `CREATE TABLE "quizzes" ("id" INTEGER PRIMARY KEY, "unit_id" INTEGER REFERENCES curriculum_units(id), "questions" JSON, "difficulty" VARCHAR(20), "created_at" DATETIME)`, with quoted lowercase names and inline `REFERENCES`, unlike every other table. It holds **0 rows**, so the relaxation has never been exercised, but a Rust port that enforces `NOT NULL` on those columns is stricter than the file it is replacing.

### 13.7 Drift classes 3 and 4 — indexes and unique constraints

**342 index objects exist**: 310 explicitly created (`origin='c'`, including 9 named UNIQUE indexes) + 32 UNIQUE-constraint autoindexes (`origin='u'`). There are **no partial indexes and no expression indexes**, and no `WITHOUT ROWID` tables (`origin='pk'` count 0), so index semantics are simple: plain B-tree over columns.

**16 declared index objects are absent** from the file (all on existing tables):

| Table | Missing index | Columns | Unique |
| --- | --- | --- | --- |
| `book_gap_items` | `ix_book_gap_items_deep_topic_id` | `deep_topic_id` | no |
| `curriculum_units` | `ix_curriculum_units_semester` | `semester` | no |
| `goals` | `ix_goals_subject_id` | `subject_id` | no |
| `goals` | `ix_goals_user_id` | `user_id` | no |
| `kb_edges` | `ix_kb_edges_id` | `id` | no |
| `kb_embeddings` | `ix_kb_embeddings_space` | `space` | no |
| `kb_embeddings` | `uq_kb_embeddings_chunk_space` | `chunk_id`, `space` | **yes** |
| `kb_flashcard_candidates` | `ix_kb_flashcard_candidates_source` | `source` | no |
| `kb_jobs` | `ix_kb_jobs_dedup_key` | `dedup_key` | no |
| `learning_tasks` | `ix_learning_tasks_path_id` | `path_id` | no |
| `learning_tasks` | `ix_learning_tasks_resource_id` | `resource_id` | no |
| `micro_sessions` | `ix_micro_sessions_learning_plan_id` | `learning_plan_id` | no |
| `micro_sessions` | `ix_micro_sessions_learning_task_id` | `learning_task_id` | no |
| `quizzes` | `ix_quizzes_id` | `id` | no |
| `study_plans` | `ix_study_plans_user_id` | `user_id` | no |
| `topics` | `ix_topics_mastery_classification` | `mastery_classification` | no |

Three of the sixteen cannot be created until the missing columns land (`ix_kb_embeddings_space`, `uq_kb_embeddings_chunk_space`, `ix_kb_jobs_dedup_key`) — they are M1 work, in that order. The practical consequence is not performance but **semantics**: `ix_topics_mastery_classification` and `ix_learning_tasks_*` exist to keep list screens fast, while `uq_kb_embeddings_chunk_space` is the only thing that would allow one chunk to hold vectors in several spaces.

**32 tables carry `sqlite_autoindex_*` indexes**, and **41 tables have a declared-vs-live index-name-set difference** — mostly because the model declares a named index and SQLite created an anonymous one for the same column set, but also because of the 16 absences above. Schema-only comparisons therefore over-report drift; the unique column-set comparison is the one that matters.

**Three declared UNIQUE constraints are absent**, i.e. uniqueness the Python code believes in is not enforced by the file:

| Table | Constraint | Columns | Live consequence |
| --- | --- | --- | --- |
| `ai_insights` | `uq_ai_insights_user` | `user_id` | any number of insight rows per user (1 row today) |
| `courses` | `uq_courses_user_kb_folder` | `user_id`, `kb_source_id`, `kb_folder_path` | duplicate course-import rows possible |
| `courses` | `uq_courses_user_kb_tag` | `user_id`, `kb_tag_id` | duplicate course rows possible |

All 32 other declared uniques **are** present, as autoindexes with identical column sets — including the 29 that carry model-supplied names (the model's name exists only in Python; SQLite named them `sqlite_autoindex_<table>_1`).

Two smaller index defects worth fixing while M1 is open:

- **`summaries` carries the same unique constraint twice** — `ix_summaries_key` (named, unique, `origin='c'`) and `sqlite_autoindex_summaries_1` (`origin='u'`) both enforce uniqueness of `key`. Double maintenance on every write; the table has 0 rows today.
- **`quizzes` has no explicit index at all** — `id` is `INTEGER PRIMARY KEY` (a rowid alias), everything else is unindexed. Also 0 rows.

### 13.8 Embeddings and vector storage

This is the largest single data payload in the file and the one place where "just re-store it as a BLOB" is actively wrong.

| Property | Measured value |
| --- | --- |
| `kb_embeddings` rows | **5,772** |
| `kb_chunks` rows | **5,772** — exactly 1:1 with embeddings |
| `kb_documents` rows | **1,572** — each document averages 3.67 chunks |
| `vector` storage class | **TEXT**, every row starts `[` and ends `]` |
| Elements per vector | **384** for 5,772 / 5,772 rows (comma-count parse) |
| `model` / `dim` columns | `fastembed` / `384` for 5,772 / 5,772 rows, and the value matches the parsed element count every time |
| Raw vector payload | **33,930,519 bytes = 32.36 MiB** |
| Serialised length | avg **5,878.47** chars, min **5,762**, max **5,965** |
| Float rendering | shortest round-trip repr, first number 10–16 chars (7 distinct widths) — i.e. Python `repr(float)`, not fixed-width |
| `content_hash` | 64 chars for every row (SHA-256 hex) |
| `created_at` span | 2026-08-09 14:27:26.824719 → 2026-11-11 09:53:45.980097 (all 26-char microsecond shape) |
| `space` column | **absent** (§13.6) |
| `kb_embedding_spaces` table | **absent** (§13.5) |
| Indexes on the table | 5 explicit: `ix_kb_embeddings_id`, `ix_kb_embeddings_user_id`, `ix_kb_embeddings_content_hash`, `ix_kb_embeddings_user_chunk` `(user_id, chunk_id)`, and **`ix_kb_embeddings_chunk_id` — UNIQUE on `chunk_id`** |

Three consequences the port must carry:

1. **The vector is JSON text, and the UNIQUE index is on `chunk_id` alone.** One chunk can hold exactly one vector today. The Phase-3 idea of writing a candidate-space vector alongside the current one violates `ix_kb_embeddings_chunk_id` on insert; the multi-space migration (§13.10 M1, adding `space` + `kb_embedding_spaces`) has to land **before** any code writes a second vector per chunk. This is the constraint §14.6.5 and the note under the §14.6 table refer to.
2. **Keep TEXT — no BLOB, no `sqlite-vec`.** A BLOB representation would halve the payload but changes the contract `vector_index._build` depends on (it parses JSON and silently skips rows whose length ≠ the space dim). If the port switches representation, the skip has to become a loud error, and every reader must migrate at once.
3. **The payload is cheap to rebuild.** 5,772 vectors at the measured GPU cost is sub-second work (§14.4), so vector *content* is recoverable. What is not recoverable is the exact text format — a Rust writer that emits `0.123456789` instead of `0.12345679` changes 32 MiB of bytes for no semantic gain and breaks any byte-level comparison.

### 13.9 Drift class 5 — foreign keys and referential integrity

**179 FK constraints are declared, 162 exist — 17 absent, 0 live-only.** They concentrate in nine tables:

| Table | Declared FKs | Live FKs | Missing edges |
| --- | ---: | ---: | --- |
| `goals` | 4 | 0 | `habit_id→habits.id`, `roadmap_id→roadmaps.id`, `subject_id→curriculum_subjects.id`, `user_id→users.id` |
| `users` | 2 | 0 | `institution_id→institutions.id`, `program_id→curriculum_courses.id` |
| `micro_sessions` | 5 | 3 | `learning_plan_id→learning_plans.id`, `learning_task_id→learning_tasks.id` |
| `courses` | 4 | 1 | `curriculum_subject_id→curriculum_subjects.id`, `kb_source_id→kb_sources.id`, `kb_tag_id→kb_tags.id` |
| `learning_tasks` | 4 | 2 | `path_id→learning_paths.id`, `resource_id→learning_resources.id` |
| `habits` | 2 | 1 | `archived_document_id→kb_documents.id` |
| `tasks` | 2 | 1 | `project_id→projects.id` |
| `study_plans` | 1 | 0 | `user_id→users.id` |
| `kb_embedding_spaces` | 1 | — | table itself is absent (§13.5) |

The mechanism is the same one that produced the column drift: SQLite cannot add a FK to an existing table with `ALTER TABLE`. These 17 edges exist only in the models. `goals`, `study_plans` and `users` have **no** live FK at all despite declaring some; in total **13 tables carry no live FK constraint** (one of them is the virtual `kb_fts`, which cannot have one).

**Cascade behaviour is essentially absent:** of the 162 live constraints, 161 are `ON DELETE NO ACTION / ON UPDATE NO ACTION` and exactly one is `ON DELETE CASCADE` — `flashcards.deck_id → flashcard_decks.id`. Deleting a deck in Python is therefore handled in application code, not by the database.

**The data is already inconsistent with 4,357 rows violating the constraints that *do* exist.** `PRAGMA foreign_key_check` returns:

| Child table | Parent | Missing parents | Rows |
| --- | --- | ---: | ---: |
| `document_tags` | `kb_documents` | 1 | **4,350** |
| `kb_citations` | `kb_documents` | 0 | **7** |

The shape of the `document_tags` orphan set says this is **id reuse, not simple deletion**: the orphan `document_id` values span `2 … 1,569`, while `kb_documents.id` now spans `3,139 … 4,710`. At some point documents were deleted and their integer ids were later reissued to a new corpus, leaving 4,350 tag links pointing into the old range. Every other relationship is clean: `kb_edges` source/target, `kb_chunks.document_id` and `kb_embeddings.chunk_id` all have **zero** orphans.

Two hard consequences:

1. **`PRAGMA foreign_keys` must stay OFF.** Turning it on makes 4,357 existing rows un-updatable and would fail any table rebuild. Rust inherits `foreign_keys=0` (verified: 0 on a fresh read-only connection) and must not "helpfully" enable it during M0/M1.
2. **FK parity is a data-cleanup problem, not a schema problem.** The 17 missing edges (and enforcing the 162 existing ones) require deleting or remapping 4,357 rows first, and the remap key has to be `path_rel`/`content_hash` rather than the id — because the ids were reused, an id-based remap would silently attach old tags to the *new* document that happens to hold that id. That disposition is a product decision; §13.10 defers it to M2.

### 13.10 Freezing the baseline and the migration sequence (M0–M3)

**The baseline is real and it is faithful.** `migrations/20261212000000_baseline.sql` (73,489 bytes, 2,268 SQL lines, sha256 `6a96fbc3…756cab`) was generated from the live `sqlite_master` and contains 119 `CREATE TABLE IF NOT EXISTS`, 310 `CREATE INDEX IF NOT EXISTS` and 3 triggers — 432 objects, exactly the live count minus `kb_fts` and its shadow tables.

Experiment 1 — apply the baseline to an **empty** database: **119 tables** (equal to live), **0** tables missing, **0** tables extra, **0** column-definition differences, **0** FK differences, **310** indexes on both sides, the same 3 triggers. It reproduces the live schema exactly, with one deliberate exception.

Experiment 2 — apply the baseline to a **copy** of the live file: `schema identical after apply: True`. It is a true no-op, not merely "no error"; row counts survive (`kb_documents` 1,572, `document_tags` 18,920) and `journal_mode` stays `wal`.

Experiment 3 — **the bootstrap gap**: the fresh database has the 3 `kb_fts_*` triggers but no `kb_fts` table, so `INSERT INTO kb_chunks …` fails with `OperationalError: no such table: main.kb_fts`. Creating the virtual table by hand makes the same insert succeed. A Rust service that runs migrations only would accept every write until the first chunk arrives and then fail at runtime — this is the "known bootstrap gap" §14.9 R8 refers to.

Experiment 4 — **compaction**: `VACUUM INTO` on a copy turns 181,653,504 bytes into **72,880,128 bytes (173.24 → 69.50 MiB, 103.73 MiB saved)**, freelist 0, page_count 17,793, `user_version` 0, row counts and `quick_check` intact.

From those facts, four stages — deliberately ordered so that each one is independently verifiable and none of them is automatic:

| Stage | Content | Why this order |
| --- | --- | --- |
| **M0 — freeze** | Adopt `20261212000000_baseline.sql` verbatim as the Rust schema of record; generate the Rust entities from it, never from the models. Applied against an existing file it writes only SQLx's `_sqlx_migrations`. | It is the only description that matches the file exactly (experiments 1–2). Regenerating it from models would drop `kb_fts`, re-add columns that never existed, and change 4,357 rows' worth of referential shape. |
| **M1 — model parity (additive)** | (a) add the 4 columns (`kb_embeddings.space`, `kb_eval_runs.config_json`, `kb_eval_runs.metrics_json`, `kb_jobs.dedup_key`); (b) create `kb_embedding_spaces` (18 columns, 5 index objects including 2 UNIQUE, 1 FK); (c) create the 16 missing indexes on existing tables — the 3 that depend on (a) after it; (d) add the 3 missing UNIQUE constraints **after a duplicate pre-check** (`ai_insights` 1 row, `courses` 80 rows — both small, but check before applying); (e) `CREATE VIRTUAL TABLE kb_fts … tokenize='porter unicode61'` + the 3 triggers, verbatim from the live DDL. | Additive only: every step is `CREATE … IF NOT EXISTS` or `ADD COLUMN`, so a failure leaves the file at M0. It cannot run before M0 because (a) and (b) are what make the `space` indexes and the unique constraint expressible. |
| **M2 — referential integrity** | Remove or remap the 4,357 orphan rows, then add the 17 missing FK constraints via table rebuild (SQLite cannot `ALTER TABLE … ADD CONSTRAINT`). Toggle `PRAGMA foreign_keys=ON` only after a clean `foreign_key_check`. | Blocked on a product decision (delete vs remap by `path_rel`/`content_hash`) and on data that no schema change can fix. Doing it in M1 would make the migration fail on real data. |
| **M3 — compaction (offline)** | `VACUUM INTO` on a verified backup, then swap. | Only M3 changes file identity and byte layout; running it earlier would destroy the ability to compare the migrated file against its pre-migration state, and it cannot run inside a transaction (experiment 4 needed a copy). |

Rules that apply to all four, non-negotiable:

1. **Never auto-run against the real file.** `RUN_MIGRATIONS=1` plus an explicit operator action, exactly as `docs/DATABASE_MIGRATION.md` specifies.
2. **Copy first, compare, then apply.** Row counts for all 119 tables + `PRAGMA foreign_key_check` before and after.
3. **Backup and record the hash** before any M-stage.
4. **Rollback = restore the backup.** All M0–M2 statements are additive, so a rollback never needs a down-migration.

### 13.11 Storage-level contracts the port must reproduce

Declared column types across the 120 tables (1,115 columns): **INTEGER 467, TEXT 128, DATETIME 124, VARCHAR(20) 64, VARCHAR(200) 52, FLOAT 37, BOOLEAN 33, VARCHAR(50) 30, VARCHAR(500) 23, DATE 23, VARCHAR(300) 22, VARCHAR(30) 18, VARCHAR(100) 18, VARCHAR(10) 17, VARCHAR(600) 10, VARCHAR(1000) 7, VARCHAR(60) 6, VARCHAR(64) 6, VARCHAR(120) 5, VARCHAR(255) 5, TIME 4, JSON 4, VARCHAR(1) 3, BIGINT 2, VARCHAR(24) 2, VARCHAR(5) 2, VARCHAR(40) 1, VARCHAR(150) 1, VARCHAR(260) 1.**

SQLite applies type affinity, so the *declared* type is not the storage contract. The observed contract is:

| Family | Declared | Stored as | Evidence |
| --- | --- | --- | --- |
| Dates / datetimes | 147 columns (`DATE` 23, `DATETIME` 124) | **TEXT**, three lengths only: 19 chars (14,857 values), 26 chars (12,890), 10 chars (1,032) | `probe3.txt`, `probe5.txt` |
| Times | 4 columns (`events.time`, `reminders.time`, `schedule_events.start_time/end_time`) | **TEXT**, 15 chars | `probe4.txt` |
| Booleans | 33 columns | **INTEGER** 0/1 only — 10,756 values, no `'true'`/`'false'` text anywhere | `probe3.txt` |
| JSON | 4 `JSON`-typed columns (`quizzes.questions`, `quiz_attempts.answers`, `summaries.unit_ids`, `summaries.key_points`) + 40 json-named columns | **TEXT** holding serialised JSON — 5,071 values, all TEXT | `probe3.txt` |
| Vectors | `kb_embeddings.vector` TEXT | TEXT JSON float list, 384 elements (§13.8) | `probe2.txt` |

Details that will bite a naive port:

- **Exactly one column mixes datetime shapes:** `mood_logs.logged_at` holds 125 values of 26 chars and 2 of 19 chars. Every other datetime column is internally consistent. A Rust `NaiveDateTime` parser must accept both, or those two rows must be normalised in M1 — not both silently.
- **20 columns use the microsecond (26-char) shape**, concentrated in the KB: `kb_embeddings.created_at` (5,772 rows), `kb_concepts.updated_at` (3,697), `kb_documents.updated_at` (1,569), `kb_documents.indexed_at` (1,567), `kb_jobs.finished_at` (112), `mood_logs.logged_at` (125), plus 14 low-volume columns. The rest are the 19-char `YYYY-MM-DD HH:MM:SS` shape that SQLite's `CURRENT_TIMESTAMP` produces.
- **DATE columns are 10-char `YYYY-MM-DD`** (19 such columns, e.g. `habit_logs.date` 757 rows, `assignments.due_date` 55, `daily_logs.date` 56).
- **There are no CHECK constraints** (0 declared, 0 in live DDL). Enum-like semantics live entirely in Python constants and VARCHAR columns; nothing in the database rejects an invalid `status`/`kind`/`mode`. A Rust port that adds CHECKs is stricter than the file and will reject rows the Python service currently accepts.
- **No `AUTOINCREMENT`** anywhere; ids are plain `INTEGER PRIMARY KEY` rowid aliases. This is why `sqlite_sequence` does not exist and why deleted ids can be reused — the mechanism behind the 4,350 orphans (§13.9).
- **`sqlite_stat1` holds 6 rows, all for `kb_documents`** (whose 1,572 rows they match). The other 118 tables have no statistics at all; the planner is running on defaults.

### 13.12 What the Rust port must do

1. **Treat the baseline as the schema of record.** Generate entities from `migrations/20261212000000_baseline.sql`; the models describe a schema that has never existed in any file here. Do not "fix" the drift while porting — M1 is a separate, reviewed migration.
2. **Keep `PRAGMA foreign_keys = OFF`** until M2 lands, and make the setting explicit in the pool options rather than inherited. Add a startup assertion that fails if it is ever on while 4,357 violations exist.
3. **Recreate FTS5 outside the migration path**, with the exact tokenizer (`tokenize='porter unicode61'`), then assert `sqlite_compileoption_used('ENABLE_FTS5')` at startup. Without the virtual table the 3 triggers make every chunk insert fail; without FTS5 compiled in, the keyword leg of search is silently empty.
4. **Preserve UNIQUE semantics as they are, not as declared.** 32 of 35 declared uniques are enforced as `sqlite_autoindex_*`; `ai_insights.user_id` and the two `courses` uniques are **not** enforced. The Rust insert paths for those three must tolerate duplicates (matching Python), or M1 must add the constraints first.
5. **Vectors stay TEXT JSON.** No BLOB, no `sqlite-vec`, no fixed-width float formatting. One vector per chunk until M1; any writer of a second space must fail loudly rather than hit `ix_kb_embeddings_chunk_id`.
6. **Serialise dates/times exactly as observed** — 19-char datetimes by default, 26-char where the Python code writes microseconds, 10-char dates, 15-char times, and 19-or-26 tolerance for `mood_logs.logged_at`. Booleans as 0/1 integers, JSON as TEXT strings.
7. **Resolve the owner row the same way.** `current_user()` = first row of `users` (`ORDER BY id LIMIT 1`); the table has 3 rows and no auth token exists anywhere. Every KB row is scoped by that `user_id`.
8. **Verify against 80,249 rows.** After migrating, per-table `COUNT(*)` must match §13.3 exactly; `PRAGMA quick_check` must return `ok`; `foreign_key_check` must still return exactly 4,357 rows (not 0 — a decrease means data was lost, an increase means the migration wrote bad links).
9. **Do not run `ANALYZE` as a side effect.** With statistics on one table only, any change to `sqlite_stat1` shifts plans for 118 tables; make it a deliberate, measured step after M1.

### 13.13 Risks and open questions

| # | Risk / question | Severity | Why | Disposition |
| --- | --- | --- | --- | --- |
| 1 | 4,357 orphan rows have no agreed disposition | High | blocks M2 and any FK enforcement | product decision: delete vs remap by `path_rel`/`content_hash`; cannot be inferred from the data |
| 2 | Duplicate rows may block the 3 missing UNIQUEs | Medium | `courses` has 80 rows across 3 users; a duplicate pair fails M1(d) | pre-check with `GROUP BY … HAVING COUNT(*) > 1` immediately before applying |
| 3 | `kb_embedding_spaces` has never existed | Medium | multi-space code paths are unexercised; the Rust port may assume candidate spaces | create it in M1, keep the feature dark until a test writes/reads one |
| 4 | 38 empty tables | Medium | port cost without a data oracle | decide per feature: port schema now, verify with seeded tests, or drop with the model |
| 5 | FTS tokenizer mismatch | Medium | `porter unicode61` stemming is part of search behaviour | recreate verbatim; parity test on the 5,772 existing chunks |
| 6 | `sqlite_stat1` covers 1 table | Low | plans change after M1/ANALYZE | deliberate ANALYZE step, compare `EXPLAIN QUERY PLAN` before/after |
| 7 | 58.6% freelist | Low | VACUUM rewrites the file | M3 offline only, after backup; any size/mtime-based check becomes invalid |
| 8 | `quizzes` was hand-written and drifted | Low | 0 rows, 2 nullable columns the model calls NOT NULL | align in M1 or relax the model; decide which is authoritative |

Explicitly **not** verified here: whether the three missing uniques would actually find duplicates (needs the pre-check above); whether `kb_embedding_spaces`' DDL applies cleanly on this SQLite version (it is model-only, never executed); and the runtime cost of any M1 step on a copy (only M0's no-op and M3's VACUUM were timed).

### 13.14 Reproduction

```bash
cd /mnt/DataSSD/projects/cortex/productivity_app
S=~/.hermes/profiles/data-architect/cache/scratch/cortex-db-audit
PY=backend/.venv/bin/python          # or python3; only stdlib sqlite3 is needed

# 1. declared (models) and live (file, read-only) snapshots
$PY $S/live_db.py                    # -> live.json       (mode=ro)
$PY $S/declared_models.py            # -> declared.json

# 2. the diff and the fact extraction
$PY $S/diff.py                       # -> diff.txt
$PY $S/probe2.py                     # FK check, vector shape, datetime/boolean storage
$PY $S/probe3.py                     # FK breakdown, type + index-origin census
$PY $S/probe4.py                     # baseline-vs-live, FK actions, column totals
$PY $S/probe5.py                     # canonical counts, drift lists, freelist
$PY $S/probe9.py                     # sqlite_stat1 coverage
$PY $S/report_facts.py               # -> rowcount_table.md

# 3. baseline experiments — copies only, never the live file
$PY $S/exp_baseline.py   > $S/exp_baseline.out      # empty-DB reproduce + copy no-op
$PY $S/exp_fts_gap.py    > $S/exp_fts_gap.out       # proves the kb_chunks bootstrap gap
$PY $S/exp_vacuum.py     > $S/exp_vacuum.out        # VACUUM INTO on a copy

# 4. re-verify this section's numbers against the doc
$PY $S/verify_doc.py                 # parses §13's 119 rows + compares to live, prints DB size/mtime
```

The live file is only ever read (`mode=ro`, or `cp` for the experiment copies). `exp_*` scripts write exclusively under `$S/exp/`.

### 13.15 Sources

| Path | What it is |
| --- | --- |
| `/mnt/DataSSD/projects/cortex/productivity_app/backend/student_os.db` | The live database (181,653,504 bytes, mtime 2026-11-11 15:23:47 +0530) |
| `/mnt/DataSSD/projects/cortex/productivity_app/backend/app/models/*.py` | The 120 declared tables (1,115 columns, 179 FKs) |
| `/mnt/DataSSD/projects/cortex/productivity_app/backend/app/database.py` | `COLUMN_MIGRATIONS` (the 4 never-applied columns), `migrate_schema()`, WAL/busy-timeout setup |
| `/mnt/DataSSD/projects/cortex/productivity_app/backend/app/services/kb/fts.py` | `ensure_fts_schema()` — the only creator of `kb_fts` + its 3 triggers |
| `/mnt/DataSSD/projects/cortex/productivity_app/migrations/20261212000000_baseline.sql` | Frozen baseline, 119 tables / 310 indexes / 3 triggers, sha256 `6a96fbc3…756cab` |
| `/mnt/DataSSD/projects/cortex/productivity_app/docs/DATABASE_MIGRATION.md` | Migration mechanism and safety protocol this section's M0–M3 stages follow |
| `/home/hemanth/.hermes/profiles/data-architect/cache/scratch/cortex-db-audit/` | Full evidence set: `declared.json`, `live.json`, `diff.txt`, `probe2.txt`–`probe5.txt`, `probe9.txt`, `exp_*.py` + `exp_*.out`, `rowcount_table.md`, `facts.json`, `verify_doc.py` |

## 14. Second Brain / AI pipeline + Python dependency classification

**Worker:** `t_5ba28d86` (ml-engineer) · **Measured:** 2026-12-12, read-only
**Full register:** [`docs/PYTHON_DEPENDENCY_REGISTER.md`](./PYTHON_DEPENDENCY_REGISTER.md) — every dependency with version, call site, classification, candidate crate and exit test. This section is the audit's authoritative summary and **supersedes the preliminary "B" verdict on fastembed/ONNX in §7**: after measurement it is **A (gated)**.
**Sources:** `backend/app/services/{embeddings,ai_client,ai_providers,ai_fallback,ai_cache,text_extractor,ingestion}.py`; `backend/app/services/kb/{pipeline,chunker,embedder,embedding_space,vector_index,search,fts,fusion,graph,jobs,scanner,watcher,rag,grounding,ocr,markdown_parser}.py`; `backend/requirements.txt`; `backend/app/config.py`; `.venv` `pip freeze` + import probe.
**Evidence:** four scratch scripts under `~/.hermes/profiles/ml-engineer/cache/scratch/` — `bench_py_stack.py` (CPU baseline), `bench_py_stack_gpu.py` (CUDA baseline, replicates the `_preload_nvidia_libs` ctypes load), `hash_embed_golden.py` + `tokenparity/` (a Rust crate that diffs the ported embedder against Python, 12/12 digests), `eval_gate_power.py` (§14.8 power analysis). Hardware: RTX 3050 6 GB, driver `595.104.02` reporting **CUDA 13.2**, 16 cores, 23 GB RAM.

> Read-only guarantee: no application code, config or vault file was modified. `student_os.db` was never opened — its size and mtime were unchanged throughout (`181,653,504 bytes`, `2026-11-11 15:23:47 +0530`). The pipeline was exercised only through imports and in-memory inputs, and the one destructive script found (`benchmark_gpu.py`, D6) was deliberately not run. The GPU benchmark populated `backend/model_cache` (git-ignored, 152 MB) — the directory the application itself uses.

### 14.0 Verdict

1. **Local inference belongs in Rust; the Python sidecar should not exist.** Rust `fastembed` 7.8.2 is `ort` + HuggingFace `tokenizers` + the same model registry, and **`BAAI/bge-small-en-v1.5` is literally its default model** — same name, same ONNX files as `EMBEDDINGS_LOCAL_MODEL`. Reranking is covered by `TextRerank::try_new_from_user_defined`, which loads arbitrary ONNX reranker files, so **`Xenova/ms-marco-MiniLM-L-6-v2` can be reused rather than retuned** (it is *not* in the crate's `RerankerModel` enum, so the user-defined path is mandatory, not optional). 21 in-slice Python dependencies become **17 A / 3 B / 1 C**, and 24 transitive packages disappear with `fastembed-gpu`.
2. **The CUDA path is load-bearing, fragile, and fails silently.** Measured: **14.5× faster embedding and 11.6× faster reranking** with the CUDA execution provider. It only engages because `embeddings._preload_nvidia_libs()` `ctypes`-loads 22 `.so` files from 7 pip `nvidia/*/lib` directories with `RTLD_GLOBAL`; without it ONNX Runtime logs `Failed to create CUDAExecutionProvider` and **continues on CPU**. The pin exists only because PyPI's `onnxruntime-gpu` targets CUDA 13 while the project pinned a CUDA-12 NVIDIA wheel (`requirements.txt:43`, hard-coding `cp312` + `manylinux_2_27/2_28`). Rust `ort` 2.0.0-rc.15 ships prebuilt CUDA ≥13.2 binaries — which is what this driver already is — and `error_on_failure()` turns the silent cliff into a startup error.
3. **The port is verifiable, and the hard half is already proven.** The deterministic hash embedder (`embeddings.local_embed`), the one piece with genuinely Python-specific semantics, was **ported and diffed: 12/12 vectors bit-identical** (SHA-256 over f32-LE), across precomposed accents, combining marks, ZWNJ, CJK, emoji, punctuation-only and empty input. Three traps were found and closed (§14.7). The remaining bge/rerank parity is the *same ONNX graph on the same runtime* — a numeric gate, not an architectural question.
4. **Do not gate the port on mean nDCG at ±0.01.** With 61 graded queries, a faithful port would be declared a regression **54.5% of the time at a ±0.01 tolerance** (ρ=0.95), 15.2% even at ρ=0.99 (§14.8). A port is an *equivalence* claim: test per-query agreement. Reserve aggregate-metric gates with a ≥0.03 margin for *intentional* quality changes (PDF engine, reranker model).

### 14.1 The pipeline as it actually runs

| # | Stage | Owner module (lines) | External dependency | What "parity" means here |
|---:|---|---|---|---|
| 1 | Watch / poll vault | `kb/watcher.py` (396) | `watchdog` — **not installed**, so `_poll_loop` at `KB_WATCH_POLL_INTERVAL=30` is the only live path | Polling semantics, not inotify (D2) |
| 2 | Scan → dedupe → ingest | `kb/scanner.py` (535), `kb/pipeline.py` (322), `kb/jobs.py` (399) | stdlib + SQLAlchemy | `content_hash` = `sha256(text)`; version snapshots capped at `KB_MAX_VERSIONS=20`; 2-thread `ThreadPoolExecutor`; jobs resume on boot |
| 3 | Extract text | `services/text_extractor.py` (93), `kb/markdown_parser.py` (162), `kb/ocr.py` (85) | `pypdf`, `python-docx`, `python-frontmatter`; OCR deps **absent** | The riskiest stage — changing the extractor changes every `content_hash` (§14.9 R6) |
| 4 | Chunk | `kb/chunker.py` (166) | none | Heading-aware, `KB_CHUNK_SIZE=1200` / `KB_CHUNK_OVERLAP=150`, **absolute character offsets** |
| 5 | Embed | `services/embeddings.py` (469), `kb/embedder.py` (353), `kb/embedding_space.py` (538) | `fastembed-gpu` → ONNX, `bge-small-en-v1.5`, 384-d | Space identity + model marker + dim must be byte-identical (§14.6) |
| 6 | Index + retrieve | `kb/vector_index.py` (242), `kb/fts.py` (372), `kb/search.py` (530), `kb/fusion.py` (269) | `numpy`; SQLite **FTS5** | In-process cosine over a cached matrix; RRF `k=60`; per-model semantic floor; cross-encoder rerank of the top 30 |
| 7 | Generate + ground | `kb/rag.py` (324), `kb/grounding.py` (128), `services/ai_{client,providers,fallback,cache}.py` | `httpx` | Provider→local→hash chain, citation mapping, faithfulness gate at 0.4, 600 s response cache |

Live state this must preserve (§5, §13.8): **1,572 documents ↔ 5,772 chunks ↔ 5,772 embeddings** (1:1, every row `model='fastembed'`, `dim=384`, 384 numeric elements, JSON text arrays, 32.4 MiB total), 23,358 edges, 6 failed jobs.

### 14.2 Classification (summary)

| Cat | Count | Dependencies | Rust target |
|---|---:|---|---|
| **A** | 17 | fastapi, uvicorn, sqlalchemy, pydantic, pydantic-settings, python-multipart, bcrypt, python-docx, httpx, numpy, python-frontmatter, **fastembed-gpu, onnxruntime-gpu**, Pillow, watchdog, mcp, pytest(+plugins) | axum, tokio, sqlx, serde+validator, dotenvy, multer, argon2, **docx-rs 0.4.22**, reqwest, ndarray, **comrak 1.4**, **fastembed 7.8.2 + ort 2.0.0-rc.15**, image 0.25, **notify 9.0.0**, **rmcp 3.13.0**, nextest/criterion |
| **B** | 3 | pypdf, pytesseract, pdf2image | pdfium-render 0.9.7 **or** pdf-extract 0.12.1; rusty-tesseract 1.1.10; pdfium-render rasteriser |
| **C** | 1 | playwright | none credible; out of this slice's runtime path |

The three B's share one reason: **their output quality is corpus-dependent and has not been measured on Cortex's own documents.** Everything else in the table is a mechanical port. Full per-dependency table, call sites and exit tests: `PYTHON_DEPENDENCY_REGISTER.md` §3.

Two classifications deserve emphasis because they are counter-intuitive:

- **`python-frontmatter` → `comrak` is not a rewrite, it is an upgrade.** `comrak`'s `Extension` already exposes `front_matter_delimiter`, `wikilinks_title_after_pipe`/`_before_pipe`, `ofm_callouts`, `alerts` and `ofm_comments` — i.e. the Obsidian constructs `markdown_parser.py` hand-rolls with four regexes. Only the inline `#tag` / `#course:…` pattern (`TAG_RE`) has no CommonMark equivalent and ports as-is.
- **`watchdog` → `notify` is an upgrade, not parity.** `watchdog` is undeclared *and* absent from `.venv`, so the event path has never run here; §5's "30 s poll" is the real behaviour. Port `_poll_loop` for parity, then adopt `notify` deliberately.

### 14.3 Measured baseline, and the cliff underneath it

| Operation | GPU (CUDA EP) | CPU fallback | Ratio |
|---|---:|---:|---:|
| Embed, batch 32 | **6.76 ms** (0.21 ms/text) | 98.33 ms | **14.5×** |
| Embed, batch 128 | 18.27 ms (0.14 ms/text) | — | — |
| Rerank, 30 pairs | **5.36 ms** | 62.39 ms | **11.6×** |
| Model load, cached on disk | 339.8 ms | — | — |
| Model load, cold (152 MB download) | 32.6 s | — | — |
| Cosine top-20 over 6,000 × 384 (`vector_index` shape) | — | 3.51 ms | — |

Without the ctypes preload, this is what the log says before the 14.5× loss:

```text
Failed to load library …/onnxruntime/capi/libonnxruntime_providers_cuda.so
  with error: libcublasLt.so.12: cannot open shared object file
Failed to create CUDAExecutionProvider. Require cuDNN 9.* and CUDA 12.*
RuntimeWarning: Attempt to set CUDAExecutionProvider failed.
  Current providers: ['CPUExecutionProvider']
```

Two consequences for the port: (a) `ort` must be configured `ep::CUDA::default().build().error_on_failure()` and the registered provider must be asserted at startup and exposed on `/health`, because the Python stack's evidence that "GPU works" is a log line; (b) the whole re-embed cost is **5,772 ÷ 128 × 18.27 ms ≈ 0.82 s** of GPU time, so a failed parity check is a sub-second recovery, not a data loss.

### 14.4 The sidecar question — verdict

**No sidecar.** Not "no sidecar yet" — no sidecar in the target architecture.

| Criterion | Python sidecar (HTTP) | Pure Rust (`fastembed` + `ort`) |
|---|---|---|
| Model identity | exact by construction | exact — `bge-small-en-v1.5` is the crate's default; reranker via `try_new_from_user_defined` |
| Deps removed | 0 — relocated, not removed | ~24 (§14.5) |
| CUDA | keeps the CUDA-12 wheels, the ctypes preload and the silent CPU fallback | prebuilt CUDA ≥13.2 binaries match this driver; loud failure |
| Ops surface | +1 process, port, supervisor, venv, health check | one binary |
| Latency | +loopback RTT on a 5–7 ms operation | inline |
| **Failure isolation** | **crash ≠ API crash** | model load must be caught at startup |
| Model cache | shared `./model_cache` | `hf-hub` 0.5 layout → one re-download (152 MB, measured) |

The sidecar's only durable advantage is failure isolation, and it buys that with a permanent second runtime, a permanent CUDA wheel matrix, and the very preload hack measured above. **The migration risk is numeric, not architectural** — and a numeric risk is retired by a numeric test (§14.7, §14.8), not by a process boundary.

This agrees with `RUST_TARGET_ARCHITECTURE.md` §6 ("retained only if Rust ONNX fails parity against the stored 5,772 vectors") and sharpens it: the retained piece would be **inference only**, stateless, with `POST /v1/embed`, `POST /v1/rerank`, `GET /v1/health` and a required `space` echo. Activation triggers, stated in advance: `ort` cannot register the CUDA EP on the target driver; `fastembed` cannot load the ms-marco files; or the bge cosine gate fails and the cause is not fixable within a day. Interface contract: `PYTHON_DEPENDENCY_REGISTER.md` §6.

### 14.5 What actually leaves the dependency tree

`fastembed-gpu` alone pulls in **24 packages** that Cortex never imports: `onnxruntime-gpu`, **seven** `nvidia-*-cu12` runtime packages (`cublas`, `cudnn`, `cuda-runtime`, `cuda-nvrtc`, `curand`, `cufft`, `nvjitlink`), `tokenizers`, `huggingface_hub`, `hf-xet`, `fsspec`, `filelock`, `loguru`, `mmh3`, `protobuf`, `flatbuffers`, `py_rust_stemmers`, `tqdm`, `requests`, plus `lxml` (via `python-docx`) and `pillow`. `pip show` confirms the origins (`Required-by: fastembed-gpu` for `requests`/`pillow`, `python-docx` for `lxml`).

Measured footprint: `site-packages/nvidia` **2.8 GB** + `site-packages/onnxruntime` **651 MB** = **3.45 GB of a 3.8 GB venv (91%)** — for two models totalling 152 MB on disk. That is the real cost being retired, and it takes every native CUDA compatibility question with it.

### 14.6 Parity contract (what the Rust port may not change)

| # | Invariant | Breaks what if changed |
|---|---|---|
| 14.6.1 | Space id is the literal `provider:model:dim` — `fastembed:BAAI/bge-small-en-v1.5:384`, `hash:token-hash:384` | all 5,772 vectors become `foreign` → full re-embed |
| 14.6.2 | `kb_embeddings.model` markers are the literal `fastembed` / `local` | rows stop being budget-exempt and become `unknown` origin |
| 14.6.3 | `kb_chunks.char_start/char_end` are **character** offsets; chunking reproduces `KB_CHUNK_SIZE=1200`, `KB_CHUNK_OVERLAP=150`, heading-aware merging | Rust indexes by **bytes** → CJK/accented highlight ranges corrupt; any boundary drift rewrites every `content_hash` |
| 14.6.4 | `content_hash = sha256(chunk_text)` hex | cache misses → full re-embed on first run |
| 14.6.5 | Vectors stay JSON `f32` text with `dim`+`space` recorded (per §13.8: keep TEXT, no BLOB, no `sqlite-vec`) | `vector_index._build` silently skips rows whose length ≠ space dim |
| 14.6.6 | Any `KbEmbedding` write invalidates the in-process index (Python uses SQLAlchemy `event.listen`; signature = count, max id, max `created_at`, plus a generation counter) | stale index: new notes unsearchable until restart |
| 14.6.7 | Rerank failure → fused order, and no retry of a failed model load for 300 s (`RERANK_RETRY_SECONDS`) | an offline machine retries a model download on every keystroke |
| 14.6.8 | RRF `k=60`; per-retriever min-max normalisation; head-only rerank of `KB_RERANK_TOP_N=30`; semantic floor applies **only** to the model it was calibrated for | scores are not comparable across models; correct hits silently drop |
| 14.6.9 | Watcher polling at 30 s with `_is_noise_path` filtering | notes stop ingesting where inotify is unavailable |
| 14.6.10 | Provider → local → hash chain; index path forces local; embedding budget exempts `local`/`fastembed` | mixing spaces in one index makes cosine meaningless |

Additional constraint already raised by §13.8: `ix_kb_embeddings_chunk_id` is **UNIQUE** and `kb_embedding_spaces` **does not exist in the live file**, so the Phase-3 multi-space machinery has never run here. A Rust port that writes candidate-space vectors will violate the unique index — the migration in §13.10 M1 must land first.

### 14.7 Verified parity: the hash embedder is bit-exact (12/12)

`embeddings.local_embed` is the piece that looks unportable, because it depends on Python's `re` semantics. It was ported and diffed — SHA-256 over the f32-LE vector — and **12/12 cases match exactly**. Three traps, each of which silently produces a *different* vector:

| Trap | Python | Naive Rust | Evidence |
|---|---|---|---|
| `\w+` class | alphanumerics + `_` (no combining marks) | Rust `regex` `\w` = `Alphabetic \| M \| Nd \| Pc \| Join_Control` — absorbs U+0300-range and U+200C/200D | `"cafe\u{301}"` → Python `["cafe"]`, Rust `["café"]`: tokens 3 vs 2, digest differs |
| Empty input | `(text or " ")` → a single **space** token, norm 1.0 | `""` → zero tokens → zero vector (no cosine with anything) | digest `533b8664…` |
| Correct pattern | — | `[\p{Alphabetic}\p{Nd}_]+` reproduces Python exactly | 12/12, incl. precomposed accents, CJK, emoji, `!!! ??? ...`, ZWNJ |

Reference digests for the Rust test suite are tabulated in `PYTHON_DEPENDENCY_REGISTER.md` §8.1 — e.g. both `tcp three-way handshake` and its title-cased form `TCP Three-Way Handshake` must produce `fbee4a3d…` (the lowercasing is part of the algorithm). This is the model for the remaining parity work: **state the invariant, port, diff, publish the digest.**

### 14.8 The gate: use the existing harness, but fix the statistics

`kb/eval_harness.py` + `kb/eval_metrics.py` already provide everything a migration gate needs — golden sets (`tests/fixtures/kb_eval/`), a graded document-level set with 4 levels and pooled candidate labelling (`kb_eval_real/real_world_v1.json`, **61 queries**, versioned + SHA-256'd), `recall@k` / `precision@k` / `MRR` / `nDCG@k`, per-run persistence of dataset hash + model + rerank config, and `compare_runs(a, b)` returning per-metric deltas.

What it does **not** provide is statistical power for 61 queries. Monte Carlo (`eval_gate_power.py`, 20,000 trials, per-query nDCG@10 sd ≈ 0.38, paired systems correlated at ρ):

| ρ (how similar the two stacks are) | sd of mean difference | 95% CI half-width | false-fail rate at ±0.01 | at ±0.03 |
|---|---:|---:|---:|---:|
| 0.90 | 0.0223 | 0.0437 | **67.7%** | 16.7% |
| 0.95 | 0.0158 | 0.0309 | **54.5%** | 5.7% |
| 0.99 | 0.0071 | 0.0139 | 15.2% | 0.0% |
| 0.995 | 0.0048 | 0.0093 | 3.5% | 0.0% |

So a ±0.01 tolerance gate would reject a *faithful* port more than half the time. The correct framing:

- **A port is an equivalence claim, not a superiority claim.** Gate on per-query agreement: identical retrieved chunk-id sets in the top 10 (expected when the embedder is deterministic), or bounded per-query score deltas. Report *which* queries differ; an aggregate hides the one query that matters.
- **Reserve `compare_runs` for intentional changes** — the PDF engine swap (R6), the reranker model, a chunker change. There, pre-register a non-inferiority margin of **≥0.03** absolute on nDCG@10/MRR, or use a paired bootstrap CI rather than a fixed tolerance.
- **Test at the boundary.** The graded set already includes off-topic queries with no relevant documents — keep them. They are the only queries that exercise the "not found" path (`rag.generate_grounded` returns the deterministic fallback) and the semantic floor.

### 14.9 Risks introduced by this slice

| # | Risk | Likelihood | Impact | Mitigation | Gate |
|---|---|---|---|---|---|
| R1 | Rust embeddings/rerank change retrieval quality | Low | Medium | numeric cosine gate + per-query equivalence; Python stays the oracle until both pass | §14.7/§14.8 |
| R2 | `ort` cannot register the CUDA EP → silent CPU | Medium | Medium | `error_on_failure()`; assert + expose the provider on `/health` | startup fails loudly |
| R3 | `ort` is rc-only and `fastembed` pins it with `=` | Medium | Low | pin the pair as one upgrade unit in the workspace `Cargo.toml`; rc.15 fixed 30 UB/memory-safety issues — do not sit on an older rc | reviewed `cargo update` |
| R4 | `ort` ≥ rc.13 has **no CUDA 12 binaries** | Low here (driver is CUDA 13.2) | Medium | document the minimum driver; ORT-from-source or the sidecar otherwise | support matrix |
| R5 | OCR behaviour drift | Low | Low | OCR has **never run here** (deps absent) → the port defines it | diff on 5 scans once enabled |
| R6 | PDF extractor swap rewrites `content_hash` → full re-embed **and** new rankings | High if swapped early | High | **sequence it last**, as its own gated change with before/after eval | graded eval before/after |
| R7 | `comrak` output differs from `parse_markdown` → chunk boundaries move | Medium | High | byte-diff frontmatter/outline offsets/tags/wikilinks/callouts/code-ranges over the whole vault first | zero unexplained diffs |
| R8 | Rust SQLite without FTS5 → keyword leg silently empty | Low | High | assert `sqlite_compileoption_used('ENABLE_FTS5')` at startup; `kb_fts` + 3 triggers are §13's known bootstrap gap | startup assertion + keyword test |
| R9 | Hash fallback ported with bare `\w+` | Low now | Medium | the 12-digest test fails loudly | §14.7 |

### 14.10 Migration order for this slice

1. **Freeze the reference**: persist a Python graded-eval run (rerank on and off) and record the run ids — the "before" for everything.
2. **Port the model-free core** (`chunker`, `grounding`, `fts` query building, `rrf_fuse`, `vector_index` maths, `markdown_parser` via `comrak`, txt/md/docx extraction) — diffable to the character.
3. **Port the hash embedder** (§14.7 is already the test).
4. **Port embeddings + rerank** on CPU first, then enable `ep::CUDA` with `error_on_failure()`; run the cosine gate, then per-query equivalence, then `compare_runs`.
5. **Port the AI client** (`ai_client`/`ai_providers`/`ai_cache`) preserving the 404→next-model retry and budget guards.
6. **Then** the extraction-quality changes (PDF engine, OCR) as separate gated steps.
7. **Delete** `fastembed-gpu`, `onnxruntime-gpu`, the `nvidia-*-cu12` set and `_preload_nvidia_libs()` in one visible commit.

**Do not start at step 4.** A model swap first makes every later diff ambiguous — a retrieval regression could be the port or the model, and the gate cannot distinguish them.

### 14.11 Defects found while auditing (current, unfixed)

| # | Defect | Impact |
|---|---|---|
| D1 | `mcp>=1.26,<2` is glued onto a comment — `# Pillowmcp>=1.26,<2` (`requirements.txt:49`) — and `mcp` is absent from `.venv` | `python -m app.mcp_server` fails; not at startup, so it fails only when wanted |
| D2 | `watchdog` imported (`kb/watcher.py:278,325`) but neither declared nor installed | the event-driven watcher has never run here; polling is the real behaviour |
| D3 | Declared ≠ tested environment in both directions: `playwright`/`Pillow` installed-but-commented; `pytesseract`/`pdf2image` commented **and** absent | **OCR cannot run at all**; setting `KB_OCR_ENABLED=true` makes scanned-PDF ingest *fail* (`pipeline.py:283–285`) rather than degrade |
| D4 | `onnxruntime-gpu` wheel URL pinned to `cp312` + `manylinux_2_27/2_28` (`requirements.txt:43`) | any Python bump or other libc breaks the install |
| D5 | CUDA failure is a warning, not an error (measured, §14.3) | silent 14.5× throughput loss on any preload regression |
| D6 | `backend/benchmark_gpu.py` deletes live rows (`KbEmbedding`/`KbChunk`/`KbDocument`, `user_id == 1`) | a benchmark in the app root wipes user 1's knowledge base; must not be ported. **Not run during this audit.** |

### 14.12 Reproduction

```bash
# CPU vs GPU embedding/rerank baseline (writes only to the git-ignored model_cache)
cd backend
CORTEX_MODEL_CACHE=./model_cache .venv/bin/python <scratch>/bench_py_stack.py
CORTEX_MODEL_CACHE=./model_cache .venv/bin/python <scratch>/bench_py_stack_gpu.py   # replicates _preload_nvidia_libs

# hash-embedder golden vectors (Python side), then the Rust diff
.venv/bin/python <scratch>/hash_embed_golden.py
cd <scratch>/tokenparity && cargo run --release     # prints "12/12 cases bit-identical"

# statistical power of the 61-query gate
.venv/bin/python <scratch>/eval_gate_power.py

# which optional deps actually exist here
.venv/bin/python <scratch>/probe_deps.py
```

`<scratch>` = `~/.hermes/profiles/ml-engineer/cache/scratch/`. No script touches `student_os.db`.

### 14.13 Open questions (explicitly unverified)

1. **PDF engine quality on Cortex's corpus** — the B in §14.2. Neither `pdfium-render` nor `pdf-extract` has been run over these documents. The decisive metric is not character similarity but *how many pages fall below the 50-character OCR threshold*, because a weaker extractor silently converts text PDFs into OCR candidates.
2. **bge/rerank parity** — specified (§14.7/§14.8) but not executed: it needs a Rust binary with `ort` on this host. The cosine ≥ 0.9999 assumption follows from "same graph, same runtime, same files" and is *not* yet measured.
3. **`ort` CUDA EP registration on driver 595.104.02** — not attempted. The README/docs claim CUDA ≥13.2 binaries; this host reports CUDA 13.2, so it should work, but should is not measured.
4. **`fastembed` user-defined reranker with the `Xenova/ms-marco` quantized ONNX** — the API exists; whether those specific files load unchanged is untested.
5. **Whether 61 queries is enough for *any* aggregate gate** — §14.8 answers "not at ±0.01". A defensible aggregate gate needs either more queries or a paired bootstrap; that is a decision for whoever owns the eval set, not for the porter.
