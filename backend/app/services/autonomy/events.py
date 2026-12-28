"""Phase 9 P9-D: event-driven automation inbox (PHASE9 §2.6).

Events are detected by **scanning state** on every scheduler tick, not by hooks
into write routes (latency up to one tick, risk R5). Each detected condition is
inserted into ``automation_events`` with a deterministic ``dedupe_key`` that is
unique per user: a conflicting insert means the event was already seen, so a
replay is a no-op (A-14 rule 5 ``INSERT ... ON CONFLICT DO NOTHING`` + rowcount,
the same shape as ``services/kb/intel_state.add_state_if_absent``).

The six events and their dedupe keys (PHASE9 §2.6):

======================================  ======================================
event_type                              dedupe_key
======================================  ======================================
``deadline_approaching``                ``deadline:<type>:<id>:<due_date>``
``task_overdue``                        ``overdue:<task_id>:<due_date>``
``academic_record_added``               ``record:<type>:<id>``
``assessment_completed``                ``assessment:<type>:<id>``
``study_plan_changed``                  ``plan:<type>:<id>:<updated_at>``
``weekly_review_due``                   ``weekly:<iso_week>``
======================================  ======================================

Note on ``assessment`` and ``plan``: §2.6 writes them as ``assessment:<id>``
and ``plan:<id>:<updated_at>``, but each event draws from independent tables
whose autoincrement ids restart at 1 (practice/mock/exam results; roadmap and
study plan). With the unique ``(user_id, dedupe_key)`` constraint, the bare
form would silently drop the second source's event whenever their ids match
(e.g. the first practice interaction and the first mock attempt both have id
1). The source type is therefore part of the key — a contract note recorded in
the P9-D log; replay is still a no-op because the key stays deterministic per
source row.

Scan cursors are stored in the same table as ``scan_cursor`` rows (``event_type
= 'scan_cursor'``, ``status = 'done'``) with no action: they are never
dispatched and never match a rule. The first scan establishes each cursor at
the current state, so historical rows are not replayed as new records.

Dispatch matches enabled rules for the event type: an ``automation_rules`` row
whose scope is ``event:<type>`` or ``workflow:<key>`` (``EVENT_WORKFLOWS`` maps
an event type to its workflow). A dispatch creates one queued event-triggered
run (``trigger='event'``) through ``runs.create_run`` — the only writer of
``workflow_runs`` (A-13). A failing dispatch records ``attempts`` and
``next_attempt_at`` using ``executor.event_retry_delay_seconds`` (1, 5 and 30
minutes); after three attempts the event is ``dead`` (last error kept, visible
in the Automation Centre). Only a manual ``manual_retry`` (alias
``retry_event``) re-arms a dead letter.

Disabling the rule stops new dispatches (the dispatch unit re-checks enabled
rules under its write lock) and cancels the queued event-triggered runs of that
workflow through the P9-C ``runs`` public controls (A-21: ``runs.cancel_queued``
for queued runs, ``runs.cancel`` for running runs; no status write lives here,
A-13). ``done`` and ``dead`` event rows are left as history.

Frozen public API for P9-F: ``manual_retry(db, user_id, event_id) ->
AutomationEvent`` (alias ``retry_event``; resets a dead/failed event to ``new``
and audits the owner action), ``list_events(db, user_id, *, status=None, ...)``
(scan cursors excluded by default) and ``SCAN_CURSOR_EVENT_TYPE``.

Privacy (§2.12): ``payload_json`` holds ids and dates only — never titles, note
bodies, prompt text or grades. ``last_error`` is bounded to the exception type
and message.
"""

from __future__ import annotations

import json
import time as _time
from datetime import date, datetime, timedelta, timezone
from typing import Any, Callable, Iterable, Mapping

from sqlalchemy import func, or_, update
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.config import settings
from app.models import (
    Assignment,
    Course,
    Exam,
    Grade,
    LearningPlan,
    MockTestAttempt,
    PracticeInteraction,
    QuizAttempt,
    Reflection,
    Roadmap,
    StudyPlan,
    Task,
    User,
)
from app.models.kb.autonomy import AutomationEvent, AutomationRule, WorkflowRun
from app.services.autonomy import audit, executor, runs
from app.services.kb.day_window import owner_zone

# ---------------------------------------------------------------------------
# Closed event list, workflow mapping and constants (PHASE9 §2.6)
# ---------------------------------------------------------------------------

#: The six events of §2.6, in detection order.
EVENT_TYPES: tuple[str, ...] = (
    "deadline_approaching",
    "task_overdue",
    "academic_record_added",
    "assessment_completed",
    "study_plan_changed",
    "weekly_review_due",
)

#: Event type -> the workflow that handles it. Dispatch matches an enabled
#: ``event:<type>`` rule or an enabled ``workflow:<key>`` rule for this key.
EVENT_WORKFLOWS: dict[str, str] = {
    "deadline_approaching": "daily_startup",
    "task_overdue": "missed_task_recovery",
    "academic_record_added": "daily_startup",
    "assessment_completed": "adaptive_study_planning",
    "study_plan_changed": "adaptive_study_planning",
    "weekly_review_due": "weekly_review",
}

#: ``event_type`` of a scan cursor row stored in ``automation_events``.
SCAN_CURSOR_EVENT_TYPE = "scan_cursor"
SCAN_CURSOR_PREFIX = "scan_cursor:"

#: ``deadline_approaching`` window in days (default 3). A rule's
#: ``limits_json["deadline_window_days"]`` may narrow or widen it.
DEFAULT_DEADLINE_WINDOW_DAYS = 3
DEADLINE_WINDOW_LIMIT_KEY = "deadline_window_days"

#: ``weekly_review_due`` is emitted on Sunday (owner's zone) when no reflection
#: row was created in the last 6 days.
WEEKLY_REVIEW_LOOKBACK_DAYS = 6

#: A task in one of these statuses is done (matches ``tools/tasks.py``).
DONE_TASK_STATUSES: tuple[str, ...] = ("Completed", "Done")
COMPLETED_STATUS = "Completed"

#: Task reschedule proposal horizon used when a ``task_overdue`` event
#: dispatches the Missed Task Recovery workflow: the L2 step still needs the
#: owner's approval and executes the stored inputs only (A-3).
TASK_OVERDUE_RESCHEDULE_DAYS = 1

#: Bound on ``automation_events.last_error`` (no unbounded text in the UI).
MAX_LAST_ERROR_CHARS = 500

#: Short locked-DB retries (watcher.py:55 style: 3 attempts, 0.8 s doubling).
RETRY_ATTEMPTS = 3
RETRY_BASE_DELAY = 0.8

