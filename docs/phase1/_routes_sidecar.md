# Phase 0 independent verification — routes + frontend contracts + D-1/D-2

> Sidecar evidence only. Does **not** modify `docs/RUST_MIGRATION_AUDIT.md` or any shared report.
> `backend/student_os.db` was never written (see §7).

- **Workspace:** `/mnt/DataSSD/projects/cortex/productivity_app`
- **Branch / HEAD at verification:** `pre-cleanup-snapshot` @ `675d2a185e78be65a54a6511777d10d6254104b7` (dirty tree; uncommitted changes present — counts below are against the **working tree**, which is what the audit counted)
- **Verifier stance:** claims in `docs/RUST_MIGRATION_AUDIT.md` §10/§11 were treated as hypotheses. All counts were reproduced from scratch with independent scripts (AST + regex + OpenAPI import; masked-template frontend extractor). Discrepancies and near-misses are recorded, not smoothed over.

## Verdict summary

| # | Claim (as tasked) | Verdict | Reproduced result |
|---|---|---|---|
| 1 | 595 decorator routes + health = 596; split GET 261 / POST 231 / PUT 49 / DELETE 52 / PATCH 2 | **VERIFIED** | AST = regex = 595; OpenAPI served = 596. Split matches exactly. Served split adds the health GET: 262/231/49/2/52. |
| 2a | Frontend 536 call sites / 527 distinct pairs | **VERIFIED** | 513 `api.*` + 12 `request()` + 7 `fetch()` + 1 `downloadAsFile` + 3 `downloadUrl`/`exportUrl` = **536**; **527** distinct `(method, path)` pairs. |
| 2b | 522 matched / 5 unmatched (531/536 sites matched) | **VERIFIED** | 522/527 pairs and 531/536 sites match a served route exactly (normalised). The 5 unmatched are precisely D-1 (4) + D-2 (1). |
| 2c | 73 uncalled backend routes | **VERIFIED** | 596 served − 522 matched = 74 served-uncalled, of which 1 is `GET /api/health` (no SPA caller) → **73 router routes uncalled**. List in §4. |
| 2d | 96 dead client fns (+1 test-only) | **VERIFIED-FROM-SOURCE** (see caveat) | Audit's 96-name list reproduces **name-for-name** under the audit's stated scope (`pages/hooks/components/context`, tests excluded). Strict scope recount gives **98** with no app caller: the audit's 96 **plus** `endpoints.ai.complete` (live caller in `utils/ai.ts:56`, outside the 4 dirs) **plus** `uploadApi.upload` reframed as the 1 test-only fn (audit itself says “one more is used only by tests” — that one is `uploadApi.upload`, used in `frontend/src/test/api.test.ts`). So 96 dead + 1 test-only = 97, and +1 scope-excluded-but-live (`ai.complete`) = my 98 raw. Details §5. |
| 3 | D-1 double `/api` in `kb.ts` (4 calls → `/api/api/...`) | **VERIFIED** | `kbSearchApi.query`, `kbGraphApi.list`, `kbGraphApi.stats`, `kbCaptureXpApi.award`. Effective paths `/api/api/kb/search|graph|stats|capture-xp`. `core.ts:1` `BASE='/api'`, `fetch(\`${BASE}${path}\`)`. |
| 4 | D-2 `kb.backup.export` GET vs POST-only backend (`kb_backup.py:20`) | **VERIFIED** | Frontend `downloadAsFile(\`${BASE}/kb/backup/export\`)` = browser GET (`index.ts:997`); backend `@router.post("/backup/export")` only (`kb_backup.py:20`, prefix `/api/kb` at :17). No GET route exists anywhere. Live caller `Settings.tsx:120`. |

Classification key: **VERIFIED** = reproduced exactly by independent recount. **VERIFIED-FROM-SOURCE** = claim's own list/wording reproduces from source, but the headline count is scope/definition-sensitive (dead-fn count). **INCORRECT** / **UNABLE** = none for the four tasked claims.

