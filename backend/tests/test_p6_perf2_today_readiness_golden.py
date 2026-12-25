"""Golden test for the Today overview and the exam-readiness route (P6 perf pass 2, branch phase6-perf2).

Records the exact ``today_overview`` payload and the ``GET /api/kb/exam-readiness/{subject_id}`` response on a
deterministic synthetic dataset, and checks them against ``tests/fixtures/p6_perf2_today_readiness_golden.json``.
Any optimisation of these read paths must leave that file byte-for-byte equal after normalisation.

The real clock is pinned to ``FROZEN_DAY`` / ``FROZEN_NOW`` for the duration of the test: several services call
``date.today()`` or ``utcnow()`` directly (review queue, exam proximity, FSRS retrievability, daily notes), so the
recorded output would otherwise change from one day to the next.

To re-record (only when an output change is intended and reviewed): ``P6_RECORD_GOLDEN=1 pytest <this file>``.
Synthetic rows only; no model calls.
"""
from __future__ import annotations

import json
import os
import sys
from datetime import date, datetime, timedelta
from pathlib import Path

import pytest

from app.models import (
    Assignment,
    Course,
    DailyScheduleItem,
    DayReview,
    Exam,
    JournalEntry,
    KbDocument,
    PomodoroSession,
    Task,
    User,
)
from app.models.grade import CourseWeight
from app.routers import kb_exam_readiness
from app.services.kb import utcnow as _kb_utcnow
from app.services.kb.today import today_overview
from test_p6_learning_analytics_golden import build_dataset

FROZEN_DAY = date(2026, 3, 2)
FROZEN_NOW = datetime(2026, 3, 2, 12, 0, 0)
GOLDEN = Path(__file__).parent / "fixtures" / "p6_perf2_today_readiness_golden.json"
SUBJECTS, TOPICS_PER_SUBJECT, EVENTS_PER_TOPIC = 3, 8, 60


class _FrozenDate(date):
    @classmethod
    def today(cls) -> date:
        return FROZEN_DAY


@pytest.fixture
def frozen_clock(monkeypatch):
    """Pin ``date.today()`` and ``utcnow()`` in every loaded ``app.*`` module (restored after the test)."""
    for name, mod in list(sys.modules.items()):
        if mod is None or not name.startswith("app."):
            continue
        if getattr(mod, "date", None) is date:
            monkeypatch.setattr(mod, "date", _FrozenDate)
        if getattr(mod, "utcnow", None) is _kb_utcnow:
            monkeypatch.setattr(mod, "utcnow", lambda: FROZEN_NOW)