#: Scan cursor names (each is stored under ``scan_cursor:<name>``).
CURSOR_RECORD_ASSIGNMENT = "record:assignment"
CURSOR_RECORD_GRADE = "record:grade"
CURSOR_ASSESSMENT_PRACTICE = "assessment:practice"
CURSOR_ASSESSMENT_MOCK = "assessment:mock"
CURSOR_ASSESSMENT_EXAM = "assessment:exam"
CURSOR_PLAN_STUDY_PLAN = "plan:study_plan"
CURSOR_PLAN_ROADMAP = "plan:roadmap"


# ---------------------------------------------------------------------------
# Small helpers
# ---------------------------------------------------------------------------


def utcnow() -> datetime:
    """Naive UTC now, matching the rest of the backend."""
    return audit.utcnow()


def _naive_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value
    return value.astimezone(timezone.utc).replace(tzinfo=None)


def _json(value: Any) -> str | None:
    if value is None:
        return None
    return json.dumps(value, sort_keys=True, default=str, ensure_ascii=False)


def _json_loads(raw: Any) -> Any:
    if not isinstance(raw, str):
        return raw
    try:
        return json.loads(raw)
    except (ValueError, TypeError):
        return None


def _is_locked(exc: OperationalError) -> bool:
    return "database is locked" in f"{exc} {getattr(exc, 'orig', '')}".lower()


def _retry_locked(
    db: Session,
    fn: Callable[[], Any],
    attempts: int = RETRY_ATTEMPTS,
    base_delay: float = RETRY_BASE_DELAY,
) -> Any:
    """Run ``fn`` retrying on SQLite ``database is locked`` only (watcher.py:55 style).

    A failed flush leaves the session in pending-rollback; roll it back before
    the retry. The units here are idempotent (``DO NOTHING`` inserts or a whole
    claimed dispatch unit), so retrying is safe (A-14).
    """
    delay = base_delay
    for attempt in range(1, attempts + 1):
        try:
            return fn()
        except OperationalError as exc:
            if not _is_locked(exc) or attempt == attempts:
                raise
            try:
                db.rollback()
            except Exception:  # noqa: BLE001 - best effort cleanup before retry
                pass
            _time.sleep(delay)
            delay *= 2


def _write_unit(db: Session, fn: Callable[[], Any]) -> Any:
    """Run ``fn`` as one short ``BEGIN IMMEDIATE`` write unit, retried on lock.

    Commits once when this call opened the transaction; rolls back on any error.
    When the caller already owns a transaction the caller commits/rolls back:
    this joins that unit without committing, rolling back or retrying, and an
    error propagates so the owner decides (F5).
    """

    def attempt() -> Any:
        started = audit.begin_immediate(db)
        try:
            value = fn()
            if started:
                db.commit()
            return value
        except Exception:
            if started:
                db.rollback()
            raise

    if audit._in_transaction(db):
        return attempt()
    return _retry_locked(db, attempt)


def owner_local_now(now: datetime) -> datetime:
    """``now`` (naive UTC or aware) in the owner's zone (``CALENDAR_TIMEZONE``)."""
    value = _naive_utc(now).replace(tzinfo=timezone.utc)
    return value.astimezone(owner_zone())


def owner_local_day(now: datetime) -> date:
    """The owner's local calendar day of a UTC instant."""
    return owner_local_now(now).date()


def _iso_date(value: date | None) -> str | None:
    return value.isoformat() if value is not None else None


def _iso_dt(value: datetime | None) -> str | None:
    return value.isoformat() if value is not None else None


def _parse_dt(value: Any) -> datetime | None:
    if value is None:
        return None
    if isinstance(value, datetime):
        return _naive_utc(value)
    try:
        parsed = datetime.fromisoformat(str(value))
    except (ValueError, TypeError):
        return None
    return _naive_utc(parsed)


def _user_exists(db: Session, user_id: int) -> bool:
    return db.query(User.id).filter(User.id == user_id).first() is not None


def _course_ids(db: Session, user_id: int) -> list[int]:
    return [int(cid) for (cid,) in db.query(Course.id).filter(Course.user_id == user_id).all()]


# ---------------------------------------------------------------------------
# Scan cursors (scan_cursor rows with no action)
# ---------------------------------------------------------------------------


def _cursor_dedupe_key(name: str) -> str:
    return f"{SCAN_CURSOR_PREFIX}{name}"


def get_cursor(db: Session, user_id: int, name: str) -> Any | None:
    """Current cursor value for ``name``, or None when no scan ran yet."""
    row = (
        db.query(AutomationEvent)
        .filter(
            AutomationEvent.user_id == user_id,
            AutomationEvent.dedupe_key == _cursor_dedupe_key(name),
        )
        .populate_existing()
        .first()
    )
    if row is None:
        return None
    payload = _json_loads(row.payload_json)
    if isinstance(payload, Mapping) and "cursor" in payload:
        return payload["cursor"]
    return None


def _set_cursor(db: Session, user_id: int, name: str, cursor: Any, now: datetime) -> None:
    """Upsert a scan cursor row (put_state pattern: INSERT .. ON CONFLICT UPDATE)."""
    source_id = int(cursor) if isinstance(cursor, int) and not isinstance(cursor, bool) else None
    values = {
        "event_type": SCAN_CURSOR_EVENT_TYPE,
        "source_type": name,
        "source_id": source_id,
        "payload_json": _json({"cursor": cursor}),
        "status": "done",
        "attempts": 0,
        "next_attempt_at": None,
        "last_error": None,
    }
    stmt = (
        sqlite_insert(AutomationEvent)
        .values(
            user_id=user_id,
            dedupe_key=_cursor_dedupe_key(name),
            created_at=now,
            **values,
        )
        .on_conflict_do_update(index_elements=["user_id", "dedupe_key"], set_=values)
    )
    db.execute(stmt)


# ---------------------------------------------------------------------------
# Event insert (dedupe: unique (user_id, dedupe_key), DO NOTHING + rowcount)
# ---------------------------------------------------------------------------


def emit_event(
    db: Session,
    *,
    user_id: int,
    event_type: str,
    source_type: str | None,
    source_id: int | None,
    dedupe_key: str,
    payload: Mapping[str, Any] | None = None,
    now: datetime | None = None,
) -> bool:
    """Insert one event unless ``(user_id, dedupe_key)`` already exists.

    Returns True when this call inserted the row, False on a duplicate (replay
    is a no-op). Never commits; the caller's unit does.
    """
    now = _naive_utc(now or utcnow())
    if event_type == SCAN_CURSOR_EVENT_TYPE:
        raise ValueError("scan_cursor rows are written through the cursor helpers")
    stmt = (
        sqlite_insert(AutomationEvent)
        .values(
            user_id=user_id,
            event_type=event_type,
            source_type=source_type,
            source_id=source_id,
            dedupe_key=dedupe_key,
            payload_json=_json(dict(payload)) if payload is not None else None,
            status="new",
            attempts=0,
            next_attempt_at=None,
            last_error=None,
            created_at=now,
        )
        .on_conflict_do_nothing(index_elements=["user_id", "dedupe_key"])
    )
    result = db.execute(stmt)
    return int(result.rowcount or 0) == 1


