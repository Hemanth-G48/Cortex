# Phase 3b Rust — Independent Code Review (read-only)

Scope: `crates/core/src/error.rs`, `crates/core/src/config.rs`,
`crates/productivity/src/lib.rs`, `crates/academics/src/lib.rs`,
`crates/projects/src/lib.rs` (new), `crates/api/src/lib.rs`,
`crates/api/Cargo.toml`, `Cargo.toml` — vs Python
`backend/app/routers/{tasks,courses,projects}.py`,
`backend/app/schemas/{task,course,project}.py`,
`backend/app/services/course_derivation.py`,
`backend/app/services/kb/gap_history.py`, `backend/app/services/google_oauth.py:status()`.

Accepted behaviours are NOT re-flagged as blockers: POST=200, 422
single-field `value_error` vs Pydantic list (except missing/time_parsing
now exact), course POST/PUT stored-echo, project-delete orphans,
Google-connected-without-refresh (Phase 5 gap) — except where the
implementation additionally diverges on status/body/side-effects.

## Verification (run by reviewer, `PATH=$HOME/.cargo/bin:$PATH`)

- `cargo test --workspace`: **33 passed, 0 failed** — api_compat 7 +
  phase3b_academics 7 + phase3b_fixes 13 + phase3b_projects 6 = 33.
  Claim "33/33 green" verified.
- `cargo clippy --workspace --all-targets`: **0 errors, 47 distinct
  warning diagnostics (49 locations), 63 `warning:` lines incl. 16
  per-target summary lines.** By crate: api lib 14 (+tests duplicate),
  academics 8, core 9, productivity 3, database 3, projects 2,
  api_compat test 5, phase3b_academics/projects tests 1 each, workspace
  manifest 1 (`description` unused in `workspace.package`, Cargo.toml:16).
  Breakdown: `doc_markdown` 15, `redundant_closure` 4, `map_unwrap_or`
  4+3, `cast_precision` 2, `cast_possible_wrap` 2, `items_after_statements`
  2, unused-import/function/field 5, misc style (missing `# Panics`/
  `# Errors`, shadow-name, identical match arms, pass-by-value,
  unneeded return). None are correctness errors; all pedantic/style.
  Two are worth fixing opportunistically: api lib unused `delete`
  import (lib.rs:12) and `router()` missing `# Panics` for the static
  `.expect()` origins (lib.rs:127-128).

## Verdict

No BLOCKERs. The claimed golden behaviours genuinely hold. Findings
below are IMPORTANT (real Python divergences / untested claims) and
NITs. Nothing here should block Phase 3b sign-off, but IMPORTANT-1,
2, 3, 5 are cheap to fix and close real wire/DB divergences; the rest
are test-hardening notes.

---

## IMPORTANT

### I-1. Default resources: `github` card type/doc_type wrong (`link/link` vs Python `code/code`)
- Rust: `crates/academics/src/lib.rs:561` — `{"id":"github",...,"type":"link","doc_type":"link",...}`
- Python: `backend/app/services/course_derivation.py:57` —
  `{"id":"github", "type":"code","doc_type":"code", ...}`
- The golden fixture itself shows Python `code/code`
  (`docs/phase3b/fixtures/python_golden.json`, `courses_resources_default`).
- Test `resources_default_cards_when_empty` (phase3b_academics.rs:103-111)
  asserts only `arr[0]`, so it does NOT pin this.
- Fix: change lib.rs:561 to `"type":"code","doc_type":"code"`; assert all
  4 default cards in the test.

### I-2. `parse_reminder_time` rejects Pydantic-valid times: fractions & tz offsets; accepts shape Python rejects only by wrong reason (details)
- Rust `crates/productivity/src/lib.rs:29-43` accepts only len-5/len-8
  `HH:MM[:SS]`. Verified against Python (pydantic 2.12, anaconda3 python):
  - `09:00:00.123`, `12:34:56.789` → Python OK (microseconds), Rust 422.
  - `09:00:00+00:00` → Python OK (aware time), Rust 422.
  - `123` (int), `9.5` (float) → Python OK (UTC time), Rust: non-string
    branch in `crates/api/src/lib.rs:92-102` → 422 `time_parsing`
    reason `"input is too short"` (wrong type vs Python's accepted value;
    for `true` Python is `time_type`, also different).
  - `09:00:00 ` (trailing space) → Python reason `invalid timezone sign`;
    Rust `time_error_reason` falls back to `input is too short`
    (lib.rs:70). ` 09:00:00` → Rust: len 9 not shaped →
    `time_error_reason`: parts[0]=" 09" fails `parse::<i64>` → falls
    through to `input is too short`, Python says `invalid character in hour`.
  - `09:00:0` → Python `invalid character in second`; Rust len 7 not
    shaped → `time_error_reason` parses h=9 (len 2 ok), s=0 in range →
    `input is too short`.
  - `1:30` / `9:00` / `09:0` → Rust correctly 422, reason
    `input is too short` matches Python. Good.