---

## 1. Backend routes — claim (1): VERIFIED

### 1.1 Regex count (audit's published command, re-run verbatim)

```bash
grep -hoE "@router\.(get|post|put|patch|delete)\(" backend/app/routers/*.py | wc -l
# 595
grep -hoE "@router\.(get|post|put|patch|delete)\(" backend/app/routers/*.py | sort | uniq -c
#     52 @router.delete(
#    261 @router.get(
#      2 @router.patch(
#    231 @router.post(
#     49 @router.put(
grep -hoE "@[a-z_]+\.(get|post|put|patch|delete|websocket|api_route)\(" backend/app/routers/*.py backend/main.py | sort | uniq -c
#      1 @app.get(
#     52 @router.delete(   261 @router.get(   2 @router.patch(   231 @router.post(   49 @router.put(
```

No `@router.websocket`, no `api_route(methods=[...])`, no other receiver.

### 1.2 Independent AST count (verifier's own script, not the audit's)

Script: `ast.parse` every `backend/app/routers/*.py` excluding `__init__.py`; collect each `APIRouter(prefix=...)` assignment; join with each `@<router>.<verb>("path")` decorator; record handler + line. Also parse `backend/main.py` for `@app.<verb>`.

Output:

```text
router modules excl __init__: 103
AST router routes: 595
split: {'DELETE': 52, 'GET': 261, 'PATCH': 2, 'POST': 231, 'PUT': 49}
distinct (method,path) raw: 595
distinct normalized {}: 595   dup normalized pairs: 0
distinct paths (routers): 485   (+ /api/health = 486 served)
async: 2
no-literal paths: []
APIRouter instances: 103; files with prefix-count!=1: []
app-level routes in main.py: [('GET', '/api/health', 'health', 227)]
TOTAL served (routers+app): 596
served split: {'GET': 262, 'POST': 231, 'PUT': 49, 'DELETE': 52, 'PATCH': 2}
include_router calls in main.py: 103
```

- 103 router modules, exactly one `APIRouter` each, all with literal `prefix` (every route already carries `/api`).
- 103 `include_router` calls in `main.py`, no extra prefix, one module (`search.py`, imported as `global_search`) aliased — still mounted exactly once.
- Health route: `backend/main.py:226–228` `@app.get("/api/health")` / `def health():` (AST reports decorator start line 226; handler line 227 — the audit cites `main.py:226`, confirmed).

### 1.3 Live OpenAPI corroboration (import-only; lifespan never runs)

```bash
cd backend && env -u PYTHONPATH .venv/bin/python -I openapi_check.py
# (script: import main; app.openapi(); count ops; diff vs AST set)
```

```text
openapi ops: 596
{'DELETE': 52, 'GET': 262, 'PATCH': 2, 'POST': 231, 'PUT': 49}
distinct paths: 486
ast served norm (rstrip /): 596
oa-ast: []        ast-oa: []
oa raw distinct pairs: 596
oa dup norm pairs: [] 0
```

AST set ≡ OpenAPI set exactly; zero duplicate `(method, path)` pairs; 486 distinct paths. (Environment note: the sandbox leaks a foreign `PYTHONPATH` pointing at a Python-3.14 venv that breaks the 3.12 backend venv; `env -u PYTHONPATH … -I` is required. With it, backend venv reports FastAPI 0.140.7, matching the audit.)

### 1.4 `docs/_routes_tmp.txt` third corroboration — with a caveat the audit understates

`wc -l` = 594 (no trailing newline) holding 595 lines. Set-compare vs AST: identical **after** trailing-slash normalisation. Raw, 30 pairs differ only by a trailing `/` that the dump strips (e.g. AST `GET /api/profile/` vs dump `GET /api/profile`). The audit's “exactly the same 595 pairs” is true modulo that normalisation; worth knowing before anyone diffs the files naïvely.