# ---------------------------------------------------------------------------
# Detection scans (run inside one write unit per user)
# ---------------------------------------------------------------------------


def _deadline_window_days(db: Session, user_id: int, event_type: str = "deadline_approaching") -> int:
    """Window for ``deadline_approaching``: rule limit override or default 3 days."""
    row = (
        db.query(AutomationRule)
        .filter(AutomationRule.user_id == user_id, AutomationRule.scope == f"event:{event_type}")
        .first()
    )
    limits = _json_loads(row.limits_json) if row is not None and row.limits_json else None
    if isinstance(limits, Mapping):
        for key in (DEADLINE_WINDOW_LIMIT_KEY, "window_days"):
            value = limits.get(key)
            if isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= 60:
                return int(value)
    configured = getattr(settings, "AUTOMATION_DEADLINE_WINDOW_DAYS", DEFAULT_DEADLINE_WINDOW_DAYS)
    try:
        configured_int = int(configured)
    except (TypeError, ValueError):
        configured_int = DEFAULT_DEADLINE_WINDOW_DAYS
    return configured_int if 0 <= configured_int <= 60 else DEFAULT_DEADLINE_WINDOW_DAYS


def _scan_deadlines(db: Session, user_id: int, now: datetime) -> list[dict]:
    """``deadline_approaching`` — open assignments and exams due within the window."""
    today = owner_local_day(now)
    window = _deadline_window_days(db, user_id)
    horizon = today + timedelta(days=window)
    found: list[dict] = []
    course_ids = _course_ids(db, user_id)
    if not course_ids:
        return found
    assignments = (
        db.query(Assignment)
        .filter(
            Assignment.course_id.in_(course_ids),
            Assignment.due_date >= today,
            Assignment.due_date <= horizon,
            or_(Assignment.status.is_(None), Assignment.status != COMPLETED_STATUS),
        )
        .order_by(Assignment.due_date.asc(), Assignment.id.asc())
        .all()
    )
    for row in assignments:
        due = row.due_date.isoformat()
        found.append(
            {
                "event_type": "deadline_approaching",
                "source_type": "assignment",
                "source_id": int(row.id),
                "dedupe_key": f"deadline:assignment:{int(row.id)}:{due}",
                "payload": {
                    "type": "assignment",
                    "id": int(row.id),
                    "course_id": int(row.course_id) if row.course_id is not None else None,
                    "due_date": due,
                },
            }
        )
    exams = (
        db.query(Exam)
        .filter(
            Exam.course_id.in_(course_ids),
            Exam.date >= today,
            Exam.date <= horizon,
            or_(Exam.status.is_(None), Exam.status != COMPLETED_STATUS),
        )
        .order_by(Exam.date.asc(), Exam.id.asc())
        .all()
    )
    for row in exams:
        due = row.date.isoformat()
        found.append(
            {
                "event_type": "deadline_approaching",
                "source_type": "exam",
                "source_id": int(row.id),
                "dedupe_key": f"deadline:exam:{int(row.id)}:{due}",
                "payload": {
                    "type": "exam",
                    "id": int(row.id),
                    "course_id": int(row.course_id) if row.course_id is not None else None,
                    "due_date": due,
                },
            }
        )
    return found


def _scan_overdue_tasks(db: Session, user_id: int, now: datetime) -> list[dict]:
    """``task_overdue`` — tasks past due and not done."""
    today = owner_local_day(now)
    rows = (
        db.query(Task)
        .filter(
            Task.user_id == user_id,
            Task.due_date.isnot(None),
            Task.due_date < today,
            or_(Task.status.is_(None), ~Task.status.in_(DONE_TASK_STATUSES)),
        )
        .order_by(Task.due_date.asc(), Task.id.asc())
        .all()
    )
    found: list[dict] = []
    for row in rows:
        due = row.due_date.isoformat()
        found.append(
            {
                "event_type": "task_overdue",
                "source_type": "task",
                "source_id": int(row.id),
                "dedupe_key": f"overdue:{int(row.id)}:{due}",
                "payload": {"task_id": int(row.id), "due_date": due},
            }
        )
    return found


def _scan_academic_records(db: Session, user_id: int, now: datetime) -> tuple[list[dict], dict[str, Any]]:
    """``academic_record_added`` — assignment or grade rows created after the cursor.

    Assignment and Grade carry no creation timestamp, so the cursor is the
    highest id seen for the user's courses (ids are monotonic). The first scan
    establishes the cursor and emits nothing (no historical replay).
    """
    found: list[dict] = []
    cursors: dict[str, Any] = {}
    course_ids = _course_ids(db, user_id)
    if not course_ids:
        # Still persist baselines (0) so later rows are picked up by id.
        for name in (CURSOR_RECORD_ASSIGNMENT, CURSOR_RECORD_GRADE):
            current = get_cursor(db, user_id, name)
            if current is None:
                _set_cursor(db, user_id, name, 0, now)
                cursors[name] = 0
        return found, cursors

    # Assignments
    cursor = get_cursor(db, user_id, CURSOR_RECORD_ASSIGNMENT)
    max_id = int(
        db.query(func.max(Assignment.id))
        .filter(Assignment.course_id.in_(course_ids))
        .scalar()
        or 0
    )
    if cursor is None:
        _set_cursor(db, user_id, CURSOR_RECORD_ASSIGNMENT, max_id, now)
        cursors[CURSOR_RECORD_ASSIGNMENT] = max_id
    else:
        cursor_int = int(cursor)
        rows = (
            db.query(Assignment)
            .filter(Assignment.course_id.in_(course_ids), Assignment.id > cursor_int)
            .order_by(Assignment.id.asc())
            .all()
        )
        for row in rows:
            found.append(
                {
                    "event_type": "academic_record_added",
                    "source_type": "assignment",
                    "source_id": int(row.id),
                    "dedupe_key": f"record:assignment:{int(row.id)}",
                    "payload": {
                        "type": "assignment",
                        "id": int(row.id),
                        "course_id": int(row.course_id) if row.course_id is not None else None,
                        "due_date": _iso_date(row.due_date),
                    },
                }
            )
        new_cursor = max([cursor_int, max_id, *(int(r.id) for r in rows)])
        if new_cursor != cursor_int:
            _set_cursor(db, user_id, CURSOR_RECORD_ASSIGNMENT, new_cursor, now)
        cursors[CURSOR_RECORD_ASSIGNMENT] = new_cursor

    # Grades
    cursor = get_cursor(db, user_id, CURSOR_RECORD_GRADE)
    max_id = int(
        db.query(func.max(Grade.id))
        .filter(Grade.course_id.in_(course_ids))
        .scalar()
        or 0
    )
    if cursor is None:
        _set_cursor(db, user_id, CURSOR_RECORD_GRADE, max_id, now)
        cursors[CURSOR_RECORD_GRADE] = max_id
    else:
        cursor_int = int(cursor)
        rows = (
            db.query(Grade)
            .filter(Grade.course_id.in_(course_ids), Grade.id > cursor_int)
            .order_by(Grade.id.asc())
            .all()
        )
        for row in rows:
            found.append(
                {
                    "event_type": "academic_record_added",
                    "source_type": "grade",
                    "source_id": int(row.id),
                    "dedupe_key": f"record:grade:{int(row.id)}",
                    "payload": {
                        "type": "grade",
                        "id": int(row.id),
                        "course_id": int(row.course_id) if row.course_id is not None else None,
                        "date": _iso_date(row.date),
                    },
                }
            )
        new_cursor = max([cursor_int, max_id, *(int(r.id) for r in rows)])
        if new_cursor != cursor_int:
            _set_cursor(db, user_id, CURSOR_RECORD_GRADE, new_cursor, now)
        cursors[CURSOR_RECORD_GRADE] = new_cursor
    return found, cursors


