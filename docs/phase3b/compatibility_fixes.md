# Cortex — Phase 3b Compatibility Fixes (3b.0) + Review Fixes

## A. Reminder `time` validation (authorised divergence #1)

Python (`schemas/task.py:41` `Optional[datetime.time]`) via Pydantic:
- Accepts `HH:MM` (serializes `HH:MM:00`), `HH:MM:SS`, fractional `.ffffff`,
  `±HH:MM`/`Z` offsets, and numeric seconds-since-midnight (int/float → UTC).
- Rejects non-padded hour (`9:00:00`), hour >23, second >59, empty/garbage
  with `422 {"detail":[{"type":"time_parsing","loc":["body","time"],...}]}`.
- Missing/null → accepted (`time: null`).

Rust fix (TDD, `crates/api/tests/phase3b_fixes.rs` + `phase3b_review_fixes.rs`):
`parse_reminder_time` / `parse_reminder_time_value` in `crates/productivity`
mirror the Pydantic shapes and reason strings (verified by direct Pydantic
probe, scratch `probe_time.py`: 23 inputs). `ErrorBody::time_parsing` in
`crates/core/src/error.rs` emits the exact envelope. Preprocess-normalize on
raw JSON (`normalize_time_in_body`) so numeric forms survive serde.
RED evidence: 8/13 fix tests failed pre-fix (`9:00:00`→200, `abc`→200, no normalization).

Classification: **compatibility defect — FIXED, golden-verified.**

## B. Course PUT `{}` (authorised divergence #2)

Python `PUT` reuses `CourseCreate` (`routers/courses.py:141`); `title: str`
required → `{}` and no-title → `422 missing`; `title: ""` accepted (no
min-length); PUT echoes **stored** counters (no `_attach_progress` on writes —
golden: 99/99 stored vs GET-derived 1/2).

Rust fix: handler checks title presence/non-null before update →
`{"detail":[{"type":"missing","loc":["body","title"],"msg":"Field required","input":{...}}]}`;
`get_course_stored` used for POST/PUT echo and for update fallback reads
(pre-fix bug: update read derived values and overwrote stored counters).
Removed spurious `#[validate(length(min=1))]` on task/reminder/course titles
(Python accepts `""`).
RED evidence: 3/13 failed pre-fix (empty-object 200, derived echo).

Classification: **compatibility defect — FIXED, golden-verified.**
Side effect: `api_compat.rs` POST-counter assertion corrected 0→99 (Python parity, documented in-test).

## C. Review fixes (independent review `_review_code.md`: 0 BLOCKER, 6 IMPORTANT)

| ID | Finding | Fix |
|---|---|---|
| I-1 | github default card `link/link` vs Python `code/code` | Fixed + full 4-card assertion |
| I-2 | fractional/tz/numeric times rejected; wrong reasons | Full Pydantic time parser (above) |
| I-3 | present-null on non-nullable fields coerced to defaults with 200 | `reject_nulls` (422) on course/task/reminder/project/project-task creates + course PUT; update-partial nulls keep exclude_unset semantics (Python would 500 on NOT NULL writes — Rust forgives; documented residual) |
| I-4 | google connected branches untested | `google_connected_branches` test (configured+token, unconfigured+token) |
| I-5 | NULL doc_type not merged into md tally | Counter-merge before winner pick + tie test |
| I-6 | last_sync NULL→0 vs Python null; malformed errors_json forgiven | **Accepted residual** (documented): stored NULLs don't occur via API; forgiving `[]` preferred over Python 500. Common case pinned by tests |

Also fixed: progress ties-even rounding (N-3, 6.25→6.2), `from_hms_nano_opt`
(deprecation). Remaining NITs (VERSION env name, whitespace trim, N+1 summaries,
slice guard, hardcoded `course:` prefix, dead `validate_title`) recorded in
`deferred_work.md` — none affect golden-covered behaviour.

## Gate evidence
- Rust: `cargo test --workspace` **43/43 pass** (7 compat + 13 fixes + 7 academics + 6 projects + 10 review-fixes); build exit 0; `cargo fmt --check` exit 0; clippy 0 errors (pedantic warnings only, 77 lines incl. target summaries).
- Python (independent reviewer): **1,788 passed, 1 skipped, 6 deselected** — exact Phase 0 baseline; goldens independently re-executed **30/30 byte-identical** (md5 `2da89cfd…`).
- Frontend (reviewer): vitest **206/206 passed** (2 pre-existing unhandled errors noted).
- DB: real `student_os.db` md5 `d1a3404d…` unchanged throughout; all runs on disposable/copy DBs.
Detail: `test_evidence.md`, `_review_python.md`, `_review_code.md`.