---

## 2. Frontend call sites — claim (2a/2b): VERIFIED

### 2.1 Scope (re-derived, not assumed)

Endpoint definitions live only in `frontend/src/services/api/endpoints/{index,kb,profile,book,task,upload}.ts` plus helpers in `frontend/src/services/api/core.ts` (`BASE='/api'`, `_request`, `request`, `api`, `downloadAsFile`). `frontend/src/services/api.ts` is a re-export barrel (incl. aliases `curriculumApi/materialApi/summaryApi/quizApi/adminApi/enrollmentApi` = `_endpoints.<group>`, lines 38–43).

Outside `services/`, a full-tree grep finds **no** other HTTP call sites:

```bash
grep -rn "fetch(\|api\.(get|post|put|patch|del)\b\|axios\|XMLHttpRequest\|EventSource\|new WebSocket" frontend/src --include="*.ts" --include="*.tsx" | grep -v "frontend/src/services/"
```

Only hits: a comment in `pages/Missions.tsx:49` and `frontend/src/test/apiError.test.ts` (tests exercising `api.*` against mock paths `/x`, `/kb/learning-plans/session` — test scaffolding, correctly excluded from the 536).

### 2.2 Extractor (independent implementation)

Mask comments/strings (offsets preserved) → find `api.<verb>` / `request` / `fetch` / `downloadAsFile` calls (skipping balanced `<…>` generics) → read first-arg literal/template → find method from the **balanced-paren call span** (`method:'…'` for `request`/`fetch`, default GET) → normalise template: `${…}` → `{}`, **query-conditional interpolations dropped** (see pitfall below), query dropped, `${BASE}` → `/api`, relative paths prefixed `/api`, trailing `/` stripped for matching. Plus the 3 `downloadUrl`/`exportUrl` definitions returning `` `${BASE}…` `` (GET by construction).

Breakdown (reproduced):

| Kind | Count |
|---|---|
| `api.get` | 226 |
| `api.post` | 206 |
| `api.put` | 40 |
| `api.del` | 39 |
| `api.patch` | 2 |
| **subtotal `api.*`** | **513** |
| `request()` (kb.ts 6 + profile.ts 6) | 12 |
| `fetch()` (`index.ts` 5 + `book.ts` 1 + `upload.ts` 1) | 7 |
| `downloadAsFile(…)` call (`index.ts:997`) | 1 |
| `downloadUrl`/`exportUrl` defs (`index.ts:66,802,824`) | 3 |
| **TOTAL call sites** | **536** |
| Distinct `(method, path)` pairs | **527** |

Spot-checks: `grep -oE "api\.(get|post|put|patch|del)\b" frontend/src/services/api/endpoints/*.ts | wc -l` → `513`; `grep -rn "fetch(" frontend/src/services/` → 9 lines (7 endpoint calls + 2 inside `core.ts` definitions of `_request`/`downloadAsFile`) — matches the audit's table.

**Extractor pitfalls found (recorded so the numbers are auditable):**

1. *Method bleed:* searching a fixed window after a call for `method:'POST'` steals the *next* call's method (first pass misclassified `kbGraphApi.list/stats` as POST and D-2's `downloadAsFile` as POST via the following `restore` fetch). Fixed with balanced-paren spans. This is exactly the class of bug that would silently corrupt a recount.
2. *Query-ternary tails:* `` `/kb/graph${q ? `?${q}` : ''}` `` naïvely normalises to `/api/kb/graph{}`. Query-conditional `${…?…:…}` interpolations must be dropped whole. With that fix, unmatched sites collapse from 34 → exactly the expected 5.

### 2.3 Matching against backend

Normalise both sides to `{}` path params + stripped trailing `/`, compare `(method, path)`:

```text
backend served distinct pairs: 596
sites total 536   matched-exact 531   unmatched 5
distinct FE pairs 527   matched pairs 522   unmatched pairs 5
```