def _timestamp_scan(
    db: Session,
    user_id: int,
    cursor_name: str,
    rows: list[Any],
    timestamp: Callable[[Any], datetime | None],
    build: Callable[[Any, datetime], dict | None],
    now: datetime,
) -> tuple[list[dict], Any]:
    """Timestamp-cursor scan: baseline on first run, then rows newer than cursor."""
    cursor_raw = get_cursor(db, user_id, cursor_name)
    cursor = _parse_dt(cursor_raw) if cursor_raw is not None else None
    latest = max((timestamp(row) for row in rows if timestamp(row) is not None), default=None)
    if cursor is None:
        baseline = latest or _naive_utc(now)
        _set_cursor(db, user_id, cursor_name, baseline.isoformat(), now)
        return [], baseline.isoformat()
    found: list[dict] = []
    max_seen = cursor
    for row in rows:
        ts = timestamp(row)
        if ts is None:
            continue
        if ts <= cursor:
            continue
        item = build(row, ts)
        if item is not None:
            found.append(item)
        if ts > max_seen:
            max_seen = ts
    if max_seen > cursor:
        _set_cursor(db, user_id, cursor_name, max_seen.isoformat(), now)
    return found, max_seen.isoformat()


def _scan_assessments(db: Session, user_id: int, now: datetime) -> tuple[list[dict], dict[str, Any]]:
    """``assessment_completed`` — practice, mock or exam result rows after the cursor.

    - practice: answered ``PracticeInteraction`` rows (``answered_at``)
    - mock: finished ``MockTestAttempt`` rows (``finished_at``)
    - exam: ``QuizAttempt`` result rows (``created_at``)

    The cursor is the latest completion timestamp per source; the dedupe key is
    ``assessment:<type>:<id>`` (source-scoped so the independent id sequences of
    the three tables cannot collide; see module docstring).
    """
    found: list[dict] = []
    cursors: dict[str, Any] = {}

    practice_rows = (
        db.query(PracticeInteraction)
        .filter(PracticeInteraction.user_id == user_id, PracticeInteraction.status == "answered")
        .order_by(PracticeInteraction.id.asc())
        .all()
    )

    def _practice_item(row: PracticeInteraction, ts: datetime) -> dict:
        return {
            "event_type": "assessment_completed",
            "source_type": "practice",
            "source_id": int(row.id),
            "dedupe_key": f"assessment:practice:{int(row.id)}",
            "payload": {
                "type": "practice",
                "id": int(row.id),
                "topic_id": int(row.topic_id) if row.topic_id is not None else None,
                "question_id": int(row.question_id) if row.question_id is not None else None,
                "answered_at": ts.isoformat(),
            },
        }

    items, cursor = _timestamp_scan(
        db,
        user_id,
        CURSOR_ASSESSMENT_PRACTICE,
        practice_rows,
        lambda row: _naive_utc(row.answered_at) if row.answered_at is not None else None,
        _practice_item,
        now,
    )
    found.extend(items)
    cursors[CURSOR_ASSESSMENT_PRACTICE] = cursor

    mock_rows = (
        db.query(MockTestAttempt)
        .filter(MockTestAttempt.user_id == user_id, MockTestAttempt.finished_at.isnot(None))
        .order_by(MockTestAttempt.id.asc())
        .all()
    )

    def _mock_item(row: MockTestAttempt, ts: datetime) -> dict:
        return {
            "event_type": "assessment_completed",
            "source_type": "mock",
            "source_id": int(row.id),
            "dedupe_key": f"assessment:mock:{int(row.id)}",
            "payload": {
                "type": "mock",
                "id": int(row.id),
                "mock_test_id": int(row.mock_test_id) if row.mock_test_id is not None else None,
                "finished_at": ts.isoformat(),
            },
        }

    items, cursor = _timestamp_scan(
        db,
        user_id,
        CURSOR_ASSESSMENT_MOCK,
        mock_rows,
        lambda row: _naive_utc(row.finished_at) if row.finished_at is not None else None,
        _mock_item,
        now,
    )
    found.extend(items)
    cursors[CURSOR_ASSESSMENT_MOCK] = cursor

    exam_rows = (
        db.query(QuizAttempt)
        .filter(QuizAttempt.user_id == user_id)
        .order_by(QuizAttempt.id.asc())
        .all()
    )

    def _exam_item(row: QuizAttempt, ts: datetime) -> dict:
        return {
            "event_type": "assessment_completed",
            "source_type": "exam",
            "source_id": int(row.id),
            "dedupe_key": f"assessment:exam:{int(row.id)}",
            "payload": {
                "type": "exam",
                "id": int(row.id),
                "quiz_id": int(row.quiz_id) if row.quiz_id is not None else None,
                "created_at": ts.isoformat(),
            },
        }

    items, cursor = _timestamp_scan(
        db,
        user_id,
        CURSOR_ASSESSMENT_EXAM,
        exam_rows,
        lambda row: _naive_utc(row.created_at) if row.created_at is not None else None,
        _exam_item,
        now,
    )
    found.extend(items)
    cursors[CURSOR_ASSESSMENT_EXAM] = cursor
    return found, cursors