def add_today_rows(db, uid: int, subject_ids: list[int]) -> None:
    """Courses with a weight, exams, deadlines, captured documents, focus sessions, journal, review and schedule."""
    d = FROZEN_DAY
    course_a = Course(title="Golden course A", user_id=uid, curriculum_subject_id=subject_ids[0], status="In progress")
    course_b = Course(title="Golden course B", user_id=uid, curriculum_subject_id=subject_ids[1], status="In progress")
    db.add_all([course_a, course_b])
    db.flush()
    db.add(CourseWeight(course_id=course_a.id, name="Final", weight=0.6))
    db.add_all([
        Exam(title="Mid A", course_id=course_a.id, date=d + timedelta(days=10)),
        Exam(title="Final B", course_id=course_b.id, date=d + timedelta(days=40)),
        Assignment(title="Essay A", course_id=course_a.id, due_date=d + timedelta(days=3), status="Not started"),
        Assignment(title="Lab B", course_id=course_b.id, due_date=d + timedelta(days=1), status="Completed"),
        Task(title="Send form", user_id=uid, due_date=d + timedelta(days=5), status="Not started"),
        Task(title="Old chore", user_id=uid, due_date=d - timedelta(days=2), status="Not started"),
        KbDocument(user_id=uid, title="Today note", path_rel="notes/today.md", doc_type="md", char_count=420,
                   quality_score=0.8, status="indexed", created_at=FROZEN_NOW - timedelta(hours=2)),
        KbDocument(user_id=uid, title="Deleted note", path_rel="notes/gone.md", doc_type="md", char_count=10,
                   status="deleted", created_at=FROZEN_NOW - timedelta(hours=1)),
        KbDocument(user_id=uid, title="Yesterday note", path_rel="notes/yday.md", doc_type="md", char_count=99,
                   status="indexed", created_at=FROZEN_NOW - timedelta(days=1)),
        PomodoroSession(user_id=uid, start_time=FROZEN_NOW - timedelta(hours=3), duration_minutes=25,
                        completed=True, task_description="Practice A"),
        PomodoroSession(user_id=uid, start_time=FROZEN_NOW - timedelta(hours=1), duration_minutes=25,
                        completed=False, task_description="Unfinished"),
        JournalEntry(user_id=uid, date=d, content="Went well", mood="good", tags="study"),
        DayReview(user_id=uid, date=d - timedelta(days=1), summary="yesterday", next_focus="S0 T1", learned="x"),
        DayReview(user_id=uid, date=d, summary="today", next_focus="S1 T2", learned="y", edited=True),
        DailyScheduleItem(user_id=uid, date=d, time_range="09:00-10:00", activity="Study S0",
                          category="Study Time", done=False),
        DailyScheduleItem(user_id=uid, date=d, time_range="08:00-08:30", activity="Lecture",
                          category="School", done=True),
    ])
    db.commit()


def snapshot(db, uid: int, subject_ids: list[int]) -> dict:
    """The Today payload and the readiness route response for every subject, as plain JSON types."""
    user = db.get(User, uid)
    out = {
        "today_overview": today_overview(db, uid, FROZEN_DAY),
        "readiness_route": {
            str(s): kb_exam_readiness.get_exam_readiness(subject_id=s, current_user=user, db=db)
            for s in subject_ids
        },
    }
    return json.loads(json.dumps(out, default=str, sort_keys=True))


def test_p6_perf2_today_and_readiness_golden_matches_recorded_output(db_session, frozen_clock):
    uid, subject_ids, _ = build_dataset(
        db_session, subjects=SUBJECTS, topics_per_subject=TOPICS_PER_SUBJECT, events_per_topic=EVENTS_PER_TOPIC,
    )
    add_today_rows(db_session, uid, subject_ids)
    actual = snapshot(db_session, uid, subject_ids)

    # The dataset must exercise every block, or the golden proves nothing.
    today = actual["today_overview"]
    assert today["morning"]["reviews_due"], "no due revisions"
    assert today["morning"]["next_actions"], "no next actions"
    assert today["morning"]["deadlines"] and today["morning"]["captured_documents"]
    assert today["morning"]["schedule"] and today["evening"]["pomodoros"] and today["evening"]["journal"]
    assert today["evening"]["focus_minutes"] > 0 and today["evening"]["daily"] is not None
    assert today["review"] and today["carry_over"]
    assert today["priority_topics"] and today["due_revisions"] and today["upcoming_assessments"]
    assert today["weak_areas"] and today["progress"]["week"]["sessions"] >= 0
    readiness = actual["readiness_route"]
    assert readiness[str(subject_ids[0])]["weighting"] == "known"
    assert readiness[str(subject_ids[0])]["days_remaining"] == 10
    assert readiness[str(subject_ids[1])]["days_remaining"] == 40
    assert any(b for r in readiness.values() for b in r["buckets"]["prerequisite_gaps"])
    assert any(r["priority_revision"] for r in readiness.values())

    if os.environ.get("P6_RECORD_GOLDEN") == "1":
        GOLDEN.parent.mkdir(parents=True, exist_ok=True)
        GOLDEN.write_text(json.dumps(actual, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    expected = json.loads(GOLDEN.read_text(encoding="utf-8"))
    assert actual == expected