Unmatched (complete list — there are no others):

| Site | Method | Effective path | Backend on that path |
|---|---|---|---|
| `kb.ts:11` `kbSearchApi.query` | POST | `/api/api/kb/search` | — (D-1) |
| `kb.ts:31` `kbGraphApi.list` | GET | `/api/api/kb/graph` | — (D-1) |
| `kb.ts:33` `kbGraphApi.stats` | GET | `/api/api/kb/stats` | — (D-1) |
| `kb.ts:58` `kbCaptureXpApi.award` | POST | `/api/api/kb/capture-xp` | — (D-1) |
| `index.ts:997` `endpoints.kb.backup.export` | GET | `/api/kb/backup/export` | POST only (D-2) |

Note the duplicate-route structure that makes 536→527: e.g. `endpoints.kb.graph.list` and `kbGraphApi.list` both issue `GET /api/kb/graph` (the former correctly, the latter double-prefixed) — pairs dedupe across the two client surfaces in `index.ts` and `kb.ts`.

Multipart (7 `fetch` POSTs with `FormData`): `POST /api/curriculum/units/{}/materials`, `POST /api/assignments/{}/attachment`, `POST /api/kb/documents/upload`, `POST /api/kb/backup/restore`, `POST /api/subjects/import-file`, `POST /api/books/upload`, `POST /api/uploads` — all match backend routes. Downloads: `GET /api/materials/{}/download`, `GET /api/kb/citations/export`, `GET /api/kb/documents/{}/mindmap` match; `GET /api/kb/backup/export` is D-2.

---

## 3. D-1 — double `/api` prefix: VERIFIED

`frontend/src/services/api/core.ts:1` `export const BASE = '/api'`, and `_request` does `` fetch(`${BASE}${path}`) ``. `request` is `_request` re-exported. Any endpoint passing a path already starting `/api` therefore issues `/api/api/…`.

`frontend/src/services/api/endpoints/kb.ts`:

| Fn | Line | Path as written | Effective |
|---|---|---|---|
| `kbSearchApi.query` | 11 | `'/api/kb/search'` POST | `/api/api/kb/search` |
| `kbGraphApi.list` | 31 | `` `/api/kb/graph${q?…}` `` GET | `/api/api/kb/graph` |
| `kbGraphApi.stats` | 33 | `'/api/kb/stats'` GET | `/api/api/kb/stats` |
| `kbCaptureXpApi.award` | 58 | `'/api/kb/capture-xp'` POST | `/api/api/kb/capture-xp` |

The sibling module documents the hazard verbatim — `profile.ts` `moodApi` comment: *“a leading `/api` would double the prefix (`/api/api/...`) and 404”* — so this is a regression in `kb.ts`, not a convention. The same file's `quizzesHistoryApi` (lines 43/45) correctly uses relative `'/quizzes/history'`.