def _scan_plans(db: Session, user_id: int, now: datetime) -> tuple[list[dict], dict[str, Any]]:
    """``study_plan_changed`` — roadmap or study plan updated after the cursor.

    ``StudyPlan`` carries ``updated_at``. ``Roadmap`` is versioned (each change
    inserts a new row) and has no ``updated_at`` column, so its ``created_at``
    is the change instant. The dedupe key is the frozen
    ``plan:<id>:<updated_at>`` of §2.6.
    """
    found: list[dict] = []
    cursors: dict[str, Any] = {}

    study_rows = (
        db.query(StudyPlan)
        .filter(StudyPlan.user_id == user_id, StudyPlan.updated_at.isnot(None))
        .order_by(StudyPlan.id.asc())
        .all()
    )

    def _study_item(row: StudyPlan, ts: datetime) -> dict:
        return {
            "event_type": "study_plan_changed",
            "source_type": "study_plan",
            "source_id": int(row.id),
            "dedupe_key": f"plan:study_plan:{int(row.id)}:{ts.isoformat()}",
            "payload": {
                "type": "study_plan",
                "id": int(row.id),
                "updated_at": ts.isoformat(),
            },
        }

    items, cursor = _timestamp_scan(
        db,
        user_id,
        CURSOR_PLAN_STUDY_PLAN,
        study_rows,
        lambda row: _naive_utc(row.updated_at) if row.updated_at is not None else None,
        _study_item,
        now,
    )
    found.extend(items)
    cursors[CURSOR_PLAN_STUDY_PLAN] = cursor

    roadmap_rows = (
        db.query(Roadmap)
        .filter(Roadmap.user_id == user_id)
        .order_by(Roadmap.id.asc())
        .all()
    )

    def _roadmap_item(row: Roadmap, ts: datetime) -> dict:
        return {
            "event_type": "study_plan_changed",
            "source_type": "roadmap",
            "source_id": int(row.id),
            "dedupe_key": f"plan:roadmap:{int(row.id)}:{ts.isoformat()}",
            "payload": {
                "type": "roadmap",
                "id": int(row.id),
                "subject_id": int(row.subject_id) if row.subject_id is not None else None,
                "updated_at": ts.isoformat(),
            },
        }

    items, cursor = _timestamp_scan(
        db,
        user_id,
        CURSOR_PLAN_ROADMAP,
        roadmap_rows,
        lambda row: _naive_utc(row.created_at) if row.created_at is not None else None,
        _roadmap_item,
        now,
    )
    found.extend(items)
    cursors[CURSOR_PLAN_ROADMAP] = cursor
    return found, cursors


def _scan_weekly_review(db: Session, user_id: int, now: datetime) -> list[dict]:
    """``weekly_review_due`` — Sunday in the owner's zone and no review in 6 days."""
    local_now = owner_local_now(now)
    if local_now.weekday() != 6:  # Sunday
        return []
    local_date = local_now.date()
    iso = local_date.isocalendar()
    iso_week = f"{iso.year}-W{iso.week:02d}"
    monday = local_date - timedelta(days=local_date.weekday())
    cutoff = _naive_utc(now) - timedelta(days=WEEKLY_REVIEW_LOOKBACK_DAYS)
    recent = (
        db.query(Reflection.id)
        .filter(
            Reflection.user_id == user_id,
            or_(
                Reflection.created_at >= cutoff,
                Reflection.week_start == monday,
            ),
        )
        .first()
    )
    if recent is not None:
        return []
    return [
        {
            "event_type": "weekly_review_due",
            "source_type": "weekly_review",
            "source_id": None,
            "dedupe_key": f"weekly:{iso_week}",
            "payload": {
                "iso_week": iso_week,
                "week_start": monday.isoformat(),
                "date": local_date.isoformat(),
            },
        }
    ]


def _scan_in_transaction(db: Session, user_id: int, now: datetime) -> dict:
    if not _user_exists(db, user_id):
        return {"inserted": 0, "by_type": {}, "cursors": {}}
    candidates: list[dict] = []
    cursors: dict[str, Any] = {}
    for scan in (_scan_deadlines, _scan_overdue_tasks):
        candidates.extend(scan(db, user_id, now))
    records, record_cursors = _scan_academic_records(db, user_id, now)
    assessments, assessment_cursors = _scan_assessments(db, user_id, now)
    plans, plan_cursors = _scan_plans(db, user_id, now)
    candidates.extend(records)
    candidates.extend(assessments)
    candidates.extend(plans)
    candidates.extend(_scan_weekly_review(db, user_id, now))
    cursors.update(record_cursors)
    cursors.update(assessment_cursors)
    cursors.update(plan_cursors)

    by_type: dict[str, int] = {}
    inserted = 0
    for item in candidates:
        event_type = item["event_type"]
        by_type.setdefault(event_type, 0)
        written = emit_event(
            db,
            user_id=user_id,
            event_type=event_type,
            source_type=item.get("source_type"),
            source_id=item.get("source_id"),
            dedupe_key=item["dedupe_key"],
            payload=item.get("payload"),
            now=now,
        )
        if written:
            inserted += 1
            by_type[event_type] += 1
    return {"inserted": inserted, "by_type": by_type, "cursors": cursors}


def scan_events(db: Session, user_id: int, *, now: datetime | None = None) -> dict:
    """Scan all six event sources for ``user_id`` and insert deduped events.

    One short ``BEGIN IMMEDIATE`` unit, retried on ``database is locked`` only;
    a retry is safe because every insert is ``ON CONFLICT DO NOTHING``.
    Returns ``{inserted, by_type, cursors}``.
    """
    now = _naive_utc(now or utcnow())
    return _write_unit(db, lambda: _scan_in_transaction(db, user_id, now))


# ---------------------------------------------------------------------------
# Rules matching and dispatch plans
# ---------------------------------------------------------------------------


def rule_scopes_for_event(event_type: str) -> tuple[str, ...]:
    """Rule scopes that enable dispatching ``event_type``: its event and workflow."""
    wf = EVENT_WORKFLOWS.get(event_type)
    scopes = [f"event:{event_type}"]
    if wf is not None:
        scopes.append(f"workflow:{wf}")
    return tuple(scopes)


def matching_enabled_rules(db: Session, user_id: int, event_type: str) -> list[AutomationRule]:
    """Enabled rules for ``event_type`` (scope ``event:<type>`` or its workflow scope)."""
    scopes = rule_scopes_for_event(event_type)
    return (
        db.query(AutomationRule)
        .filter(
            AutomationRule.user_id == user_id,
            AutomationRule.enabled == True,  # noqa: E712
            AutomationRule.scope.in_(scopes),
        )
        .order_by(AutomationRule.id.asc())
        .all()
    )


def workflow_has_enabled_rule(db: Session, user_id: int, workflow_key: str) -> bool:
    """True when the workflow rule or any event rule mapped to it is enabled."""
    scopes = [f"workflow:{workflow_key}"]
    scopes.extend(
        f"event:{event_type}"
        for event_type, mapped in EVENT_WORKFLOWS.items()
        if mapped == workflow_key
    )
    return (
        db.query(AutomationRule.id)
        .filter(
            AutomationRule.user_id == user_id,
            AutomationRule.enabled == True,  # noqa: E712
            AutomationRule.scope.in_(scopes),
        )
        .first()
        is not None
    )