- Status (422) is right for the golden cases; the fractional/tz/numeric
  accepts are the divergence. Frontend sends `HH:MM` from `<input type=time>`,
  so practical impact is low — hence IMPORTANT not BLOCKER. If strict
  parity is wanted: accept `HH:MM:SS.f…` (truncate/round-trip microseconds
  — note storage is a `String` column, Python serializes `09:00:00.123000`)
  and `±HH:MM` suffix (Python re-serializes with offset), or explicitly
  document as accepted divergence. Fix `time_error_reason` fallbacks for
  the leading-space / short-second shapes if reason-exactness matters.

### I-3. Explicit `null` / wrong-type coercions diverge on non-nullable fields (status, counters, is_completed, date, title)
Python rejects `null` for `status: str="Not started"`, `current_assignment: int=0`,
`total_exams: int=0`, `title: str`, `is_completed: bool=False`,
`date: date`, `completed: bool=False`, `name: str` (verified:
`string_type`/`int_type`/`bool_type`/`date_type` errors). Rust silently
coerces many of these:
- `crates/academics/src/lib.rs:304-310,319-325` — PUT present-but-null
  `current_assignment`/`total_assignments` → `unwrap_or(0)` (stored 0),
  `total_exams` null → keeps current, `status` lines 324-325 → `""`.
  Python: 422 before any write, row unchanged.
