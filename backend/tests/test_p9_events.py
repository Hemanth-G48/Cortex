"""Phase 9 P9-D: events, scheduler tick and dead letters (PHASE9 §2.6, §3.4; Gate 4).

Focused tests only; the real ``backend/student_os.db`` is never opened. Each
test gets its own fresh SQLite file under pytest's ``tmp_path`` (TMPDIR is the
session scratch dir) with a clean schema, so scan baselines and seeded demo
rows cannot leak between tests.

Covered (brief TESTS + Gate 4):
- the six event types and their deterministic dedupe keys; replaying an event
  three times produces exactly one action;
- dedupe under concurrency (two threads, one row);
- disabled rule produces nothing; enabling either the event rule or the
  workflow rule dispatches;
- backoff schedule 1, 5 and 30 minutes; dead letter after three attempts and
  visible with the last error; manual retry re-arms and dispatches;
- scan-cursor rows carry no action (never dispatched, never an event);
- tick does not run under pytest until it is called (watcher thread skipped);
- approval expiry is conditional, audited as expired and never auto-approves
  (A-10);
- a prune writes an anchor first and ``verify_chain`` still passes (A-5);
- retention prunes action_audit 365 d, workflow runs/steps 180 d and terminal
  automation_events 90 d, keeping approvals and scan cursors;
- cancellation of scheduled work cancels queued runs and leaves done/dead
  history;
- the tick order of §2.6, the next-queued-run start rule and a full tick
  end-to-end;
- Gate 4 fuzz: 200 events replayed three times each produce 200 actions and 0
  duplicates.
"""

from __future__ import annotations

import json
import sys
import threading
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