def _latest_learning_plan_id(db: Session, user_id: int) -> int | None:
    row = (
        db.query(LearningPlan.id)
        .filter(LearningPlan.user_id == user_id)
        .order_by(LearningPlan.id.desc())
        .first()
    )
    return int(row[0]) if row is not None else None


def build_dispatch_steps(db: Session, user_id: int, event: AutomationEvent, *, now: datetime) -> list[dict]:
    """Fixed registry-tool plan for the workflow an event dispatches (PHASE9 §2.7).

    Only frozen registry tools with validated inputs are used. Inputs come from
    the event payload (ids/dates only) or safe defaults; an unknown workflow or
    an unbuildable plan raises, which the dispatch unit records as a failure.
    """
    workflow_key = EVENT_WORKFLOWS.get(event.event_type)
    if workflow_key is None:
        raise LookupError(f"no workflow mapped to event type {event.event_type!r}")
    payload = _json_loads(event.payload_json) or {}
    if not isinstance(payload, Mapping):
        payload = {}
    today = owner_local_day(now)

    if workflow_key == "daily_startup":
        day = today.isoformat()
        return [
            {"tool": "context.bundle", "inputs": {}},
            {"tool": "recommendations.list", "inputs": {}},
            {"tool": "plan.propose_day", "inputs": {"date": day}},
            {"tool": "plan.apply_day", "inputs": {"date": day}},
        ]

    if workflow_key == "weekly_review":
        return [
            {"tool": "weekly.review", "inputs": {}},
            {"tool": "analytics.summary", "inputs": {}},
            {"tool": "weekly.draft_next", "inputs": {}},
        ]

    if workflow_key == "missed_task_recovery":
        steps: list[dict] = [
            {"tool": "tasks.overdue", "inputs": {}},
            {"tool": "study.rank_topics", "inputs": {}},
            {"tool": "tasks.propose_reschedule", "inputs": {}},
        ]
        task_id = payload.get("task_id")
        if isinstance(task_id, int) and not isinstance(task_id, bool) and task_id >= 1:
            target = today + timedelta(days=TASK_OVERDUE_RESCHEDULE_DAYS)
            steps.append(
                {
                    "tool": "tasks.reschedule",
                    "inputs": {"task_id": task_id, "due_date": target.isoformat()},
                }
            )
        return steps

    if workflow_key == "adaptive_study_planning":
        # assessment_completed re-plan is draft only (L1): no plan.accept_study
        # step is added, so a dispatched run can never apply a schedule itself.
        steps = [
            {"tool": "learner.states", "inputs": {}},
            {"tool": "study.rank_topics", "inputs": {}},
            {"tool": "revision.queue", "inputs": {}},
        ]
        plan_id = _latest_learning_plan_id(db, user_id)
        if plan_id is not None:
            steps.append({"tool": "plan.propose_study", "inputs": {"plan_id": plan_id}})
        return steps

    if workflow_key == "exam_preparation":
        subject_id = payload.get("subject_id")
        if not (isinstance(subject_id, int) and not isinstance(subject_id, bool) and subject_id >= 1):
            raise ValueError("exam_preparation dispatch needs a subject_id in the event payload")
        return [
            {"tool": "exam.readiness", "inputs": {"subject_id": subject_id}},
            {"tool": "exam.prep_draft", "inputs": {"subject_id": subject_id}},
            {"tool": "exam.materialize_tasks", "inputs": {"subject_id": subject_id}},
            {"tool": "exam.progress", "inputs": {"subject_id": subject_id}},
        ]

    raise LookupError(f"no dispatch plan for workflow {workflow_key!r}")


# ---------------------------------------------------------------------------
# Dispatch attempt unit (one event) with backoff, dead letter and idempotency
# ---------------------------------------------------------------------------


def _event_outcome_info(outcome: str, **extra: Any) -> dict:
    info = {"outcome": outcome}
    info.update(extra)
    return info


def _record_dispatch_failure(db: Session, user_id: int, event_id: int, now: datetime, exc: BaseException) -> dict:
    """Record one failed dispatch attempt: attempts, backoff, dead after three.

    Backoff schedule from ``executor.event_retry_delay_seconds``: attempts 1, 2
    and 3 set ``next_attempt_at`` +1, +5 and +30 minutes. After the third
    attempt the event is ``dead`` (next_attempt_at carries the final 30-minute
    value for history; dead rows are never auto-retried). ``last_error`` keeps
    the bounded error and stays visible in the Automation Centre.
    """
    error_text = f"{type(exc).__name__}: {exc}"[:MAX_LAST_ERROR_CHARS]

    def fn() -> dict:
        row = (
            db.query(AutomationEvent)
            .filter(AutomationEvent.id == event_id, AutomationEvent.user_id == user_id)
            .populate_existing()
            .first()
        )
        if row is None or row.event_type == SCAN_CURSOR_EVENT_TYPE:
            return _event_outcome_info("skipped")
        if row.status == "done":
            return _event_outcome_info("skipped")
        attempts = int(row.attempts or 0) + 1
        delay = executor.event_retry_delay_seconds(attempts)
        values: dict[str, Any] = {"attempts": attempts, "last_error": error_text}
        if delay is None or attempts >= executor.MAX_EVENT_RETRY_ATTEMPTS:
            values["status"] = "dead"
            values["next_attempt_at"] = (
                None if delay is None else now + timedelta(seconds=int(delay))
            )
        else:
            values["status"] = "failed"
            values["next_attempt_at"] = now + timedelta(seconds=int(delay))
        result = db.execute(
            update(AutomationEvent)
            .where(AutomationEvent.id == event_id, AutomationEvent.user_id == user_id)
            .values(**values)
            .execution_options(synchronize_session=False)
        )
        if int(result.rowcount or 0) != 1:
            return _event_outcome_info("skipped")
        return _event_outcome_info(
            values["status"],
            attempts=attempts,
            delay_seconds=delay,
            last_error=error_text,
        )

    return _write_unit(db, fn)