- `crates/academics/src/lib.rs:240-244` — POST null `current_assignment`
  → 0, null `total_exams` → 0, null `status` → `"Not started"`.
  Python: 422. (Golden doesn't cover POST nulls.)
- `crates/productivity/src/lib.rs:290-291,407,421-422` — TaskUpdate
  present-null `title`/`status` → `""`; ReminderUpdate present-null
  `is_completed` → `false`. Python TaskUpdate/ReminderUpdate fields are
  `Optional[...] = None` so `null` IS accepted there and `exclude_unset`
  applies `None` → DB NULL / `""`?? — actually Python setattr's None onto
  the ORM object and commits; SQLite `title VARCHAR NOT NULL` would then
  fail at flush (500). Rust writing `""` (200) differs from both
  "422" and "500". Edge-of-edge; flag for awareness.
- `crates/productivity/src/lib.rs:416-417` — ReminderUpdate present-null
  `date` → keeps `current.date`. Python: `date=None` in exclude_unset →
  setattr None → NOT NULL violation at commit (500). Rust silently 200s
  with old date. Divergence.
- `crates/api/src/lib.rs:468-473` — ReminderCreate with `time` invalid
  AND `date` missing: serde fails on `date` first (field `"date"`),
  Python reports both errors in list order (title, time, date...).
  Accepted single-field behaviour covers most; ordering differs only
  when multiple fields are bad. Low impact.
- `crates/projects/src/lib.rs:131-134,159-162` — ProjectCreate null
  `status` → `"Not started"`; Python 422 (`string_type`). POST/PUT-full.
  `completed: null` on ProjectTaskCreate → Rust `false` (lib.rs:232),
  Python 422.
- Test gap: `course_put_title_null_is_422` pins title-null only
  (phase3b_fixes.rs:304-314, asserts status only, not body). No test
  pins any of the above null-coercions; the PUT-null-status/counter
  cases would currently FAIL a Python-parity assertion.

This is broader than the accepted "422 single-field" carve-out: the
carve-out covers error *shape*, not accepting invalid input with 200
and mutating the DB. Recommend: for CourseCreate/ProjectCreate/
TaskCreate/ReminderCreate/ProjectTaskCreate, reject present-null on
non-nullable fields with `ErrorBody::validation(field,...)` (still
single-field shape, accepted) instead of `unwrap_or(default)`.

### I-4. `sync_status` google `connected`: Rust `connected = google_configured && token non-empty`; Python also refreshes/validates (accepted gap) BUT email/connected edge differs
- Rust `crates/academics/src/lib.rs:481-484`: token row with empty/NULL
  access_token but email set → `(false, Some(email))`. Python
  `google_oauth.status()` (google_oauth.py:177-180): `connected=false`,
  `email=row.email` — same. ✔
- Token present + NOT configured: Rust `connected=false` (since
  `google_configured=false`), email still returned. Python:
  `access_token()` returns None when not configured → `connected=false`,
  email returned. ✔ Same outcome, different mechanism — fine, and the
  refresh-less divergence is the accepted Phase 5 gap.
- No test pins the token-present branches at all (both academics tests
  use `google_configured:false`, no `google_tokens` row). Add a test:
  token row + `google_configured:true` → `connected:true,email:<row>`;
  token row + configured false → `connected:false`. Cheap insurance
  since this is the one place `google_configured` (config.rs:68-76)
  actually matters. Note config.rs trims (`!v.trim().is_empty()`) while
  Python `bool(settings.GOOGLE_CLIENT_ID and ...)` (pydantic str) treats
  `"   "` as truthy — Rust is arguably more correct; whitespace-only env
  is a nit-level divergence (see N-4).

### I-5. `list_resources` dominant-type tie-break does not match `Counter.most_common`
- Rust `crates/academics/src/lib.rs:504-517`: `GROUP BY source_id, doc_type`
  (no ORDER BY) then keeps strictly-greater (`r.n > e.1`), so on ties the
  winner is whichever group SQLite emits first — unspecified (in practice
  group-key order, i.e. `doc_type` lexicographic-ish for the sorter).
- Python `course_derivation.py:627-631`: `Counter.most_common(1)` —
  ties broken by first-encountered in `type_rows`, which comes from an
  unordered GROUP BY query too, then `counter[doc_type or "md"] += count`
  in row order. So Python's tie-break is ALSO query-order-dependent,
  but the row order feeding the Counter is the same SQLite GROUP BY
  order in both implementations *only if* the GROUP BYs emit rows in
  the same order. Rust groups by `(source_id, doc_type)` identical to
  Python's `group_by(source_id, doc_type)` — same plan likely, same
  order likely. BUT: Python merges `None→"md"` *into the counter*
  (`counts_by_source[...][doc_type or "md"] += count`, line 629), so a
  NULL doc_type group adds to the "md" tally; Rust (lib.rs:510) maps
  null→"md" per-row but keeps separate HashMap entries keyed by
  source only — wait, Rust keys `dominant` by source_id with a single
  (dt,n) winner, so null→"md" rows compete as "md" with their own n,
  whereas Python *sums* null-count into "md" before comparing. If a
  source has 3 NULL-type docs + 2 "md" docs + 3 "pdf" docs: Python
  md=5 wins; Rust compares md=2 (after first-seen?) vs pdf=3 → pdf
  wins. Real divergence when doc_type is NULL (column is nullable,
  baseline line 657) — plausible for unscanned docs.
- Also: Rust `HashMap` iteration is not involved (winner chosen by
  `>` scan in row order), so no hash-order nondeterminism in Rust;
  the risk is purely NULL-merge + unspecified GROUP BY order on ties.
- No test covers ties or NULL doc_type (`resources_include_enabled_sources_and_classroom`
  has a single pdf doc). Recommend: mirror Python exactly — accumulate
  per-source `Counter` with `doc_type.unwrap_or("md")`, then pick
  max-by-count with first-seen tie-break in GROUP BY row order; add a
  tie + NULL test. Practical impact: only the `doc_type` icon field.

### I-6. `sync_status` `last_sync`: Rust sums nothing but defaults NULL→0 and drops microseconds/offset; Python echoes stored ints & isoformat verbatim
- Python `course_derivation.py:572-583`: ints echoed as stored (NULL →
  `None` in JSON — well, SQLAlchemy returns None), `errors` =
  `json.loads(errors_json)` (raises on malformed JSON → 500),
  `synced_at` = `log.synced_at.isoformat()` — for a tz-aware stored
  value this includes `+00:00` and microseconds.
- Rust `crates/academics/src/lib.rs:454-471`: NULL ints → 0 (differs
  from Python `null`), malformed/empty `errors_json` → `[]` (Python
  would 500 on malformed; Rust is more forgiving — defensible, but a
  divergence), `synced_at` space→`T` rewrite (lines 458-463) drops
  nothing else; a stored `2026-12-01T10:00:00.123456+00:00` passes
  through unchanged (byte 10 is `T`, not space) ✔; stored
  `2026-12-01 10:00:00.123456` → `...T10:00:00.123456` (no offset) vs
  Python (naive datetime → no offset either) ✔. SQLite CURRENT_TIMESTAMP
  format has no fractional part, so common case matches. The test
  (phase3b_academics.rs:91,100) pins the common case only.
- `fetch_optional` without ORDER BY (lib.rs:453): Python
  `.first()` on `course_sync_log` filtered by user (course_derivation.py:553)
  — also unordered; both rely on the one-row-per-user invariant
  (`_write_sync_log` upserts, lines 526-542). Fine, but note neither
  guarantees "latest" if duplicates ever exist. NIT-level.

---

## NITs

### N-1. `config.rs` whitespace trimming vs Python truthiness (see I-4)
`crates/core/src/config.rs:69-74` — `"   "` env → Rust unconfigured,
Python configured. Document or align; behaviour difference only for
whitespace-only credentials.

### N-2. `APP_VERSION` vs Python `VERSION` env name
`crates/api/src/main.rs:26` reads `APP_VERSION`; Python settings field
is `VERSION` (config.py:7) read from env `VERSION`. A deployment that
sets `VERSION=1.2` works in Python, ignored in Rust (falls back
`"0.1.0"`). Also neither reads `.env` files — Python pydantic-settings
loads `.env` (`model_config env_file`, config.py:456); Rust reads
process env only. If the Rust binary is launched with env files
sourced by the shell/supervisor this is moot. Low.

### N-3. Progress rounding: Rust half-away vs Python half-even
`crates/academics/src/lib.rs:180` `((done/total)*1000).round()/10`
(Rust `f64::round` = half away from zero) vs Python
`round(done/total*100, 1)` (banker's rounding). Differ at exact
.05 boundaries: e.g. 1/16 = 6.25% → Python `6.2`, Rust `6.3`;
5/16 = 31.25% → Python `31.2`, Rust `31.3`. Only for denominators
16, 32, … where the percentage lands exactly on x.x5. No test pins
progress at a boundary (`course_put_with_title...` asserts 0.0 echo;
api_compat asserts 50.0). Recommend matching Python: use
`(x*10).round_ties_even()/10` (stable since Rust 1.77? `round_ties_even`
is available) or document. Clippy `cast_precision` on the same line.

### N-4. `normalize_time` non-string branch invents reasons
`crates/api/src/lib.rs:92-102` — `time: 12345` → reason
`invalid character in hour`; Python accepts ints (see I-2). `time: true`
→ Python type `time_type`, Rust `time_parsing`. Fold into I-2 fix.

### N-5. Duplicate validation-helper dead code
`crates/core/src/owner.rs:13` `validate_title` is exported but never
called (title validators removed per task description; grep shows no
callers). It also contradicts current Python (empty title is VALID —
task/create tests assert `""` accepted). Delete or `#[allow(dead_code)]`
with a comment; keeping a misleading helper invites re-use bugs.
Clippy flags its doc line. Similarly `ApiError::Validation` body
(lib.rs error.rs:114) renders `{"detail":"validation failed: ..."}` —
fine, but `validate_title`'s message would leak that prefix if ever wired.

### N-6. `update_*` read-then-write is non-transactional (TOCTOU)
tasks/reminders/projects/project-tasks/courses updates do
get-then-update without a transaction (e.g.
`crates/productivity/src/lib.rs:260-320`, `crates/projects/src/lib.rs:155-176`).
Python does the same via one Session, so parity holds; concurrent
writers could interleave. Single-user local app — acceptable, noted
for completeness. Course delete IS transactional (academics lib.rs:375-395) ✔
and correctly cascades gap analysis + history in one tx, matching
Python's `_invalidate_saved_gaps` + `delete_course_history` + delete
(courses.py:175-181) — though order differs (Python commits gaps
first via `_invalidate_saved_gaps`'s own commit, then history, then
delete; Rust single tx is strictly better).

### N-7. `gap_history` silently maps bad JSON → `{}`; Python raises
`crates/academics/src/lib.rs:580-587` vs `gap_history.py:133`
`json.loads(r.snapshot_json or "{}")` — malformed stored JSON → Python
500, Rust returns `{}` entry with 200. Also ordering:
`ORDER BY analyzed_at ASC` matches Python `.asc()` ✔; ties (same
timestamp) unordered in both. Rust's forgiveness is arguably better UX;
flag as known divergence. NULL snapshot_json impossible (NOT NULL,
baseline:483) ✔.

### N-8. Project summaries N+1
`crates/projects/src/lib.rs:355-367` queries tasks per project in a
loop; Python does 2 queries total (projects.py:93-98). Functionally
identical output (verified logic vs projects.py:90-160: Completed
status wins over overdue ✔, `days<=7` → "7 Days to go" ✔ including
0 ✔, negative non-Completed → Overdue ✔). Perf nit only; could
GROUP BY. `project_summary` single (lib.rs:338-349) matches ✔.
Note `Local::now().date_naive()` vs Python `date.today()` — both local
timezone ✔ (edge: Rust test at midnight boundary, irrelevant).

### N-9. Course counters on POST/PUT echo: `progress_percentage` always 0.0 ✔ but `kb_document_count`/stored fields come from `CourseRow` defaults
`crates/academics/src/lib.rs:90-115` maps NULL `total_exams`→0,
`kb_document_count`→0, `source_type`→"manual", `status`→"Not started"
on read. Python `CourseResponse` defaults (course.py:27-44) do the
same for missing attrs, BUT a stored NULL `total_exams` in Python
serializes as `null`?? — Pydantic `int = 0` field with from_attributes:
value None → validation error (int_type) → 500 on GET. Rust shows 0.
Stored NULLs shouldn't occur via the API (inserts always bind values),
only via manual DB edits / legacy rows. Compat nit; Rust more forgiving.

### N-10. `create_task` missing-`user_id` body shape
`crates/api/src/lib.rs:398-403` — serde failure → single
`value_error` on field `"user_id"` with serde's message. Accepted
single-field carve-out covers shape; message text differs from
Pydantic `missing` (which for tasks/projects the task says is now
exact only for course-title / project-user_id paths — project
`parse_project` lib.rs:246-259 does use `ErrorBody::missing` ✔, task
create does not). If exactness is wanted for tasks too, mirror
`parse_project`. Not flagged higher because task says accepted.

### N-11. Unused `delete` import, redundant closures, `map_unwrap_or` — clippy
Listed under Verification. `cargo clippy --fix` territory. The
repeated `field_errors` extraction block (api lib.rs:405-418,
476-489, 550-563) is triplicated — extract a helper while fixing.

---

## Checked and OK (no divergence found)

- **Status codes / bodies (golden-covered):** reminder HH:MM→HH:MM:SS,
  full preserved, `9:00:00`/`25:00:00`/empty/garbage/`abc` → 422
  `time_parsing` with exact golden loc/type/input (reason strings for
  the golden set match: `invalid character in hour`,
  `hour value is outside expected range of 0-23`, `input is too short`).
  `ErrorBody::missing` (error.rs:48-57) field order
  type/loc/msg/input matches golden JSON ✔ (JSON object order
  irrelevant to clients, but matches anyway).
  Course PUT `{}`/no-title → 422 missing title with input echo ✔;
  title `""` accepted ✔ (no min-length — validators correctly removed,
  `Validate` derive present but no `#[validate]` attrs = no-op ✔);
  PUT missing id → 404 after body validation ✔ (matches FastAPI:
  body validated before handler; note Rust checks title-missing
  BEFORE owner resolution/404, Python validates body before
  `_course_or_404` too ✔). PUT echoes stored 99/99 + progress 0.0 ✔
  (accepted behaviour, golden-verified). GET derived 2/1/50.0 ✔
  (api_compat `course_derived_counters_and_owner_scoping`).
  Project POST missing user_id → 422 missing exact body ✔
  (phase3b_projects.rs:92-105 asserts loc+type; msg/input not asserted
  but code path is the shared `missing()` helper). Project PUT
  full-replace resets ✔. Project-task PUT partial ✔. Delete `{ok:true}`
  ✔ everywhere. 404 strings: "Task not found", "Reminder not found",
  "Course not found", "Project not found", "Project task not found" ✔.
- **Owner scoping (SQL):** all course queries bind `user_id = ?`
  (list/get/get_stored/update/delete/sync-status counters/resources/
  gap_history) ✔; `attach_progress` counts by `course_id` only —
  matches Python `_attach_progress` (courses.py:33-65) which also
  doesn't owner-filter assignments (assignments have no user_id;
  course_id is owner-checked via the course row) ✔. `sync_status`
  counts: sources unfiltered-by-enabled ✔ (Python counts all sources,
  course_derivation.py:586), documents `status != 'deleted'` ✔,
  course_tags `name LIKE 'course:%'` ✔ (SQLite LIKE is case-insensitive
  for ASCII — Python SQLAlchemy `.like()` on SQLite also ASCII-ci;
  prefix is a bound literal here not user input, no wildcard-escape
  concern; note Python uses configurable `COURSE_TAG_PREFIX` env,
  Rust hardcodes `course:` — diverges only if env overridden, NIT
  folded into I-6-ish; see N-12 below), course_folders ✔.
  `list_resources`: enabled=1 ✔, `source_id IS NOT NULL` ✔,
  classroom `classroom_url IS NOT NULL` + ORDER BY title ✔,
  sources ORDER BY name ✔ (both use binary collation; Rust passes
  through — title/name ordering with non-ASCII could differ between
  SQLite and Python-side sort, but both sort in SQLite here ✔).
  `gap_history` owner+scope+course filter ✔, ASC ✔.
  Projects/tasks/reminders unscoped ✔ matching Python (no owner
  filter in routers/projects.py, tasks.py) — deliberate parity.
- **Unwrap/expect/panic in production code:** NONE on request paths.
  Only: static CORS origin `.parse().expect()` (api lib.rs:127-128,
  literals, cannot fail; clippy wants `# Panics` doc), shutdown-signal
  `.expect()` (lib.rs:642,647, standard axum idiom), tests (acceptable).
  Two latent index risks, both safe by construction: productivity
  `raw.as_bytes()[2]` guarded by len==5/8 check (lib.rs:34-35) ✔;
  academics `&s[..10]`/`&s[11..]` (lib.rs:461) — `s` is a DB TEXT
  value; slicing at byte 10/11 panics if byte 10/11 is not a char
  boundary (e.g. multibyte char straddling). `synced_at` is a
  DATETIME column written by Python as ASCII digits — safe in
  practice; a hostile/corrupt row could panic the handler (500 via
  catch? Axum would panic the connection task). Worth a
  `get(10..11)` guard — call it NIT-13. Similarly `time_error_reason`
  string slicing none (split-based) ✔.
- **Full-replace vs partial:** project PUT = full `model_dump()` ✔
  (omitted → defaults, user_id overwritten from body — Python
  projects.py:36-37 setattr all incl. user_id ✔ Rust lib.rs:163-171 ✔);
  course PUT = `exclude_unset` + user_id popped ✔ (courses.py:152-154);
  task/reminder/project-task PUT = exclude_unset via present-keys ✔.
  Edge: Rust `present_keys` includes unknown keys; serde ignores
  unknown fields by default — Python Pydantic also ignores extras
  by default ✔. Explicit-null handling see I-3.
- **Course delete cascade:** transactional, deletes gap analysis +
  history + course ✔ (better than Python's multi-commit, same end state).
- **Project delete orphans:** ✔ accepted parity, test pins count=2.
- **501 subroutes:** documents/content/gaps/analyze/resync/sync-kb →
  explicit 501 with pointer ✔ (api_compat + phase3b_academics pin all six);
  literals registered before `{id}` ✔ (router lib.rs:142-159,161).
  Note: Python `/courses/{id}` GET with id=`sync-status` would 422
  (int parse) — Rust routes literal first ✔ correct per Python's
  registration order comment (courses.py:78).
- **Trailing slash:** Rust registers both `/api/courses` and
  `/api/courses/` (lib.rs:154-155); Python `@router.get("/")` mounted
  at prefix `/api/courses` serves `/api/courses/` and FastAPI
  redirect-slashes `/api/courses` → `/api/courses/` (307). Rust serves
  both 200 directly — frontend works; a 307-vs-200 difference is
  invisible to fetch (follows redirects). NIT, not flagged above.
- **Tests pin claims?** phase3b_fixes (13): every golden reminder/course-PUT
  case is pinned with status + (mostly) body fields; gaps: email/google
  branches (I-4), progress boundary (N-3), fractional times (I-2),
  null-coercions (I-3), `msg`/`ctx.error` exact text for time_parsing
  (asserts loc/type/input only — code sets msg from same reason string,
  low risk), course POST stored-echo (in api_compat? create asserts
  derived-on-GET; POST-echo pinned indirectly; accepted behaviour).
  phase3b_academics (7): pins empty sync-status exactly, counts+
  last_sync happy path, default-cards[0] only (I-1), resources happy
  path incl. dominant pdf, gaps 404/empty/ordering, 501 set. Gaps:
  NULL doc_type/tie (I-5), malformed errors_json/synced_at variants (I-6),
  google token branches (I-4), doc_type fallback "folder" when source
  has no docs (lib.rs:533 — untested; a source with zero docs:
  Python `dominant_types.get(...) or "folder"` ✔ same, just unpinned).
  phase3b_projects (6): pins create+missing-user (loc+type), full-replace
  defaults, task CRUD+partial, summary+batch happy paths, orphan
  delete, literal-route. Gaps: summary deadline_status branches
  (Overdue/Completed/"7 Days to go"/"N Days to go" — only "No deadline"
  pinned; golden has all branches but Rust tests don't replicate with
  dates), project PUT name-missing → 422 missing (code path shared),
  GET project by id doesn't exist in Python either ✔ (no route —
  Rust correctly has no GET /{id}), list_project_tasks for missing
  project → 200 [] ✔ matches Python (no 404 there; untested).
- **Cargo.toml / workspace:** members include projects ✔;
  `crates/api/Cargo.toml` deps complete (cortex-projects added ✔);
  no dependency on `validator` misuse; `description` in
  workspace.package unused because each crate sets its own (clippy
  manifest warning, harmless).

### N-12. Hardcoded `course:` prefix vs `COURSE_TAG_PREFIX` env
`crates/academics/src/lib.rs:424` vs config.py:31 + course_derivation.py:559.
Diverges only under a non-default env. Fold into I-6 fix or document.

### N-13. Possible panic on non-ASCII `synced_at` slice
`crates/academics/src/lib.rs:458-463` — `&s[..10]`, `&s[11..]` panic on
non-char-boundary. Guard with `s.get(..10)`/`get(11..)`. Practical risk
near-zero (DATETIME column), hence NIT.

---

## Summary table

| ID | Severity | Where | One-liner |
|----|----------|-------|-----------|
| I-1 | IMPORTANT | academics lib.rs:561 | github default card `link/link` vs Python `code/code`; test misses it |
| I-2 | IMPORTANT | productivity lib.rs:29-71 | fractional/tz/numeric times Python accepts are 422'd; some reason strings wrong |
| I-3 | IMPORTANT | academics lib.rs:240-244,304-325; productivity lib.rs:290-291,407,416-422; projects lib.rs:131-134,232 | present-null on non-nullable fields coerced to defaults/"" instead of 422 |
| I-4 | IMPORTANT | academics lib.rs:476-484; config.rs:68-76 | google connected/email branches correct but entirely untested |
| I-5 | IMPORTANT | academics lib.rs:504-517 | dominant doc_type: NULL→"md" not merged into tally; tie-break unspecified vs Counter |
| I-6 | IMPORTANT | academics lib.rs:451-471 | last_sync NULL→0 vs Python null; malformed errors_json forgiven vs Python 500 |
| N-1..N-13 | NIT | various | trim-vs-truthy, VERSION env, rounding ties-even, dead validate_title, N+1 summaries, slice panic guard, hardcoded prefix, etc. |

No BLOCKERs. Verification: cargo test 33/33 ✔ (re-run by reviewer);
clippy 0 errors / 47 distinct warnings (see Verification).