Liveness (audit's impact claims re-checked by grep): `kbSearchApi.query` is live — `pages/Tutor.tsx:152` `await kbSearchApi.query(text,'hybrid',1,3)`; `kbCaptureXpApi.award` is live — `components/rpg/QuestCard.tsx:36` `.catch(()=>{})` (failure swallowed). `kbGraphApi.*` have **no caller anywhere** (only definition + barrel re-export in `services/api.ts:22`) — and are in fact duplicated by working `endpoints.kb.graph.list` (`index.ts:608`) / `endpoints.kb.stats`, which is why those backend routes still count as called.

Backend targets exist and are unreachable only due to the prefix: `POST /api/kb/search` (`kb_search.py:30`), `GET /api/kb/graph` (`kb_graph.py:20`), `GET /api/kb/stats` (`kb_stats.py:17`), `POST /api/kb/capture-xp` (`kb_capture_xp.py:25`).

## 4. D-2 — backup export GET-vs-POST: VERIFIED

- Frontend: `endpoints.kb.backup.export` (`index.ts:997`) → `downloadAsFile(\`${BASE}/kb/backup/export\`, …)`. `downloadAsFile` (`core.ts:50`) is `await fetch(url)` — a browser **GET**, no method option. Effective: `GET /api/kb/backup/export`.
- Backend: `backend/app/routers/kb_backup.py:17` `APIRouter(prefix="/api/kb")`, `:20` `@router.post("/backup/export")`. `grep -rn "backup/export" backend/ --include="*.py"` finds only that POST (+ a test that correctly uses `client.post`, `backend/tests/test_kb_workflows.py:463`). No GET handler exists → 405, surfaced as `Download failed (405)`.
- Live caller: `pages/Settings.tsx:120` `await endpoints.kb.backup.export()` in `exportBackup()`.
- Sibling `restore` is aligned: frontend `fetch(…/kb/backup/restore…, {method:'POST', body:FormData})` (`index.ts:1001`) ↔ `@router.post("/backup/restore")` (`kb_backup.py:37`).

## 5. Uncalled backend routes — claim (2c): VERIFIED (73)

596 served − 522 matched pairs = 74 served routes with no exact frontend pair. One is `GET /api/health` (app-level, no SPA caller by design). Remaining **73 router routes**, matching the audit's §10 D-5 table module-for-module (23 modules; line numbers below are AST handler lines in the current tree, ±1 vs audit's decorator lines):

```text
assignments.py (3): DELETE /api/exams/{} · GET /api/assignments/analytics · POST /api/assignments/{}/plan
auth.py (5): GET /api/auth/me · POST /api/auth/login · POST /api/auth/logout · POST /api/auth/signup · PUT /api/auth/enrollment
auth_google.py (1): GET /api/auth/google/callback
characters.py (3): GET /api/characters/{}/stats · POST /api/characters · PUT /api/characters/{}
daily_quests.py (1): GET /api/daily-quests
fitness.py (8): DELETE diet-plans/{}, fitness-goals/{}, muscle-groups/{}, personal-records/{}, workout-splits/{}, workouts/{} · PUT muscle-groups/{}, personal-records/{}
habits.py (1): GET /api/habits/{}
kb_attendance.py (3): GET /api/attendance/analytics · GET /api/subjects/{}/attendance · POST /api/attendance
kb_backup.py (1): POST /api/kb/backup/export            ← D-2 victim (client sends GET)
kb_capture_xp.py (1): POST /api/kb/capture-xp            ← D-1 victim
kb_categorize.py (3): GET /api/kb/categorize/queue · POST accept · POST reject
kb_embedding_spaces.py (1): GET /api/kb/embedding-spaces/{}
kb_graph.py (1): GET /api/kb/documents/{}/neighbors
kb_labs.py (7): GET /api/labs · GET /api/labs/{}/prep · GET /api/subjects/{}/labs · POST /api/labs/{}/complete · POST /api/subjects/{}/labs · PUT /api/labs/{} · DELETE /api/labs/{}
kb_metadata.py (1): GET /api/kb/documents/{}/metadata-proposal
kb_search.py (1): GET /api/kb/search                     ← D-1 victim (POST twin IS called)
kb_study.py (11): reviews/due, reviews/materialize, sessions/suggested, subjects-ai/{next-action,weak-topics,{}/exam-prep GET+POST,{}/progress,{}/study-plan GET+POST}, topics/{}/review
mood.py (6): GET /api/mood · POST /api/mood · GET insights · GET session-params · GET weekly · DELETE /api/mood/{}
pomodoro.py (1): DELETE /api/pomodoro-sessions/{}
quests.py (4): POST /api/quest-tasks · PUT /api/quest-tasks/{} · DELETE /api/quest-tasks/{} · GET /api/quests/{}/tasks
sleep.py (7): GET /api/sleep · POST /api/sleep · GET analytics · GET recommendations · GET summary · PUT /api/sleep/{} · DELETE /api/sleep/{}
uploads.py (2): GET /api/uploads · DELETE /api/uploads/{}
weekly_reset.py (1): POST /api/weekly-reset
```