def _attempt_event_dispatch(db: Session, user_id: int, event_id: int, now: datetime) -> dict:
    """Try to dispatch one event: create one event-triggered run, or record failure.

    The claim (``new|failed -> processing``), the run creation and
    ``processing -> done`` are one short ``BEGIN IMMEDIATE`` unit; a failure
    rolls the whole unit back and then records the backoff/dead state in its
    own unit. Only ``OperationalError: database is locked`` is retried here.
    """
    now = _naive_utc(now)

    def attempt() -> dict:
        started = audit.begin_immediate(db)
        try:
            event = (
                db.query(AutomationEvent)
                .filter(AutomationEvent.id == event_id, AutomationEvent.user_id == user_id)
                .populate_existing()
                .first()
            )
            if event is None or event.event_type == SCAN_CURSOR_EVENT_TYPE:
                if started:
                    db.commit()
                return _event_outcome_info("skipped")
            if event.status not in ("new", "failed"):
                if started:
                    db.commit()
                return _event_outcome_info("skipped")
            if event.next_attempt_at is not None and _naive_utc(event.next_attempt_at) > now:
                if started:
                    db.commit()
                return _event_outcome_info("not_due")
            if not matching_enabled_rules(db, user_id, event.event_type):
                # No enabled rule: no new event dispatched. The event stays
                # `new` (history), and nothing is attempted or counted.
                if started:
                    db.commit()
                return _event_outcome_info("no_rule")

            claimed = db.execute(
                update(AutomationEvent)
                .where(
                    AutomationEvent.id == event_id,
                    AutomationEvent.user_id == user_id,
                    AutomationEvent.status.in_(("new", "failed")),
                )
                .values(status="processing")
                .execution_options(synchronize_session=False)
            )
            if int(claimed.rowcount or 0) != 1:
                if started:
                    db.commit()
                return _event_outcome_info("skipped")

            workflow_key = EVENT_WORKFLOWS[event.event_type]
            steps = build_dispatch_steps(db, user_id, event, now=now)
            payload = _json_loads(event.payload_json) or {}
            params: dict[str, Any] = {
                "event_id": int(event.id),
                "event_type": event.event_type,
                "dedupe_key": event.dedupe_key,
            }
            if isinstance(payload, Mapping):
                for key, value in payload.items():
                    if key not in params:
                        params[key] = value
            run = runs.create_run(
                db,
                user_id=user_id,
                workflow_key=workflow_key,
                steps=steps,
                trigger="event",
                params=params,
                now=now,
            )
            attempts = int(event.attempts or 0) + 1
            db.execute(
                update(AutomationEvent)
                .where(AutomationEvent.id == event_id, AutomationEvent.user_id == user_id)
                .values(status="done", attempts=attempts, next_attempt_at=None, last_error=None)
                .execution_options(synchronize_session=False)
            )
            if started:
                db.commit()
            return _event_outcome_info(
                "dispatched",
                run_id=int(run.id),
                workflow_key=workflow_key,
                attempts=attempts,
            )
        except Exception:
            if started:
                db.rollback()
            else:
                try:
                    db.rollback()
                except Exception:  # noqa: BLE001 - best effort cleanup
                    pass
            raise

    try:
        return _retry_locked(db, attempt)
    except Exception as exc:  # noqa: BLE001 - a failed dispatch is recorded, not raised
        try:
            return _record_dispatch_failure(db, user_id, event_id, now, exc)
        except Exception:  # noqa: BLE001 - failure bookkeeping must not kill the tick
            return _event_outcome_info("error", last_error=f"{type(exc).__name__}")


def _dispatch_selection(
    db: Session, user_id: int, *, statuses: tuple[str, ...], due_only: bool, now: datetime
) -> list[int]:
    query = db.query(AutomationEvent.id).filter(
        AutomationEvent.user_id == user_id,
        AutomationEvent.event_type != SCAN_CURSOR_EVENT_TYPE,
        AutomationEvent.status.in_(statuses),
    )
    if due_only:
        query = query.filter(
            or_(AutomationEvent.next_attempt_at.is_(None), AutomationEvent.next_attempt_at <= now)
        )
    rows = query.order_by(AutomationEvent.next_attempt_at.asc(), AutomationEvent.id.asc()).all()
    return [int(eid) for (eid,) in rows]


def _dispatch_many(db: Session, user_id: int, event_ids: Iterable[int], now: datetime) -> dict:
    summary: dict[str, Any] = {
        "attempted": 0,
        "dispatched": 0,
        "failed": 0,
        "dead": 0,
        "skipped": 0,
        "not_due": 0,
        "no_rule": 0,
        "run_ids": [],
    }
    for event_id in event_ids:
        info = _attempt_event_dispatch(db, user_id, int(event_id), now)
        outcome = info.get("outcome")
        if outcome == "dispatched":
            summary["attempted"] += 1
            summary["dispatched"] += 1
            summary["run_ids"].append(int(info["run_id"]))
        elif outcome == "failed":
            summary["attempted"] += 1
            summary["failed"] += 1
        elif outcome == "dead":
            summary["attempted"] += 1
            summary["dead"] += 1
        elif outcome == "not_due":
            summary["not_due"] += 1
        elif outcome == "no_rule":
            summary["no_rule"] += 1
        else:
            summary["skipped"] += 1
    return summary


def dispatch_new_events(db: Session, user_id: int, *, now: datetime | None = None) -> dict:
    """Dispatch every ``new`` event of ``user_id`` whose event type is enabled."""
    now = _naive_utc(now or utcnow())
    ids = _dispatch_selection(db, user_id, statuses=("new",), due_only=False, now=now)
    return _dispatch_many(db, user_id, ids, now)


def retry_due_events(db: Session, user_id: int, *, now: datetime | None = None) -> dict:
    """Retry ``failed`` events whose ``next_attempt_at`` has passed (the due retries)."""
    now = _naive_utc(now or utcnow())
    ids = _dispatch_selection(db, user_id, statuses=("failed",), due_only=True, now=now)
    return _dispatch_many(db, user_id, ids, now)


def dispatch_due_events(db: Session, user_id: int, *, now: datetime | None = None) -> dict:
    """Dispatch new events and run due retries in one call."""
    now = _naive_utc(now or utcnow())
    new_summary = dispatch_new_events(db, user_id, now=now)
    retry_summary = retry_due_events(db, user_id, now=now)
    merged = dict(new_summary)
    for key in ("attempted", "dispatched", "failed", "dead", "skipped", "not_due", "no_rule"):
        merged[key] = int(new_summary.get(key, 0)) + int(retry_summary.get(key, 0))
    merged["run_ids"] = list(new_summary.get("run_ids", [])) + list(retry_summary.get("run_ids", []))
    merged["retried"] = retry_summary["attempted"]
    return merged


# ---------------------------------------------------------------------------
# Manual retry of a dead letter (P9-F route -> this path)
# ---------------------------------------------------------------------------