import app.models  # noqa: F401 - registers every table on Base.metadata
from app.config import settings
from app.database import Base
from app.models import (
    Assignment,
    Course,
    Exam,
    Grade,
    KbSource,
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
from app.models.kb.autonomy import (
    ActionAudit,
    Approval,
    AuditChainAnchor,
    AutomationEvent,
    AutomationRule,
    WorkflowRun,
    WorkflowStep,
)
from app.services.autonomy import audit, events, executor, policy, registry, runs, scheduler
from app.services.kb import watcher as watcher_mod

#: Monday 2026-12-28 11:30 IST — a normal tick day.
NOW = datetime(2026, 12, 28, 6, 0)
#: Sunday 2026-12-27 11:30 IST (weekly review day).
SUNDAY = datetime(2026, 12, 27, 6, 0)
#: Saturday 2026-12-26 20:00 UTC == Sunday 2026-12-27 01:30 IST.
SUNDAY_IN_IST = datetime(2026, 12, 26, 20, 0)
TODAY = date(2026, 12, 28)
TEMPLATE = "e" * 64
CURSOR_NAMES = {
    events.CURSOR_RECORD_ASSIGNMENT,
    events.CURSOR_RECORD_GRADE,
    events.CURSOR_ASSESSMENT_PRACTICE,
    events.CURSOR_ASSESSMENT_MOCK,
    events.CURSOR_ASSESSMENT_EXAM,
    events.CURSOR_PLAN_STUDY_PLAN,
    events.CURSOR_PLAN_ROADMAP,
}


# ---------------------------------------------------------------------------
# Fixtures and small helpers
# ---------------------------------------------------------------------------


@pytest.fixture(autouse=True)
def _no_outbound(monkeypatch):
    """No outbound model/Google call in any P9-D test (KB_LOCAL_ONLY + AI off)."""
    monkeypatch.setattr(settings, "AI_ENABLED", False)
    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", True)
    monkeypatch.setattr(settings, "AUTOMATION_MAX_LEVEL", 2)
    yield


@pytest.fixture
def h(tmp_path):
    """Fresh file-backed SQLite DB (one user) so threads and locks are real."""
    path = tmp_path / "p9_events.db"
    engine = create_engine(
        f"sqlite:///{path}",
        connect_args={"check_same_thread": False, "timeout": 30},
    )
    Base.metadata.create_all(bind=engine)
    Session = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    db = Session()
    owner = User(name="owner", email="owner@test.local", password_hash="x", role="student")
    db.add(owner)
    db.commit()
    uid = int(owner.id)
    yield SimpleNamespace(db=db, Session=Session, uid=uid, engine=engine, path=path)
    db.close()
    engine.dispose()


def _add_user(h, name: str, suffix: str) -> int:
    row = User(name=name, email=f"{name}-{suffix}@test.local", password_hash="x", role="student")
    h.db.add(row)
    h.db.commit()
    return int(row.id)


def _course(h, uid: int | None = None, title: str = "CS") -> Course:
    row = Course(title=title, user_id=h.uid if uid is None else uid)
    h.db.add(row)
    h.db.commit()
    return row


def _assignment(h, course: Course, *, due: date, status: str = "Not started", title: str = "Secret assignment title") -> Assignment:
    row = Assignment(title=title, course_id=course.id, due_date=due, status=status)
    h.db.add(row)
    h.db.commit()
    return row


def _exam(h, course: Course, *, day: date, status: str = "Not started", title: str = "Secret exam title") -> Exam:
    row = Exam(title=title, course_id=course.id, date=day, status=status)
    h.db.add(row)
    h.db.commit()
    return row


def _task(h, *, due: date | None, status: str | None = "Not started", title: str = "Secret task title", uid: int | None = None) -> Task:
    row = Task(title=title, due_date=due, status=status, user_id=h.uid if uid is None else uid)
    h.db.add(row)
    h.db.commit()
    return row


def _rule(
    h,
    scope: str,
    *,
    enabled: bool = True,
    max_level: int = 2,
    limits: dict | None = None,
    uid: int | None = None,
) -> AutomationRule:
    owner = h.uid if uid is None else uid
    row = h.db.query(AutomationRule).filter_by(user_id=owner, scope=scope).first()
    if row is None:
        row = AutomationRule(user_id=owner, scope=scope, enabled=enabled, max_level=max_level)
        h.db.add(row)
    row.enabled = enabled
    row.max_level = max_level
    row.limits_json = json.dumps(limits) if limits is not None else None
    h.db.commit()
    h.db.expire_all()
    return row


def _set_rule_enabled(h, row_id: int, enabled: bool) -> None:
    row = h.db.get(AutomationRule, row_id)
    row.enabled = enabled
    h.db.commit()
    h.db.expire_all()


def _events(h, *, status: str | None = None, event_type: str | None = None, uid: int | None = None) -> list[AutomationEvent]:
    h.db.expire_all()
    owner = h.uid if uid is None else uid
    query = h.db.query(AutomationEvent).filter(
        AutomationEvent.user_id == owner, AutomationEvent.event_type != events.SCAN_CURSOR_EVENT_TYPE
    )
    if status is not None:
        query = query.filter(AutomationEvent.status == status)
    if event_type is not None:
        query = query.filter(AutomationEvent.event_type == event_type)
    return query.order_by(AutomationEvent.id.asc()).all()


def _event_by_key(h, dedupe_key: str, uid: int | None = None) -> AutomationEvent:
    h.db.expire_all()
    owner = h.uid if uid is None else uid
    return (
        h.db.query(AutomationEvent)
        .filter(AutomationEvent.user_id == owner, AutomationEvent.dedupe_key == dedupe_key)
        .populate_existing()
        .first()
    )


def _cursor_rows(h, uid: int | None = None) -> list[AutomationEvent]:
    h.db.expire_all()
    owner = h.uid if uid is None else uid
    return (
        h.db.query(AutomationEvent)
        .filter(
            AutomationEvent.user_id == owner,
            AutomationEvent.event_type == events.SCAN_CURSOR_EVENT_TYPE,
        )
        .order_by(AutomationEvent.id.asc())
        .all()
    )


def _runs(h, uid: int | None = None) -> list[WorkflowRun]:
    h.db.expire_all()
    owner = h.uid if uid is None else uid
    return (
        h.db.query(WorkflowRun)
        .filter(WorkflowRun.user_id == owner)
        .order_by(WorkflowRun.id.asc())
        .populate_existing()
        .all()
    )


def _steps(h, run_id: int) -> list[WorkflowStep]:
    h.db.expire_all()
    return (
        h.db.query(WorkflowStep)
        .filter(WorkflowStep.run_id == run_id)
        .order_by(WorkflowStep.ordinal.asc())
        .populate_existing()
        .all()
    )


def _stub_start_run(monkeypatch) -> list[int]:
    """Replace runs.start_run with a recorder that does not execute anything."""
    calls: list[int] = []

    def fake(db, run_id, *, user_id=None, dispatch=True):
        calls.append(int(run_id))
        return runs.get_run(db, int(run_id), user_id=user_id)

    monkeypatch.setattr(runs, "start_run", fake)
    return calls


def _direct_event(
    h,
    *,
    dedupe_key: str,
    event_type: str = "weekly_review_due",
    source_type: str = "weekly_review",
    source_id: int | None = None,
    payload: dict | None = None,
    status: str = "new",
    attempts: int = 0,
    next_attempt_at: datetime | None = None,
    last_error: str | None = None,
    created_at: datetime | None = None,
    uid: int | None = None,
) -> AutomationEvent:
    row = AutomationEvent(
        user_id=h.uid if uid is None else uid,
        event_type=event_type,
        source_type=source_type,
        source_id=source_id,
        dedupe_key=dedupe_key,
        payload_json=json.dumps(payload or {}, sort_keys=True),
        status=status,
        attempts=attempts,
        next_attempt_at=next_attempt_at,
        last_error=last_error,
        created_at=created_at or NOW,
    )
    h.db.add(row)
    h.db.commit()
    return row


# ---------------------------------------------------------------------------
# Event list, dedupe keys, replay
# ---------------------------------------------------------------------------


def test_event_types_workflow_map_and_dedupe_formats():
    assert events.EVENT_TYPES == (
        "deadline_approaching",
        "task_overdue",
        "academic_record_added",
        "assessment_completed",
        "study_plan_changed",
        "weekly_review_due",
    )
    assert set(events.EVENT_WORKFLOWS) == set(events.EVENT_TYPES)
    assert all(key in registry.WORKFLOW_KEYS for key in events.EVENT_WORKFLOWS.values())
    # event rule or workflow rule both match an event type
    assert events.rule_scopes_for_event("deadline_approaching") == (
        "event:deadline_approaching",
        "workflow:daily_startup",
    )
    assert events.rule_scopes_for_event("unknown") == ("event:unknown",)


def test_replayed_event_three_times_produces_one_action(h):
    """Scanning + dispatching the same event three times creates exactly one run."""
    course = _course(h)
    assignment = _assignment(h, course, due=TODAY + timedelta(days=2))
    _rule(h, "workflow:daily_startup", enabled=True, max_level=2)

    for _ in range(3):
        events.scan_events(h.db, h.uid, now=NOW)
    key = f"deadline:assignment:{assignment.id}:2026-12-30"
    found = _events(h, event_type="deadline_approaching")
    assert [e.dedupe_key for e in found] == [key]
    assert found[0].status == "new" and found[0].attempts == 0

    for _ in range(3):
        summary = events.dispatch_due_events(h.db, h.uid, now=NOW)
    run_rows = _runs(h)
    assert len(run_rows) == 1, f"expected exactly one action, got {run_rows}"
    run = run_rows[0]
    assert run.workflow_key == "daily_startup"
    assert run.trigger == "event"
    event = _event_by_key(h, key)
    assert event.status == "done" and event.attempts == 1 and event.last_error is None
    assert summary["dispatched"] == 0  # the replay is a no-op
    assert [s.tool for s in _steps(h, run.id)] == [
        "context.bundle",
        "recommendations.list",
        "plan.propose_day",
        "plan.apply_day",
    ]
    # the event-triggered run also records its event id in params (traceability)
    params = json.loads(run.params_json)
    assert params["event_id"] == event.id


def test_emit_event_dedupe_replay_is_noop(h):
    first = events._write_unit(
        h.db,
        lambda: events.emit_event(
            h.db,
            user_id=h.uid,
            event_type="task_overdue",
            source_type="task",
            source_id=1,
            dedupe_key="overdue:1:2026-12-20",
            payload={"task_id": 1, "due_date": "2026-12-20"},
            now=NOW,
        ),
    )
    assert first is True
    for _ in range(2):
        again = events._write_unit(
            h.db,
            lambda: events.emit_event(
                h.db,
                user_id=h.uid,
                event_type="task_overdue",
                source_type="task",
                source_id=1,
                dedupe_key="overdue:1:2026-12-20",
                payload={"task_id": 1, "due_date": "2026-12-20"},
                now=NOW,
            ),
        )
        assert again is False
    assert len(_events(h)) == 1


def test_dedupe_under_concurrency_two_threads_one_row(h):
    """Two threads racing the same dedupe key insert exactly one row."""
    barrier = threading.Barrier(2)
    insert_results: list[bool] = []
    errors: list[BaseException] = []
    lock = threading.Lock()

    def worker() -> None:
        session = h.Session()
        try:
            barrier.wait(timeout=10)
            inserted = events._write_unit(
                session,
                lambda: events.emit_event(
                    session,
                    user_id=h.uid,
                    event_type="task_overdue",
                    source_type="task",
                    source_id=7,
                    dedupe_key="overdue:7:2026-12-01",
                    payload={"task_id": 7, "due_date": "2026-12-01"},
                    now=NOW,
                ),
            )
            with lock:
                insert_results.append(bool(inserted))
        except BaseException as exc:  # noqa: BLE001
            with lock:
                errors.append(exc)
        finally:
            session.close()

    threads = [threading.Thread(target=worker) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=30)
    assert errors == []
    assert sorted(insert_results) == [False, True]
    rows = _events(h)
    assert len(rows) == 1 and rows[0].dedupe_key == "overdue:7:2026-12-01"


# ---------------------------------------------------------------------------
# Detection scans
# ---------------------------------------------------------------------------


def test_deadline_approaching_assignment_and_exam_window_and_dedupe(h):
    course = _course(h)
    soon = _assignment(h, course, due=TODAY + timedelta(days=2))
    done_assignment = _assignment(h, course, due=TODAY + timedelta(days=2), status="Completed")
    far = _assignment(h, course, due=TODAY + timedelta(days=10))
    exam_soon = _exam(h, course, day=TODAY + timedelta(days=3))
    exam_past = _exam(h, course, day=TODAY - timedelta(days=1))
    assert done_assignment.id and far.id and exam_past.id

    events.scan_events(h.db, h.uid, now=NOW)
    found = _events(h, event_type="deadline_approaching")
    assert {e.dedupe_key for e in found} == {
        f"deadline:assignment:{soon.id}:{(TODAY + timedelta(days=2)).isoformat()}",
        f"deadline:exam:{exam_soon.id}:{(TODAY + timedelta(days=3)).isoformat()}",
    }
    # payload holds ids and dates only — never the title (privacy §2.12)
    for event in found:
        payload = json.loads(event.payload_json)
        assert set(payload) <= {"type", "id", "course_id", "due_date"}
        assert "Secret" not in event.payload_json
        assert event.source_id in {soon.id, exam_soon.id}

    # replay: nothing new
    again = events.scan_events(h.db, h.uid, now=NOW)
    assert again["inserted"] == 0

    # rule limit widens the window to 5 days: the 4-day assignment now qualifies
    _rule(h, "event:deadline_approaching", enabled=False, max_level=0, limits={"deadline_window_days": 5})
    mid = _assignment(h, course, due=TODAY + timedelta(days=4))
    events.scan_events(h.db, h.uid, now=NOW)
    keys = {e.dedupe_key for e in _events(h, event_type="deadline_approaching")}
    assert f"deadline:assignment:{mid.id}:{(TODAY + timedelta(days=4)).isoformat()}" in keys
    # the 10-day assignment is still outside the 5-day window
    far_key = f"deadline:assignment:{far.id}:{(TODAY + timedelta(days=10)).isoformat()}"
    assert far_key not in keys


def test_task_overdue_scan_statuses(h):
    overdue_open = _task(h, due=TODAY - timedelta(days=2))
    _task(h, due=TODAY - timedelta(days=1), status="Completed")
    _task(h, due=TODAY - timedelta(days=1), status="Done")
    _task(h, due=TODAY, status="Not started")
    _task(h, due=None, status="Not started")
    null_status = _task(h, due=TODAY - timedelta(days=3), status=None)  # NULL status is not done

    events.scan_events(h.db, h.uid, now=NOW)
    found = _events(h, event_type="task_overdue")
    assert {e.dedupe_key for e in found} == {
        f"overdue:{overdue_open.id}:{(TODAY - timedelta(days=2)).isoformat()}",
        f"overdue:{null_status.id}:{(TODAY - timedelta(days=3)).isoformat()}",
    }
    open_key = f"overdue:{overdue_open.id}:{(TODAY - timedelta(days=2)).isoformat()}"
    payload = json.loads(next(e for e in found if e.dedupe_key == open_key).payload_json)
    assert payload == {"task_id": int(overdue_open.id), "due_date": (TODAY - timedelta(days=2)).isoformat()}


def test_academic_record_added_cursor_and_baseline(h):
    course = _course(h)
    # An assignment that already exists before the first scan is history, not a new record.
    old = _assignment(h, course, due=TODAY + timedelta(days=90))
    first = events.scan_events(h.db, h.uid, now=NOW)
    assert first["by_type"].get("academic_record_added", 0) == 0
    cursor_rows = {row.source_type: row for row in _cursor_rows(h)}
    assert cursor_rows[events.CURSOR_RECORD_ASSIGNMENT].payload_json == json.dumps({"cursor": int(old.id)})

    fresh_assignment = _assignment(h, course, due=TODAY + timedelta(days=90))
    grade = Grade(course_id=course.id, title="Midterm", points_earned=8, points_possible=10, date=date(2026, 12, 1))
    h.db.add(grade)
    h.db.commit()

    second = events.scan_events(h.db, h.uid, now=NOW)
    assert second["by_type"]["academic_record_added"] == 2
    records = {e.dedupe_key for e in _events(h, event_type="academic_record_added")}
    assert records == {
        f"record:assignment:{fresh_assignment.id}",
        f"record:grade:{grade.id}",
    }
    for event in _events(h, event_type="academic_record_added"):
        assert "Secret" not in event.payload_json
        payload = json.loads(event.payload_json)
        assert set(payload) <= {"type", "id", "course_id", "due_date", "date"}

    # replay of scan is a no-op
    third = events.scan_events(h.db, h.uid, now=NOW)
    assert third["inserted"] == 0

    # another user's course rows never produce events for this user
    other_uid = _add_user(h, "other", "record")
    other_course = _course(h, other_uid, title="Other")
    _assignment(h, other_course, due=TODAY + timedelta(days=90))
    events.scan_events(h.db, h.uid, now=NOW)
    assert len(_events(h, event_type="academic_record_added")) == 2


def test_assessment_completed_cursor_covers_three_sources_without_key_collision(h):
    events.scan_events(h.db, h.uid, now=NOW)  # baseline cursors at NOW

    practice = PracticeInteraction(
        user_id=h.uid,
        question_id=1,
        topic_id=1,
        status="answered",
        answered_at=NOW + timedelta(hours=1),
    )
    mock = MockTestAttempt(
        user_id=h.uid,
        mock_test_id=1,
        started_at=NOW + timedelta(minutes=30),
        finished_at=NOW + timedelta(hours=2),
        score=1,
        total=2,
    )
    attempt = QuizAttempt(
        user_id=h.uid,
        quiz_id=1,
        answers=[],
        score=2,
        total_questions=2,
        created_at=NOW + timedelta(hours=2, minutes=30),
    )
    h.db.add_all([practice, mock, attempt])
    h.db.commit()

    result = events.scan_events(h.db, h.uid, now=NOW + timedelta(hours=3))
    assert result["by_type"]["assessment_completed"] == 3
    found = {e.dedupe_key: e for e in _events(h, event_type="assessment_completed")}
    assert set(found) == {
        f"assessment:practice:{practice.id}",
        f"assessment:mock:{mock.id}",
        f"assessment:exam:{attempt.id}",
    }
    for event in found.values():
        assert "score" not in event.payload_json
        payload = json.loads(event.payload_json)
        assert set(payload) <= {"type", "id", "topic_id", "question_id", "mock_test_id", "quiz_id", "answered_at", "finished_at", "created_at"}

    # replay
    assert events.scan_events(h.db, h.uid, now=NOW + timedelta(hours=4))["inserted"] == 0


def test_study_plan_changed_roadmap_and_study_plan_cursors(h):
    events.scan_events(h.db, h.uid, now=NOW)

    plan = StudyPlan(user_id=h.uid, subject="Math", weeks_json="[]", updated_at=NOW + timedelta(hours=1))
    roadmap = Roadmap(user_id=h.uid, subject_id=1, plan_json="{}", status="active", created_at=NOW + timedelta(hours=2))
    h.db.add_all([plan, roadmap])
    h.db.commit()

    events.scan_events(h.db, h.uid, now=NOW + timedelta(hours=3))
    keys = {e.dedupe_key for e in _events(h, event_type="study_plan_changed")}
    assert keys == {
        f"plan:study_plan:{plan.id}:{(NOW + timedelta(hours=1)).isoformat()}",
        f"plan:roadmap:{roadmap.id}:{(NOW + timedelta(hours=2)).isoformat()}",
    }
    assert events.scan_events(h.db, h.uid, now=NOW + timedelta(hours=3))["inserted"] == 0

    # updating the plan later produces one new event keyed by its new updated_at
    plan.updated_at = NOW + timedelta(hours=4)
    h.db.commit()
    events.scan_events(h.db, h.uid, now=NOW + timedelta(hours=5))
    keys = {e.dedupe_key for e in _events(h, event_type="study_plan_changed")}
    assert f"plan:study_plan:{plan.id}:{(NOW + timedelta(hours=4)).isoformat()}" in keys
    assert len(keys) == 3


def test_weekly_review_due_sunday_owner_zone_and_no_recent_review(h):
    iso = date(2026, 12, 27).isocalendar()
    week_key = f"weekly:{iso.year}-W{iso.week:02d}"

    # Monday: no weekly event
    events.scan_events(h.db, h.uid, now=NOW)
    assert _events(h, event_type="weekly_review_due") == []

    # Sunday in the owner's zone — even though 2026-12-26 20:00 UTC is Saturday in UTC
    other = _add_user(h, "sunday", "user")
    events.scan_events(h.db, other, now=SUNDAY_IN_IST)
    weekly = _events(h, event_type="weekly_review_due", uid=other)
    assert [e.dedupe_key for e in weekly] == [week_key]
    payload = json.loads(weekly[0].payload_json)
    assert payload == {"iso_week": week_key.split(":", 1)[1], "week_start": "2026-12-21", "date": "2026-12-27"}

    # replay Sunday scan → no duplicate
    assert events.scan_events(h.db, other, now=SUNDAY_IN_IST)["inserted"] == 0

    # a review recorded in the last 6 days suppresses the event
    recent_uid = _add_user(h, "recent", "review")
    h.db.add(
        Reflection(
            user_id=recent_uid,
            week_start=date(2026, 12, 21),
            content="done",
            created_at=SUNDAY - timedelta(days=1),
        )
    )
    h.db.commit()
    events.scan_events(h.db, recent_uid, now=SUNDAY)
    assert _events(h, event_type="weekly_review_due", uid=recent_uid) == []

    # an old review (outside 6 days, different week) does not suppress it
    old_uid = _add_user(h, "old", "review")
    h.db.add(
        Reflection(
            user_id=old_uid,
            week_start=date(2025, 1, 6),
            content="old",
            created_at=SUNDAY - timedelta(days=10),
        )
    )
    h.db.commit()
    events.scan_events(h.db, old_uid, now=SUNDAY)
    assert [e.dedupe_key for e in _events(h, event_type="weekly_review_due", uid=old_uid)] == [week_key]


# ---------------------------------------------------------------------------
# Rules, dispatch, backoff, dead letters
# ---------------------------------------------------------------------------


def test_disabled_rule_produces_nothing(h):
    course = _course(h)
    _assignment(h, course, due=TODAY + timedelta(days=1))
    events.scan_events(h.db, h.uid, now=NOW)
    event = _events(h, event_type="deadline_approaching")[0]

    # No rules at all: scan stores the event, dispatch does nothing.
    summary = events.dispatch_due_events(h.db, h.uid, now=NOW)
    assert summary["dispatched"] == 0 and summary["no_rule"] == 1
    assert _runs(h) == []
    event = _event_by_key(h, event.dedupe_key)
    assert event.status == "new" and event.attempts == 0 and event.last_error is None

    # Disabled event rule and disabled workflow rule also produce nothing.
    _rule(h, "event:deadline_approaching", enabled=False, max_level=2)
    _rule(h, "workflow:daily_startup", enabled=False, max_level=2)
    assert events.dispatch_due_events(h.db, h.uid, now=NOW)["dispatched"] == 0
    assert _runs(h) == []

    # Enabling the workflow rule alone is enough to dispatch (scope workflow:<key>).
    _rule(h, "workflow:daily_startup", enabled=True, max_level=2)
    summary = events.dispatch_due_events(h.db, h.uid, now=NOW)
    assert summary["dispatched"] == 1
    assert len(_runs(h)) == 1
    assert _event_by_key(h, event.dedupe_key).status == "done"

    # An enabled event rule alone also dispatches (tested with a second event).
    other = _add_user(h, "eventrule", "user")
    course2 = _course(h, other)
    _assignment(h, course2, due=TODAY + timedelta(days=1))
    _rule(h, "event:deadline_approaching", enabled=True, max_level=2, uid=other)
    events.scan_events(h.db, other, now=NOW)
    assert events.dispatch_due_events(h.db, other, now=NOW)["dispatched"] == 1
    assert len(_runs(h, uid=other)) == 1


def test_backoff_schedule_dead_letter_and_manual_retry(h, monkeypatch):
    course = _course(h)
    _assignment(h, course, due=TODAY + timedelta(days=1))
    _rule(h, "workflow:daily_startup", enabled=True, max_level=2)
    events.scan_events(h.db, h.uid, now=NOW)
    deadline_event = _events(h, event_type="deadline_approaching")[0]
    key = deadline_event.dedupe_key

    original_build = events.build_dispatch_steps

    def boom(*args, **kwargs):
        raise RuntimeError("dispatch boom")

    monkeypatch.setattr(events, "build_dispatch_steps", boom)

    # Attempt 1: fails → attempts 1, backoff 1 minute.
    first = events.dispatch_new_events(h.db, h.uid, now=NOW)
    assert first["failed"] == 1 and first["dispatched"] == 0
    event = _event_by_key(h, key)
    assert event.status == "failed" and event.attempts == 1
    assert event.next_attempt_at == NOW + timedelta(minutes=1)
    assert "RuntimeError" in event.last_error and "dispatch boom" in event.last_error
    assert _runs(h) == []

    # Not due yet: the event is not selected for a retry, no counter change.
    early = events.dispatch_due_events(h.db, h.uid, now=NOW + timedelta(seconds=30))
    assert early["attempted"] == 0
    event = _event_by_key(h, key)
    assert event.attempts == 1 and event.next_attempt_at == NOW + timedelta(minutes=1)

    # Attempt 2 at +1 min: fails → attempts 2, backoff 5 minutes.
    second = events.dispatch_due_events(h.db, h.uid, now=NOW + timedelta(minutes=1))
    assert second["failed"] == 1
    event = _event_by_key(h, key)
    assert event.status == "failed" and event.attempts == 2
    assert event.next_attempt_at == NOW + timedelta(minutes=1, seconds=300)

    # Attempt 3 at +5 more minutes: fails → dead after three attempts, 30-minute backoff recorded.
    third = events.dispatch_due_events(h.db, h.uid, now=NOW + timedelta(minutes=6))
    assert third["dead"] == 1 and third["failed"] == 0
    event = _event_by_key(h, key)
    assert event.status == "dead" and event.attempts == 3
    assert event.next_attempt_at == NOW + timedelta(minutes=6, seconds=1800)
    assert "RuntimeError" in event.last_error
    assert _runs(h) == []
    # visible as a dead letter with the last error
    dead = events.list_events(h.db, h.uid, status="dead")
    assert [e.id for e in dead] == [event.id]
    assert dead[0].last_error

    # Dead letters are never auto-retried, even long after the last backoff window.
    later = events.dispatch_due_events(h.db, h.uid, now=NOW + timedelta(minutes=90))
    assert later["attempted"] == 0 and later["dead"] == 0
    assert _event_by_key(h, key).status == "dead"

    # Manual retry re-arms the row to `new` (audited) for the next dispatch pass.
    monkeypatch.setattr(events, "build_dispatch_steps", original_build)
    reset = events.manual_retry(h.db, h.uid, event.id, now=NOW + timedelta(minutes=91))
    assert reset.id == event.id and reset.status == "new" and reset.attempts == 0
    assert reset.next_attempt_at is None and reset.last_error is None
    assert _runs(h) == []
    audits = h.db.query(ActionAudit).filter(ActionAudit.user_id == h.uid).all()
    assert [(a.actor, a.tool, a.decision) for a in audits] == [("owner_route", "event.retry", "allowed")]
    assert audit.verify_chain(h.db, h.uid)["ok"] is True
    # the next dispatch pass picks the re-armed event up and completes the action
    dispatched = events.dispatch_new_events(h.db, h.uid, now=NOW + timedelta(minutes=92))
    assert dispatched["dispatched"] == 1 and dispatched["failed"] == 0
    retried = _event_by_key(h, key)
    assert retried.status == "done" and retried.attempts == 1
    assert retried.next_attempt_at is None and retried.last_error is None
    run_rows = _runs(h)
    assert len(run_rows) == 1 and run_rows[0].workflow_key == "daily_startup"


def test_retry_event_validates_status_and_cursor_rows(h):
    events.scan_events(h.db, h.uid, now=NOW)  # scan cursor rows exist
    cursor_row = _cursor_rows(h)[0]
    with pytest.raises(ValueError):
        events.retry_event(h.db, h.uid, cursor_row.id, now=NOW, dispatch=False)

    fresh = _direct_event(h, dedupe_key="weekly:2026-W01")
    with pytest.raises(ValueError):
        events.retry_event(h.db, h.uid, fresh.id, now=NOW, dispatch=False)

    with pytest.raises(LookupError):
        events.retry_event(h.db, h.uid, 987654, now=NOW, dispatch=False)

    dead = _direct_event(
        h, dedupe_key="weekly:2026-W02", status="dead", attempts=3, last_error="RuntimeError: x"
    )
    reset = events.retry_event(h.db, h.uid, dead.id, now=NOW, dispatch=False)
    assert reset.status == "new" and reset.attempts == 0 and reset.last_error is None


def test_scan_cursor_rows_carry_no_action(h):
    course = _course(h)
    _assignment(h, course, due=TODAY + timedelta(days=1))
    events.scan_events(h.db, h.uid, now=NOW)
    cursors = _cursor_rows(h)
    assert {row.source_type for row in cursors} == CURSOR_NAMES
    for row in cursors:
        assert row.event_type == events.SCAN_CURSOR_EVENT_TYPE
        assert row.status == "done" and row.attempts == 0
        assert row.next_attempt_at is None and row.last_error is None
        assert "cursor" in json.loads(row.payload_json)

    # Re-scanning upserts cursors instead of adding rows.
    events.scan_events(h.db, h.uid, now=NOW)
    assert len(_cursor_rows(h)) == len(CURSOR_NAMES)

    # Even with every rule enabled, cursors never dispatch or create runs.
    _rule(h, "event:deadline_approaching", enabled=True, max_level=2)
    _rule(h, "workflow:weekly_review", enabled=True, max_level=1)
    summary = events.dispatch_due_events(h.db, h.uid, now=NOW)
    assert summary["dispatched"] == 1  # only the real deadline event
    assert len(_runs(h)) == 1
    for row in _cursor_rows(h):
        assert row.status == "done" and row.attempts == 0

    # Event history helpers never expose scan cursors by default.
    assert all(e.event_type != events.SCAN_CURSOR_EVENT_TYPE for e in events.list_events(h.db, h.uid))
    assert len(events.list_events(h.db, h.uid, include_scan_cursors=True)) == len(CURSOR_NAMES) + 1


# ---------------------------------------------------------------------------
# Tick: pytest skip, ordering, expiry, prune, cancellation
# ---------------------------------------------------------------------------


def test_tick_does_not_run_under_pytest_until_called(h, monkeypatch):
    """The watcher thread is skipped under pytest; only an explicit pass ticks."""
    assert "pytest" in sys.modules
    assert watcher_mod._auto_thread is None
    main_source = (Path(__file__).resolve().parents[1] / "main.py").read_text()
    assert 'if settings.KB_WATCH_ENABLED and "pytest" not in sys.modules:' in main_source

    calls: list = []

    def fake_tick(db, **kwargs):
        calls.append(kwargs)
        return {"users": {}}

    monkeypatch.setattr(scheduler, "tick", fake_tick)
    monkeypatch.setattr(settings, "KB_AUTO_RUN_INTERVAL_SECONDS", 60)
    monkeypatch.setattr(watcher_mod, "_auto_last_run", 0.0)
    from app.services.kb import automation

    monkeypatch.setattr(automation, "run_all", lambda db, uid, force=False: None)

    assert calls == []  # nothing ticked on its own
    watcher_mod._maybe_run_automations(lambda: h.db)
    assert len(calls) == 1
    # the existing timer still gates the pass: a second call inside the interval is skipped
    watcher_mod._maybe_run_automations(lambda: h.db)
    assert len(calls) == 1


def test_tick_runs_phases_in_section_2_6_order(h, monkeypatch):
    order: list[str] = []

    def wrap(name, fn):
        def inner(*args, **kwargs):
            order.append(name)
            return fn(*args, **kwargs)

        return inner

    monkeypatch.setattr(
        policy, "expire_stale_approvals", wrap("expire", policy.expire_stale_approvals)
    )
    monkeypatch.setattr(events, "scan_events", wrap("scan", events.scan_events))
    monkeypatch.setattr(events, "dispatch_new_events", wrap("dispatch", events.dispatch_new_events))
    monkeypatch.setattr(
        events, "cancel_disabled_event_runs", wrap("cancel", events.cancel_disabled_event_runs)
    )
    monkeypatch.setattr(
        scheduler, "_start_next_queued_run", wrap("start", scheduler._start_next_queued_run)
    )
    monkeypatch.setattr(events, "retry_due_events", wrap("retry", events.retry_due_events))
    monkeypatch.setattr(
        scheduler, "prune_retention", wrap("prune", scheduler.prune_retention)
    )

    result = scheduler.tick(h.db, now=NOW, user_id=h.uid)
    assert order == ["expire", "scan", "dispatch", "cancel", "start", "retry", "prune"]
    assert result["errors"] == []
    assert str(h.uid) in result["users"]


def test_approval_expiry_conditional_audited_expired_never_approves(h, monkeypatch):
    _stub_start_run(monkeypatch)
    target = (TODAY + timedelta(days=1)).isoformat()
    run = runs.create_run(
        h.db,
        user_id=h.uid,
        workflow_key="missed_task_recovery",
        steps=[{"tool": "tasks.reschedule", "inputs": {"task_id": 1, "due_date": target}}],
        template_version_hash=TEMPLATE,
        trigger="user",
    )
    step = _steps(h, run.id)[0]
    now_epoch = int(NOW.replace(tzinfo=timezone.utc).timestamp())
    expired_row = Approval(
        user_id=h.uid,
        run_id=run.id,
        step_id=step.id,
        tool="tasks.reschedule",
        level=2,
        inputs_hash=step.inputs_hash,
        inputs_json=step.inputs_json,
        status="pending",
        expires_at=now_epoch - 30,
        decided_by="none",
    )
    live_row = Approval(
        user_id=h.uid,
        run_id=run.id,
        step_id=step.id,
        tool="tasks.reschedule",
        level=2,
        inputs_hash=step.inputs_hash,
        inputs_json=step.inputs_json,
        status="pending",
        expires_at=now_epoch + 3600,
        decided_by="none",
    )
    already_approved_past = Approval(
        user_id=h.uid,
        run_id=run.id,
        step_id=step.id,
        tool="tasks.reschedule",
        level=2,
        inputs_hash=step.inputs_hash,
        inputs_json=None,
        status="approved",
        decided_at=NOW - timedelta(days=2),
        expires_at=now_epoch - 3600,
        decided_by="user",
    )
    h.db.add_all([expired_row, live_row, already_approved_past])
    h.db.commit()
    expired_id, live_id, approved_id = int(expired_row.id), int(live_row.id), int(already_approved_past.id)

    summary = scheduler.tick(h.db, now=NOW, user_id=h.uid)
    assert summary["users"][str(h.uid)]["approvals_expired"] == 1

    h.db.expire_all()
    expired = h.db.get(Approval, expired_id)
    live = h.db.get(Approval, live_id)
    approved = h.db.get(Approval, approved_id)
    # Conditional pending -> expired only; never auto-approved.
    assert expired.status == "expired" and expired.decided_by == "none" and expired.decided_at is None
    assert live.status == "pending"
    assert approved.status == "approved" and approved.decided_by == "user"  # not overwritten
    # The run was not approved or advanced: still queued, no audit run decision.
    h.db.expire_all()
    assert runs.get_run(h.db, run.id, user_id=h.uid).status == "queued"

    audits = (
        h.db.query(ActionAudit)
        .filter(ActionAudit.user_id == h.uid)
        .order_by(ActionAudit.seq.asc())
        .all()
    )
    assert len(audits) == 1
    row = audits[0]
    assert row.actor == "scheduler" and row.decision == "denied" and row.outcome is None
    assert row.inputs_hash == step.inputs_hash and row.run_id == run.id and row.step_id == step.id
    refs = json.loads(row.refs_json)
    assert refs == {"approval_id": expired_id, "event": "expired", "reason": "expired", "decided_by": "none"}
    assert audit.verify_chain(h.db, h.uid)["ok"] is True

    # Conditional under a repeat: nothing is expired twice, no new audit row.
    again = scheduler.tick(h.db, now=NOW, user_id=h.uid)
    assert again["users"][str(h.uid)]["approvals_expired"] == 0
    assert h.db.query(ActionAudit).filter(ActionAudit.user_id == h.uid).count() == 1


def test_prune_writes_anchor_first_and_verify_chain_still_passes(h):
    old_now = NOW - timedelta(days=400)
    recent_now = NOW - timedelta(days=10)
    old_rows = []
    for i in range(5):
        old_rows.append(
            audit.append(
                h.db,
                user_id=h.uid,
                actor="scheduler",
                tool="tasks.overdue",
                level=0,
                decision="allowed",
                outcome="ok",
                now=old_now + timedelta(seconds=i),
            )
        )
    audit.append(
        h.db, user_id=h.uid, actor="scheduler", tool="weekly.review", level=0, decision="allowed", outcome="ok", now=recent_now
    )
    two_recent = audit.append(
        h.db, user_id=h.uid, actor="scheduler", tool="analytics.summary", level=0, decision="allowed", outcome="ok", now=recent_now
    )
    assert audit.verify_chain(h.db, h.uid)["ok"] is True
    last_old = old_rows[-1]
    last_old_seq, last_old_hash = int(last_old.seq), last_old.hash

    first = scheduler.prune_retention(h.db, now=NOW, user_id=h.uid)
    assert first["audit_pruned"] == 5
    assert first["audit_anchors"] == [{"user_id": h.uid, "seq": last_old_seq, "hash": last_old_hash}]

    # The anchor row exists with the seq+hash of the last pruned row (written before the delete).
    h.db.expire_all()
    anchors = h.db.query(AuditChainAnchor).filter(AuditChainAnchor.user_id == h.uid).all()
    assert len(anchors) == 1
    assert int(anchors[0].seq) == last_old_seq and anchors[0].hash == last_old_hash
    remaining = [int(r.seq) for r in h.db.query(ActionAudit).filter(ActionAudit.user_id == h.uid).order_by(ActionAudit.seq).all()]
    assert remaining == [last_old_seq + 1, last_old_seq + 2]
    assert int(two_recent.seq) in remaining

    chain = audit.verify_chain(h.db, h.uid)
    assert chain["ok"] is True
    assert chain["anchor_seq"] == last_old_seq and chain["checked"] == 2

    # Appends continue gap-free from the anchor after the prune.
    appended = audit.append(
        h.db, user_id=h.uid, actor="scheduler", tool="plan.propose_day", level=0, decision="allowed", outcome="ok", now=recent_now
    )
    assert int(appended.seq) == last_old_seq + 3
    assert audit.verify_chain(h.db, h.uid)["ok"] is True

    # A second prune with nothing old left writes no new anchor.
    second = scheduler.prune_retention(h.db, now=NOW, user_id=h.uid)
    assert second["audit_pruned"] == 0 and second["audit_anchors"] == []


def test_prune_retention_events_and_runs(h):
    old_ts = NOW - timedelta(days=200)
    # Events: terminal old rows pruned; active old row kept; recent terminal kept; cursor kept.
    old_done = _direct_event(h, dedupe_key="weekly:2026-W10", status="done", created_at=NOW - timedelta(days=100))
    old_dead = _direct_event(h, dedupe_key="weekly:2026-W11", status="dead", attempts=3, created_at=NOW - timedelta(days=100))
    old_new = _direct_event(h, dedupe_key="weekly:2026-W12", status="new", created_at=NOW - timedelta(days=100))
    recent_done = _direct_event(h, dedupe_key="weekly:2026-W13", status="done", created_at=NOW - timedelta(days=10))
    old_cursor = AutomationEvent(
        user_id=h.uid,
        event_type=events.SCAN_CURSOR_EVENT_TYPE,
        source_type=events.CURSOR_RECORD_GRADE,
        dedupe_key=f"scan_cursor:{events.CURSOR_RECORD_GRADE}",
        payload_json='{"cursor": 0}',
        status="done",
        attempts=0,
        created_at=NOW - timedelta(days=500),
    )
    h.db.add(old_cursor)

    # Runs: old terminal run with steps pruned; old running run kept; recent terminal run kept.
    old_run = WorkflowRun(
        user_id=h.uid, workflow_key="weekly_review", trigger="event", status="completed", created_at=old_ts, updated_at=old_ts
    )
    running_run = WorkflowRun(
        user_id=h.uid, workflow_key="weekly_review", trigger="event", status="running", created_at=old_ts, updated_at=old_ts
    )
    recent_run = WorkflowRun(
        user_id=h.uid, workflow_key="weekly_review", trigger="event", status="failed", created_at=NOW - timedelta(days=10), updated_at=NOW - timedelta(days=10)
    )
    h.db.add_all([old_run, running_run, recent_run])
    h.db.flush()
    for ordinal, run_row in enumerate((old_run, old_run, running_run, recent_run), start=1):
        h.db.add(
            WorkflowStep(
                user_id=h.uid,
                run_id=run_row.id,
                ordinal=ordinal,
                tool="weekly.review",
                level=0,
                inputs_hash="a" * 64,
                template_version_hash=TEMPLATE,
                idempotency_key=f"{ordinal:064x}",
                status="done",
            )
        )
    old_approval = Approval(
        user_id=h.uid,
        run_id=old_run.id,
        step_id=1,
        tool="tasks.reschedule",
        level=2,
        inputs_hash="b" * 64,
        inputs_json=None,
        status="expired",
        expires_at=int(NOW.timestamp()) - 1000,
        decided_by="none",
    )
    h.db.add(old_approval)
    h.db.commit()
    old_run_id, running_run_id, recent_run_id = int(old_run.id), int(running_run.id), int(recent_run.id)
    old_approval_id = int(old_approval.id)
    old_done_key, old_dead_key, old_new_key, recent_done_key = (
        old_done.dedupe_key,
        old_dead.dedupe_key,
        old_new.dedupe_key,
        recent_done.dedupe_key,
    )

    summary = scheduler.prune_retention(h.db, now=NOW, user_id=h.uid)
    assert summary["events_pruned"] == 2
    assert summary["runs_pruned"] == 1
    assert summary["steps_pruned"] == 2

    h.db.expire_all()
    remaining_keys = {e.dedupe_key for e in h.db.query(AutomationEvent).filter(AutomationEvent.user_id == h.uid).all()}
    assert old_done_key not in remaining_keys and old_dead_key not in remaining_keys
    assert old_new_key in remaining_keys and recent_done_key in remaining_keys
    assert any(e.event_type == events.SCAN_CURSOR_EVENT_TYPE for e in h.db.query(AutomationEvent).all())
    assert h.db.get(WorkflowRun, old_run_id) is None
    assert h.db.get(WorkflowRun, running_run_id) is not None
    assert h.db.get(WorkflowRun, recent_run_id) is not None
    assert h.db.query(WorkflowStep).filter(WorkflowStep.run_id == old_run_id).count() == 0
    # approvals are kept indefinitely
    assert h.db.get(Approval, old_approval_id) is not None
    # recent_run's step is untouched
    assert h.db.query(WorkflowStep).filter(WorkflowStep.run_id == recent_run_id).count() == 1
    # retention constants are the decision-4 defaults
    assert (scheduler.AUDIT_RETENTION_DAYS, scheduler.RUNS_RETENTION_DAYS, scheduler.EVENTS_RETENTION_DAYS) == (
        365,
        180,
        90,
    )


def test_cancellation_of_scheduled_work_cancels_queued_runs_and_keeps_history(h, monkeypatch):
    _stub_start_run(monkeypatch)
    rule = _rule(h, "workflow:weekly_review", enabled=True, max_level=1)
    first_event = _direct_event(h, dedupe_key="weekly:2026-W01", payload={"iso_week": "2026-W01"})
    second_event = _direct_event(h, dedupe_key="weekly:2026-W02", payload={"iso_week": "2026-W02"})

    dispatched = events.dispatch_new_events(h.db, h.uid, now=NOW)
    assert dispatched["dispatched"] == 2
    run_rows = _runs(h)
    assert [r.status for r in run_rows] == ["queued", "queued"]
    run_ids = [int(r.id) for r in run_rows]
    assert _event_by_key(h, first_event.dedupe_key).status == "done"
    assert _event_by_key(h, second_event.dedupe_key).status == "done"

    # dead letter history row (fixture from a previously failed dispatch)
    dead_event = _direct_event(
        h, dedupe_key="weekly:2026-W03", status="dead", attempts=3, last_error="RuntimeError: boom"
    )

    # Occupy the single active-run slot with another running run (A-21: cancelling
    # queued event runs must work directly via runs.cancel_queued, not by claiming
    # the slot; the old claim/transition/cancel workaround would defer here).
    active = runs.create_run(
        h.db,
        user_id=h.uid,
        workflow_key="missed_task_recovery",
        steps=[{"tool": "tasks.overdue", "inputs": {}}],
        trigger="user",
        template_version_hash=TEMPLATE,
    )
    assert runs.claim_planning(h.db, int(active.id), user_id=h.uid, now=NOW) is True
    assert (
        runs.transition(h.db, int(active.id), "running", expected_from=("planning",), user_id=h.uid, now=NOW)
        is True
    )
    active_id = int(active.id)

    # Owner disables the rule → no new dispatch and queued event runs are cancelled.
    _set_rule_enabled(h, int(rule.id), False)
    summary = scheduler.tick(h.db, now=NOW, user_id=h.uid)
    assert sorted(summary["users"][str(h.uid)]["runs_cancelled"]) == sorted(run_ids)
    # the active run holds the slot: the start-queued phase must defer, not touch it
    assert summary["users"][str(h.uid)]["run_started"] == {"started": False, "reason": "active_run"}

    h.db.expire_all()
    event_runs = [r for r in _runs(h) if r.trigger == "event"]
    assert len(event_runs) == 2 and all(r.status == "cancelled" for r in event_runs)
    assert runs.get_run(h.db, active_id, user_id=h.uid).status == "running"
    # done and dead rows are left untouched as history
    assert _event_by_key(h, first_event.dedupe_key).status == "done"
    assert _event_by_key(h, first_event.dedupe_key).attempts == 1
    assert _event_by_key(h, second_event.dedupe_key).status == "done"
    dead_row = _event_by_key(h, dead_event.dedupe_key)
    assert dead_row.status == "dead" and dead_row.attempts == 3
    assert dead_row.last_error == "RuntimeError: boom"

    # A new event produced after disabling is not dispatched (0 new actions).
    late_event = _direct_event(h, dedupe_key="weekly:2026-W04")
    after = events.dispatch_new_events(h.db, h.uid, now=NOW)
    assert after["dispatched"] == 0 and after["no_rule"] == 1
    h.db.expire_all()
    assert len([r for r in _runs(h) if r.trigger == "event"]) == 2
    assert len(_runs(h)) == 3  # the active run plus the two cancelled event runs
    assert _event_by_key(h, late_event.dedupe_key).status == "new"
    assert _event_by_key(h, late_event.dedupe_key).attempts == 0


def test_tick_starts_next_queued_run_only_when_none_is_active(h, monkeypatch):
    starts = _stub_start_run(monkeypatch)
    _rule(h, "workflow:missed_task_recovery", enabled=True, max_level=0)
    steps = [{"tool": "tasks.overdue", "inputs": {}}]
    run_a = runs.create_run(
        h.db, user_id=h.uid, workflow_key="missed_task_recovery", steps=steps, trigger="event", template_version_hash=TEMPLATE
    )
    run_b = runs.create_run(
        h.db, user_id=h.uid, workflow_key="missed_task_recovery", steps=steps, trigger="event", template_version_hash=TEMPLATE
    )

    first = scheduler.tick(h.db, now=NOW, user_id=h.uid)
    assert first["users"][str(h.uid)]["run_started"] == {
        "started": True,
        "run_id": int(run_a.id),
        "status": "queued",
    }
    assert starts == [int(run_a.id)]

    # Make run_a active (through runs.py public controls): no further queued run starts.
    assert runs.claim_planning(h.db, int(run_a.id), user_id=h.uid, now=NOW) is True
    assert runs.transition(h.db, int(run_a.id), "running", expected_from=("planning",), user_id=h.uid, now=NOW) is True
    starts.clear()
    blocked = scheduler.tick(h.db, now=NOW, user_id=h.uid)
    assert blocked["users"][str(h.uid)]["run_started"] == {"started": False, "reason": "active_run"}
    assert starts == []
    assert runs.get_run(h.db, int(run_b.id), user_id=h.uid).status == "queued"


def test_tick_starts_queued_run_inline_end_to_end(h):
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    _rule(h, "workflow:missed_task_recovery", enabled=True, max_level=0)
    run = runs.create_run(
        h.db,
        user_id=h.uid,
        workflow_key="missed_task_recovery",
        steps=[{"tool": "tasks.overdue", "inputs": {}}],
        trigger="event",
        template_version_hash=TEMPLATE,
    )
    summary = scheduler.tick(h.db, now=now, user_id=h.uid)
    started = summary["users"][str(h.uid)]["run_started"]
    assert started["started"] is True and started["run_id"] == int(run.id)
    assert started["status"] == "completed"
    h.db.expire_all()
    finished = runs.get_run(h.db, int(run.id), user_id=h.uid)
    assert finished.status == "completed"
    step = _steps(h, int(run.id))[0]
    assert step.status == "done"
    verified = json.loads(step.verified_json)
    assert verified["ok"] is True


def test_full_tick_sunday_dispatches_and_completes_weekly_review(h):
    """End-to-end: Sunday scan → event → dispatched event run → completed with verified steps."""
    _rule(h, "workflow:weekly_review", enabled=True, max_level=1)
    result = scheduler.tick(h.db, now=SUNDAY, user_id=h.uid)
    user_summary = result["users"][str(h.uid)]
    assert result["errors"] == []
    assert user_summary["events_scanned"]["by_type"] == {"weekly_review_due": 1}
    assert user_summary["events_dispatched"]["dispatched"] == 1
    assert user_summary["run_started"]["started"] is True
    assert user_summary["run_started"]["status"] == "completed"

    run_rows = _runs(h)
    assert len(run_rows) == 1
    run = run_rows[0]
    assert run.workflow_key == "weekly_review" and run.trigger == "event" and run.status == "completed"
    steps = _steps(h, int(run.id))
    assert [s.tool for s in steps] == ["weekly.review", "analytics.summary", "weekly.draft_next"]
    assert all(s.status == "done" and json.loads(s.verified_json)["ok"] is True for s in steps)
    weekly = _events(h, event_type="weekly_review_due")
    assert len(weekly) == 1 and weekly[0].status == "done" and weekly[0].attempts == 1


# ---------------------------------------------------------------------------
# Gate 4 fuzz: 200 events replayed three times → 0 duplicates
# ---------------------------------------------------------------------------


def test_gate4_fuzz_200_events_replayed_three_times_zero_duplicates(h):
    _rule(h, "event:weekly_review_due", enabled=True, max_level=1)
    total_inserts = 0
    for index in range(200):
        key = f"weekly:2026-W{index + 1:03d}"
        payload = {"iso_week": f"2026-W{index + 1:03d}", "date": "2026-12-27"}

        def attempt(index=index, key=key, payload=payload):
            return events.emit_event(
                h.db,
                user_id=h.uid,
                event_type="weekly_review_due",
                source_type="weekly_review",
                source_id=index + 1,
                dedupe_key=key,
                payload=payload,
                now=NOW,
            )

        # replay the same event three times
        inserted = [events._write_unit(h.db, attempt) for _ in range(3)]
        assert inserted == [True, False, False]
        total_inserts += sum(1 for value in inserted if value)
    assert total_inserts == 200

    events_rows = _events(h)
    assert len(events_rows) == 200
    assert all(e.status == "new" for e in events_rows)

    dispatched = events.dispatch_new_events(h.db, h.uid, now=NOW)
    assert dispatched["attempted"] == 200 and dispatched["dispatched"] == 200
    assert dispatched["failed"] == 0 and dispatched["dead"] == 0

    run_rows = _runs(h)
    assert len(run_rows) == 200
    # exactly one action per event: no duplicate run for any event id
    event_ids_per_run: list[int] = []
    for run in run_rows:
        params = json.loads(run.params_json)
        event_ids_per_run.append(int(params["event_id"]))
        assert run.trigger == "event" and run.workflow_key == "weekly_review"
        assert run.status == "queued"
    assert len(event_ids_per_run) == 200 and len(set(event_ids_per_run)) == 200

    # Re-playing the dispatch produces no second action (0 duplicates).
    replay = events.dispatch_due_events(h.db, h.uid, now=NOW)
    assert replay["attempted"] == 0 and replay["dispatched"] == 0
    assert len(_runs(h)) == 200
    assert all(e.status == "done" and e.attempts == 1 for e in _events(h))

    # snapshot counts (events table + runs) for the log
    snapshot = {
        "events_total": h.db.query(AutomationEvent).filter(AutomationEvent.user_id == h.uid).count(),
        "business_events": len(events_rows),
        "done": len(_events(h, status="done")),
        "failed": len(_events(h, status="failed")),
        "dead": len(_events(h, status="dead")),
        "scan_cursor_rows": len(_cursor_rows(h)),
        "workflow_runs": len(run_rows),
        "workflow_steps": h.db.query(WorkflowStep).filter(WorkflowStep.user_id == h.uid).count(),
    }
    assert snapshot == {
        "events_total": 200,  # 200 business events, no scan scan ran in this fuzz
        "business_events": 200,
        "done": 200,
        "failed": 0,
        "dead": 0,
        "scan_cursor_rows": 0,
        "workflow_runs": 200,
        "workflow_steps": 600,
    }


# ---------------------------------------------------------------------------
# Retry helper and payload privacy sweep
# ---------------------------------------------------------------------------


def test_retry_locked_only_retries_database_locked(h):
    from sqlalchemy.exc import OperationalError

    calls: list[int] = []

    def locked_then_ok():
        calls.append(len(calls) + 1)
        if len(calls) < 3:
            raise OperationalError("BEGIN IMMEDIATE", {}, Exception("database is locked"))
        return "ok"

    assert events._retry_locked(h.db, locked_then_ok, attempts=3, base_delay=0.01) == "ok"
    assert len(calls) == 3

    calls.clear()

    def other_error():
        calls.append(1)
        raise OperationalError("SELECT", {}, Exception("no such table: anything"))

    with pytest.raises(OperationalError):
        events._retry_locked(h.db, other_error, attempts=3, base_delay=0.01)
    assert len(calls) == 1  # not a lock error: no retry


def test_all_scanned_payloads_hold_ids_and_dates_only(h):
    course = _course(h)
    _assignment(h, course, due=TODAY + timedelta(days=1), title="SECRET TITLE")
    _exam(h, course, day=TODAY + timedelta(days=2), title="SECRET EXAM")
    _task(h, due=TODAY - timedelta(days=1), title="SECRET TASK")
    events.scan_events(h.db, h.uid, now=NOW)
    events.scan_events(h.db, h.uid, now=NOW)  # baselines exist
    _assignment(h, course, due=TODAY + timedelta(days=90), title="SECRET NEW")
    practice = PracticeInteraction(
        user_id=h.uid, question_id=1, topic_id=1, status="answered", answered_at=NOW + timedelta(hours=1)
    )
    plan = StudyPlan(user_id=h.uid, subject="Math", weeks_json="[]", updated_at=NOW + timedelta(hours=1))
    h.db.add_all([practice, plan])
    h.db.commit()
    events.scan_events(h.db, h.uid, now=NOW + timedelta(hours=2))

    business = _events(h)
    assert business, "expected scanned events"
    for event in business:
        payload = json.loads(event.payload_json or "{}")
        assert isinstance(payload, dict)
        assert "SECRET" not in (event.payload_json or "").upper()
        assert "SECRET" not in (event.last_error or "").upper()
        # values are ints, ISO date/datetime strings or closed type names only
        for value in payload.values():
            assert value is None or isinstance(value, (int, str))


# ---------------------------------------------------------------------------
# Orchestrator rulings A-21 / A-22 / A-23 and frozen P9-F public names
# ---------------------------------------------------------------------------


def test_a21_queued_cancel_public_helper_and_transition_edge(h):
    """A-21: queued -> cancelled is a legal edge with a public runs helper (runs.py)."""
    assert "cancelled" in runs.RUN_TRANSITIONS["queued"]
    assert "queued" in runs.RUN_SOURCE_STATUSES["cancelled"]
    assert "cancel_queued" in runs.__all__ and callable(runs.cancel_queued)

    steps = [{"tool": "tasks.overdue", "inputs": {}}]
    run_a = runs.create_run(
        h.db, user_id=h.uid, workflow_key="missed_task_recovery", steps=steps, trigger="event", template_version_hash=TEMPLATE
    )
    cancelled = runs.cancel_queued(h.db, h.uid, int(run_a.id), now=NOW)
    assert cancelled.status == "cancelled"
    assert cancelled.lease_owner is None and cancelled.lease_until is None

    # cancel() also accepts a queued run directly (A-21 extends the edge, not only the helper).
    run_b = runs.create_run(
        h.db, user_id=h.uid, workflow_key="missed_task_recovery", steps=steps, trigger="event", template_version_hash=TEMPLATE
    )
    assert runs.cancel(h.db, h.uid, int(run_b.id), now=NOW).status == "cancelled"

    # cancel_queued refuses a non-queued run (409 RunTransitionError) and never touches it.
    run_c = runs.create_run(
        h.db, user_id=h.uid, workflow_key="missed_task_recovery", steps=steps, trigger="user", template_version_hash=TEMPLATE
    )
    assert runs.claim_planning(h.db, int(run_c.id), user_id=h.uid, now=NOW) is True
    assert runs.transition(h.db, int(run_c.id), "running", expected_from=("planning",), user_id=h.uid, now=NOW) is True
    with pytest.raises(runs.RunTransitionError) as exc:
        runs.cancel_queued(h.db, h.uid, int(run_c.id), now=NOW)
    assert exc.value.status_code == 409
    assert runs.get_run(h.db, int(run_c.id), user_id=h.uid).status == "running"


def test_a22_source_scoped_dedupe_keys_prevent_cross_table_collisions(h):
    """A-22 regression: same numeric ids in different source tables never collide."""
    events.scan_events(h.db, h.uid, now=NOW)  # baseline cursors
    ts = NOW + timedelta(hours=1)

    # plan tables: both first rows have id 1 AND the same timestamp
    plan = StudyPlan(user_id=h.uid, subject="Math", weeks_json="[]", updated_at=ts)
    roadmap = Roadmap(user_id=h.uid, subject_id=1, plan_json="{}", status="active", created_at=ts)
    # assessment tables: all three first rows have id 1
    practice = PracticeInteraction(
        user_id=h.uid, question_id=1, topic_id=1, status="answered", answered_at=NOW + timedelta(hours=2)
    )
    mock = MockTestAttempt(
        user_id=h.uid, mock_test_id=1, started_at=NOW + timedelta(hours=1), finished_at=NOW + timedelta(hours=2), score=1, total=2
    )
    attempt = QuizAttempt(
        user_id=h.uid, quiz_id=1, answers=[], score=1, total_questions=2, created_at=NOW + timedelta(hours=2)
    )
    h.db.add_all([plan, roadmap, practice, mock, attempt])
    h.db.commit()
    assert (plan.id, roadmap.id) == (1, 1)
    assert (practice.id, mock.id, attempt.id) == (1, 1, 1)

    events.scan_events(h.db, h.uid, now=NOW + timedelta(hours=3))
    plan_keys = {e.dedupe_key for e in _events(h, event_type="study_plan_changed")}
    assert plan_keys == {
        f"plan:study_plan:1:{ts.isoformat()}",
        f"plan:roadmap:1:{ts.isoformat()}",
    }
    assess_keys = {e.dedupe_key for e in _events(h, event_type="assessment_completed")}
    assert assess_keys == {"assessment:practice:1", "assessment:mock:1", "assessment:exam:1"}
    # replay stays a no-op under the source-scoped keys
    assert events.scan_events(h.db, h.uid, now=NOW + timedelta(hours=4))["inserted"] == 0


def test_a23_event_workflows_map_is_frozen_and_drives_dispatch(h):
    """A-23: the EVENT_WORKFLOWS safe-default map is frozen and dispatch uses it."""
    expected = {
        "deadline_approaching": "daily_startup",
        "task_overdue": "missed_task_recovery",
        "academic_record_added": "daily_startup",
        "assessment_completed": "adaptive_study_planning",
        "study_plan_changed": "adaptive_study_planning",
        "weekly_review_due": "weekly_review",
    }
    assert events.EVENT_WORKFLOWS == expected
    for event_type, workflow_key in expected.items():
        assert workflow_key in registry.WORKFLOW_KEYS
        assert events.rule_scopes_for_event(event_type) == (
            f"event:{event_type}",
            f"workflow:{workflow_key}",
        )

    payloads = {
        "deadline_approaching": {"type": "assignment", "id": 1, "due_date": "2026-12-29"},
        "task_overdue": {"task_id": 1, "due_date": "2026-12-27"},
        "academic_record_added": {"type": "assignment", "id": 2, "due_date": "2027-03-01"},
        "assessment_completed": {"type": "practice", "id": 1},
        "study_plan_changed": {"type": "study_plan", "id": 1, "updated_at": "2026-12-28T00:00:00"},
        "weekly_review_due": {"iso_week": "2026-W52", "date": "2026-12-27"},
    }
    for index, event_type in enumerate(expected):
        key = f"a23:{event_type}"

        def emit(event_type=event_type, key=key, index=index):
            return events.emit_event(
                h.db,
                user_id=h.uid,
                event_type=event_type,
                source_type="test",
                source_id=index + 1,
                dedupe_key=key,
                payload=payloads[event_type],
                now=NOW,
            )

        assert events._write_unit(h.db, emit) is True
    for workflow_key in sorted(set(expected.values())):
        _rule(h, f"workflow:{workflow_key}", enabled=True, max_level=2)

    out = events.dispatch_new_events(h.db, h.uid, now=NOW)
    assert out["dispatched"] == 6 and out["failed"] == 0 and out["dead"] == 0
    runs_by_event = {
        json.loads(run.params_json)["event_type"]: run.workflow_key for run in _runs(h)
    }
    assert runs_by_event == expected
    assert len(_runs(h)) == 6 and all(r.status == "queued" and r.trigger == "event" for r in _runs(h))


def test_frozen_public_names_manual_retry_list_events_and_scan_cursor_constant(h):
    """P9-F contract names are explicit defs on the events module."""
    import inspect

    assert events.retry_event is events.manual_retry
    assert callable(events.list_events)
    assert inspect.isfunction(events.manual_retry) and events.manual_retry.__name__ == "manual_retry"
    assert inspect.isfunction(events.list_events) and events.list_events.__name__ == "list_events"
    assert list(inspect.signature(events.manual_retry).parameters)[:3] == ["db", "user_id", "event_id"]
    list_params = inspect.signature(events.list_events).parameters
    assert list(list_params)[:2] == ["db", "user_id"]
    assert "status" in list_params and "include_scan_cursors" in list_params
    assert events.SCAN_CURSOR_EVENT_TYPE == "scan_cursor"
    for name in ("manual_retry", "retry_event", "list_events", "SCAN_CURSOR_EVENT_TYPE", "EVENT_WORKFLOWS"):
        assert name in events.__all__

    # manual_retry resets a dead letter through the frozen name and returns the row.
    dead = _direct_event(h, dedupe_key="weekly:2026-W40", status="dead", attempts=3, last_error="boom")
    row = events.manual_retry(h.db, h.uid, int(dead.id), now=NOW)
    assert row.id == dead.id and row.status == "new" and row.attempts == 0
    rows = events.list_events(h.db, h.uid)
    assert [int(r.id) for r in rows] == [int(dead.id)]


def test_f5_events_write_unit_does_not_roll_back_caller_owned_transaction(h):
    from sqlalchemy import text

    db = h.db
    db.execute(text("BEGIN IMMEDIATE"))
    task = Task(title="F5 events caller work", due_date=None, status="Not started", user_id=h.uid)
    db.add(task)
    db.flush()
    assert db.connection().connection.dbapi_connection.in_transaction is True

    def boom():
        raise RuntimeError("caller-owned unit failure")

    with pytest.raises(RuntimeError):
        events._write_unit(db, boom)

    # F5: started=False -> no rollback; the caller's pending work survives
    assert db.connection().connection.dbapi_connection.in_transaction is True
    assert db.query(Task).filter_by(id=task.id).one().title == "F5 events caller work"
    db.rollback()