As the audit notes: effectively 70 have no client at all; 3 (capture-xp, GET kb/search, backup/export POST) have a client that cannot reach them due to D-1/D-2. Caveat recorded: `POST /api/kb/search` *is* called (via `endpoints.kb.search.run`, correctly prefixed) — only the GET twin is orphaned by D-1.

## 6. Dead client functions — claim (2d): VERIFIED-FROM-SOURCE

Method: assign each of the 536 sites its logical name (`endpoints.<group>…<fn>`, `kbSearchApi.query`, …; 536 distinct names — see pitfall note), then search **whitespace-insensitive** masked text of `pages/ hooks/ components/ context/` (261 files) for the dotted reference, including the `api.ts` aliases (`curriculumApi` etc.) and line-broken chains (`endpoints.kb.quality\n.document(id)` — a real pattern in this codebase; a naïve single-line grep undercounts callers by ~24, which is how an early pass here produced 120 “dead”).

**Pitfalls that change the count if mishandled:**

- Line-broken chains (above): −24 false-dead when handled.
- `endpoints.flashcards.updateCard` is called broken-chain style (`pages/Flashcards.tsx:165`); single-line grep misses it.
- `pages/Quiz.tsx:16` defines a **local** `quizzesHistoryApi` (`list: () => endpoints.quizzes.history()`, `create: … endpoints.quizzes.historyCreate(d)`) — it does not import the `kb.ts` object at all. Text search for `quizzesHistoryApi.create` therefore (correctly) finds no app caller for the `kb.ts` definition, and the audit counts `quizzesHistoryApi.create` dead while treating `.list` as live. Strictly, the `kb.ts` `.list` definition is likewise only re-exported through the barrel (`services/api.ts:22`) with no direct caller — the behaviour lives in `endpoints.quizzes.history()` — but the route `GET /api/quizzes/history` is issued either way, so no count in §2/§5 is affected. Recorded as a naming-shadow nuance, not a discrepancy in the 96-list membership (`quizzesHistoryApi.create` dead is agreed).

Results:

- **Audit's 96-name dead list reproduces name-for-name** (set diff vs the audit table: empty in the audit→mine direction). Every one of the 96 has no reference in the 4 app dirs.
- Strict recount in the same 4-dir scope yields **98** names with no app caller:
  1. The audit's 96, **plus**
  2. `uploadApi.upload` (`upload.ts:8`) — no app caller, but used in `frontend/src/test/api.test.ts:32,48`. This is precisely the audit's *“one more is used only by tests”* (headline table) — i.e. audit: 96 dead + 1 test-only = 97 no-app-caller. My raw 98 = those 97 **plus**
  3. `endpoints.ai.complete` (`index.ts:187`) — no caller in the 4 dirs, but **live** at `frontend/src/utils/ai.ts:56` (`await endpoints.ai.complete({...})`). `utils/` is outside the audit's stated scope, so the audit's 96 is correct *under its scope*; anyone quoting “96 dead” should know the true repo-wide dead count is **97** (96 + `ai.complete` is alive via utils; test-only `uploadApi.upload` excluded) — or **98** under the strict 4-dir definition. The claim as worded (“96 dead client fns”) is therefore **VERIFIED-FROM-SOURCE**: the list and scope are right; the bare number needs its scope footnote.