def manual_retry(
    db: Session, user_id: int, event_id: int, *, now: datetime | None = None, dispatch: bool = False
) -> AutomationEvent:
    """Manual retry: re-arm a ``dead`` (or ``failed``) event for dispatch.

    Frozen P9-F public name (alias: ``retry_event``). Guarded conditional update
    (``status IN ('dead','failed')`` → ``new``), resets ``attempts`` to 0,
    clears the backoff and last error, and appends an ``owner_route`` audit row
    (ids and the event type only). With the default ``dispatch=False`` the row
    is ``new`` for the next scheduler tick to dispatch (the P9-F route
    contract); ``dispatch=True`` also attempts one dispatch immediately through
    the same unit, honouring the enabled-rule check. Raises ``LookupError``
    when the event does not exist for the user and ``ValueError`` when the row
    is a scan cursor or a status that is not retryable (``new``, ``done``,
    ``processing``).
    """
    now = _naive_utc(now or utcnow())

    def fn() -> None:
        event = (
            db.query(AutomationEvent)
            .filter(AutomationEvent.id == event_id, AutomationEvent.user_id == user_id)
            .populate_existing()
            .first()
        )
        if event is None:
            raise LookupError(f"automation event not found: {event_id}")
        if event.event_type == SCAN_CURSOR_EVENT_TYPE:
            raise ValueError("scan cursor rows cannot be retried")
        if event.status not in ("dead", "failed"):
            raise ValueError(f"event status {event.status!r} is not retryable")
        prior_status = str(event.status)
        event_type = str(event.event_type)
        dedupe_key = str(event.dedupe_key)
        result = db.execute(
            update(AutomationEvent)
            .where(
                AutomationEvent.id == event_id,
                AutomationEvent.user_id == user_id,
                AutomationEvent.status.in_(("dead", "failed")),
            )
            .values(status="new", attempts=0, next_attempt_at=None, last_error=None)
            .execution_options(synchronize_session=False)
        )
        if int(result.rowcount or 0) != 1:
            raise ValueError("event status changed before retry")
        audit.append(
            db,
            user_id=user_id,
            actor="owner_route",
            tool="event.retry",
            decision="allowed",
            outcome=None,
            refs={
                "event_id": int(event_id),
                "event_type": event_type,
                "dedupe_key": dedupe_key,
                "status_before": prior_status,
            },
            now=now,
        )

    _write_unit(db, fn)
    if dispatch:
        _attempt_event_dispatch(db, user_id, event_id, now)
    event = (
        db.query(AutomationEvent)
        .filter(AutomationEvent.id == event_id, AutomationEvent.user_id == user_id)
        .populate_existing()
        .first()
    )
    if event is None:
        raise LookupError(f"automation event not found: {event_id}")
    return event


#: Frozen P9-F contract name is ``manual_retry``; keep ``retry_event`` as an alias.
retry_event = manual_retry


# ---------------------------------------------------------------------------
# Cancellation of scheduled work when a rule is disabled
# ---------------------------------------------------------------------------


def _cancel_event_run(db: Session, user_id: int, run_id: int, now: datetime) -> str:
    """Cancel one event-triggered run through the P9-C ``runs`` public controls only.

    A-21: ``queued -> cancelled`` is a legal edge, so a queued run is cancelled
    directly with ``runs.cancel_queued`` — no claim, no executor, no lease, no
    step execution, and it works even while another active run holds the user's
    single slot. A running run uses ``runs.cancel`` (cooperative). A run left in
    the transient ``planning`` status (crash window) has no ``planning ->
    cancelled`` edge: it is walked ``planning -> running`` and then ``cancel``.
    Every status write is a ``runs`` conditional update (A-13).
    """
    run = runs.get_run(db, run_id, user_id=user_id)
    if run is None:
        return "not_found"
    if run.status == "queued":
        runs.cancel_queued(db, user_id, run_id, now=now)
        return "cancelled"
    if run.status == "running":
        runs.cancel(db, user_id, run_id, now=now)
        return "cancelled"
    if run.status == "planning":
        if not runs.transition(db, run_id, "running", expected_from=("planning",), user_id=user_id, now=now):
            return "not_cancelled"
        runs.cancel(db, user_id, run_id, now=now)
        return "cancelled"
    return f"status_{run.status}"


def cancel_disabled_event_runs(db: Session, user_id: int, *, now: datetime | None = None) -> dict:
    """Cancel queued event-triggered runs whose workflow has no enabled rule.

    Disabling the rule means no new events are dispatched (the dispatch unit
    re-checks enabled rules) and the queued runs of that workflow are cancelled.
    ``done`` and ``dead`` event rows are left untouched as history.
    """
    now = _naive_utc(now or utcnow())
    rows = (
        db.query(WorkflowRun.id, WorkflowRun.workflow_key)
        .filter(
            WorkflowRun.user_id == user_id,
            WorkflowRun.trigger == "event",
            WorkflowRun.status.in_(("queued", "planning")),
        )
        .order_by(WorkflowRun.id.asc())
        .all()
    )
    cancelled: list[int] = []
    skipped: list[dict] = []
    for run_id, workflow_key in rows:
        if workflow_has_enabled_rule(db, user_id, str(workflow_key)):
            continue
        outcome = _cancel_event_run(db, user_id, int(run_id), now)
        if outcome == "cancelled":
            cancelled.append(int(run_id))
        else:
            skipped.append({"run_id": int(run_id), "outcome": outcome})
    return {"cancelled": cancelled, "skipped": skipped}


# ---------------------------------------------------------------------------
# Read helper (event history; scan cursors are not events)
# ---------------------------------------------------------------------------


def list_events(
    db: Session,
    user_id: int,
    *,
    status: str | None = None,
    include_scan_cursors: bool = False,
    limit: int | None = None,
) -> list[AutomationEvent]:
    """Event history for ``user_id``, newest first; scan cursors excluded by default."""
    query = db.query(AutomationEvent).filter(AutomationEvent.user_id == user_id)
    if not include_scan_cursors:
        query = query.filter(AutomationEvent.event_type != SCAN_CURSOR_EVENT_TYPE)
    if status is not None:
        query = query.filter(AutomationEvent.status == status)
    query = query.order_by(AutomationEvent.created_at.desc(), AutomationEvent.id.desc())
    if limit is not None:
        query = query.limit(int(limit))
    return query.all()


__all__ = [
    "CURSOR_ASSESSMENT_EXAM",
    "CURSOR_ASSESSMENT_MOCK",
    "CURSOR_ASSESSMENT_PRACTICE",
    "CURSOR_PLAN_ROADMAP",
    "CURSOR_PLAN_STUDY_PLAN",
    "CURSOR_RECORD_ASSIGNMENT",
    "CURSOR_RECORD_GRADE",
    "DEADLINE_WINDOW_LIMIT_KEY",
    "DEFAULT_DEADLINE_WINDOW_DAYS",
    "DONE_TASK_STATUSES",
    "EVENT_TYPES",
    "EVENT_WORKFLOWS",
    "MAX_LAST_ERROR_CHARS",
    "SCAN_CURSOR_EVENT_TYPE",
    "SCAN_CURSOR_PREFIX",
    "TASK_OVERDUE_RESCHEDULE_DAYS",
    "WEEKLY_REVIEW_LOOKBACK_DAYS",
    "build_dispatch_steps",
    "cancel_disabled_event_runs",
    "dispatch_due_events",
    "dispatch_new_events",
    "emit_event",
    "get_cursor",
    "list_events",
    "manual_retry",
    "matching_enabled_rules",
    "owner_local_day",
    "owner_local_now",
    "retry_due_events",
    "retry_event",
    "rule_scopes_for_event",
    "scan_events",
    "workflow_has_enabled_rule",
]
