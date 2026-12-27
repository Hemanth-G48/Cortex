"""F4 + F7: exam dates reach the Phase 6 planner through one resolver, on the owner's day.

Pinned owner clock and TZ=UTC process (the owner is Asia/Kolkata, so 19:00 UTC is already the next owner day).
Fails before the fix: exam resolution split between forecast and plans, host-zone ``date.today()``, no due date on
proposed sessions, no exam-window pull ahead of a higher-scored topic. The ordering guard passes before and after.
"""

from __future__ import annotations

import time as systime
from datetime import date, datetime, time, timedelta

import pytest

from app.models import Course, CurriculumSubject, Exam, SubjectProfile
from app.services.kb import day_window, plans
from app.services.kb import roadmap_schedule as rs
from app.services.kb import study_priority as sp
from app.services.kb.day_window import local_today
from app.services.kb.forecast import _exam_days
from test_p6_study_priority import D1, D2, D3, LEARNING, _observed, _plan, _topic, _user


@pytest.fixture
def utc_process(monkeypatch):
    """Run the process in UTC so the process day and the owner's day can differ."""
    monkeypatch.setenv("TZ", "UTC")
    systime.tzset()
    yield
    monkeypatch.undo()
    systime.tzset()


def _two_subjects(db, uid, exam_date: date):
    """Subject 1 has no exam; subject 2 has one exam on ``exam_date`` through its course."""
    s1 = db.query(CurriculumSubject).first()
    s2 = CurriculumSubject(program_id=s1.program_id, name="Exam subject", code="EXM-F4")
    db.add(s2)
    db.commit()
    course = Course(title="Exam course", user_id=uid, curriculum_subject_id=s2.id)
    db.add(course)
    db.flush()
    exam = Exam(title="Final", course_id=course.id, date=exam_date)
    db.add(exam)
    db.commit()
    return s1, s2, exam


# --- F7: owner day, not process day -----------------------------------------------------------------


def test_exam_days_counts_from_owner_day_not_process_day(db_session, monkeypatch, utc_process):
    db = db_session
    utc_day = date.today()  # the process day, under TZ=UTC
    instant = datetime.combine(utc_day, time(19, 0))  # 00:30 of utc_day+1 in Asia/Kolkata
    monkeypatch.setattr(day_window, "utcnow", lambda: instant)
    assert local_today() == utc_day + timedelta(days=1)  # precondition: owner is a day ahead of the process

    uid = _user(db, "exz")
    _, s2, exam = _two_subjects(db, uid, utc_day + timedelta(days=1))  # the exam is on the owner's today
    assert _exam_days(db, uid, s2.id) == 0


def test_exam_prep_date_uses_owner_day_not_process_day(db_session, monkeypatch, utc_process):
    db = db_session
    utc_day = date.today()
    instant = datetime.combine(utc_day, time(19, 0))
    monkeypatch.setattr(day_window, "utcnow", lambda: instant)

    uid = _user(db, "exzp")
    _, s2, exam = _two_subjects(db, uid, utc_day + timedelta(days=3))
    profile = SubjectProfile(user_id=uid, curriculum_subject_id=s2.id, status="confirmed")
    db.add(profile)
    db.commit()
    prep = plans.generate_exam_prep(db, uid, profile)
    assert prep["days_left"] == 2  # owner today is utc_day+1, exam utc_day+3


# --- F4: one resolver for both generators -----------------------------------------------------------


def test_exam_prep_takes_exam_date_from_course_link(db_session):
    db = db_session
    uid = _user(db, "exp")
    exam_day = local_today() + timedelta(days=5)
    _, s2, exam = _two_subjects(db, uid, exam_day)
    profile = SubjectProfile(user_id=uid, curriculum_subject_id=s2.id, status="confirmed")
    db.add(profile)
    db.commit()
    prep = plans.generate_exam_prep(db, uid, profile)  # no exam_id: the resolver must find the course exam
    assert prep["exam_id"] == exam.id
    assert prep["exam_date"] == exam_day.isoformat()
    assert prep["days_left"] == 5


# --- F4: exam proximity in ordering and due dates of proposed sessions -------------------------------


def test_exam_subject_weak_topic_orders_before_equal_weak_topic(db_session):
    """Guard: already true before the fix (study_priority lifts the exam subject). Must stay true."""
    db = db_session
    uid = _user(db, "exo")
    s1, s2, _ = _two_subjects(db, uid, local_today() + timedelta(days=5))
    plain, exam_topic = _topic(db, uid, s1.id, "PlainWeak"), _topic(db, uid, s2.id, "ExamWeak")
    _observed(db, uid, plain, LEARNING)
    _observed(db, uid, exam_topic, LEARNING)
    plan = _plan(db, uid, [("Study PlainWeak", ["PlainWeak"]), ("Study ExamWeak", ["ExamWeak"])])
    assert [t.title for t in rs._ordered_tasks(db, plan, ranked=True)] == ["Study ExamWeak", "Study PlainWeak"]


def test_exam_window_topic_is_pulled_ahead_of_higher_scored_topic(db_session):
    db = db_session
    uid = _user(db, "exs")
    s1, s2, _ = _two_subjects(db, uid, local_today() + timedelta(days=5))
    plain, exam_topic = _topic(db, uid, s1.id, "PlainWeak"), _topic(db, uid, s2.id, "ExamStrong")
    _observed(db, uid, plain, LEARNING)
    _observed(db, uid, exam_topic, [(D1, 1.0), (D2, 1.0), (D3, 1.0), (D3, 1.0), (D3, 1.0)])
    scores = sp.topic_priorities(db, uid, [plain, exam_topic])
    assert scores[plain.id]["score"] > scores[exam_topic.id]["score"]  # precondition: the weak topic scores higher
    plan = _plan(db, uid, [("Study PlainWeak", ["PlainWeak"]), ("Study ExamStrong", ["ExamStrong"])])
    assert [t.title for t in rs._ordered_tasks(db, plan, ranked=True)] == ["Study ExamStrong", "Study PlainWeak"]


def test_proposed_sessions_carry_exam_due_date_only_for_exam_topics(db_session):
    db = db_session
    uid = _user(db, "exd")
    exam_day = local_today() + timedelta(days=5)
    s1, s2, _ = _two_subjects(db, uid, exam_day)
    plain, exam_topic = _topic(db, uid, s1.id, "PlainWeak"), _topic(db, uid, s2.id, "ExamWeak")
    _observed(db, uid, plain, LEARNING)
    _observed(db, uid, exam_topic, LEARNING)
    plan = _plan(db, uid, [("Study PlainWeak", ["PlainWeak"]), ("Study ExamWeak", ["ExamWeak"])])
    out = rs.build_schedule(db, plan, daily_hours=0.5)  # one 30-minute session a day
    sessions = {t["title"]: (d["date"], t) for d in out["days"] for t in d["tasks"]}
    exam_session_date, exam_task = sessions["Study ExamWeak"]
    assert exam_task["due"] == exam_day.isoformat()
    assert exam_session_date <= exam_day.isoformat()
    assert "due" not in sessions["Study PlainWeak"][1]