- `endpoints.courses.resources` (`index.ts:237`): no app caller; referenced only in tests (`frontend/src/test/academicResources.test.tsx:15` mock setup casts it). Under whitespace-insensitive search it surfaces as test-referenced; it is **not** in the audit's 96 and **not** the audit's “1 test-only” if `uploadApi.upload` is — a minor ambiguity in the audit's “1”: by my count there are **2** test-referenced/no-app-caller fns (`uploadApi.upload` genuinely invoked; `courses.resources` merely cast/mocked). Flagging, not overturning: neither affects route matching (both pairs — `POST /api/uploads`, `GET /api/courses/resources` — match backend routes regardless of caller liveness).

The 96 (audit list, reproduced): `endpoints.kb.{citations.list, context.get, context.put, dailyNotes.get, explain.personalized, folders.tree, jobs.get, links.accept, links.queue, links.reject, memory.bump, memory.decay, metadata.update, observability.feedback, observability.pinPrompt, observability.prompts, observability.report, preferences.nudge, quizzes.sourceDocument, reflections.goalProgress, reindex.documents, related.list, research.explain, research.related, search.events, search.purge, sources.get, triage.{acceptAll,applySubjects,dismiss,dismissAll,list,stats,tag}}`, `endpoints.fitnessHub.{activeDietPlan, createDietPlan, createPersonalRecord, createWorkoutSplit, deleteExercise, expensesSummary, membership, personalRecords, updateDietPlan, updateExercise, updateWorkoutSplit, weightGoal, workoutSplits}`, `endpoints.flashcards.{cards, deleteCard, due, update}`, `endpoints.grades.{byCourse, calculate, update, updateWeight}`, `endpoints.assignments.{byCourse, delete, update}`, `endpoints.courses.{delete, documents, get}`, `endpoints.events.{create, delete, list}`, `endpoints.habits.{archive, byType, update}`, `endpoints.subjects.{outcomes.get, proposals, topics.recompute}`, `endpoints.curriculum.{institution, program}`, `endpoints.dailyLogs.{delete, update}`, `kbGraphApi.{list, stats}`, `endpoints.projects.{deleteTask, summary}`, `endpoints.summaries.{list, remove}`, `bookGapApi.topics`, `endpoints.exams.byCourse`, `endpoints.goals.byHabit`, `kbRelatedApi.forDocument`, `endpoints.lifeAreas.goals`, `endpoints.lifePlanner.quickTasks`, `endpoints.materials.detail`, `endpoints.missions.linked`, `endpoints.notes.byCourse`, `profileApi.update`, `endpoints.questCentre.quickActions`, `endpoints.quizzes.analytics`, `quizzesHistoryApi.create`, `endpoints.reminders.create`, `endpoints.studyPlans.get`, `endpoints.users.gamification`.

---

## 7. Hygiene / non-interference

- `docs/RUST_MIGRATION_AUDIT.md` and all other shared reports: **not modified** (read-only greps/seds only). `git status` after verification shows only pre-existing dirty entries plus new `docs/phase1/`.
- `backend/student_os.db`: **never written**. OpenAPI check imported `main` only (lifespan never executed; no `TestClient`, no session). Hash before and after identical:
  `sha256 7d798d36f963bf852ee6faa623a8db5d617bb1464784fd632a87f89027f513a1` (181,653,504 bytes, mtime unchanged). Scratch scripts/outputs kept outside the repo (`~/.hermes/cache/scratch/phase0_verify/`); this sidecar is the sole repo artifact added.
- No source files edited; D-1/D-2 are reported, not fixed (fix belongs to the migration owners, and fixing `kb.ts` would change the very counts under audit).

## 8. Bottom line for Phase 1

All four tasked claims survive independent reproduction. The only qualifications worth carrying forward: (a) `_routes_tmp.txt` equality holds modulo trailing-slash stripping; (b) “96 dead” is scope-bound (repo-wide true-dead = 97, plus 1–2 test-only nuances, and `ai.complete` is live via `utils/`); (c) frontend recounts are fragile to two extractor bugs (method-window bleed, query-ternary tails, broken-chain callers) — reuse the balanced-span + query-aware-normalisation approach in §2.2 for any future recount.
