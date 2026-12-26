"""P6-15: review priority with an explanation (``services/kb/revision.py`` ``revision_priority`` and its use in ``revision_queue``).

The priority orders the due list. It never touches FSRS intervals, and study minutes are not an input.
Existing ``test_kb_revision.py`` has no ordering test. Synthetic users, topics, exams and events only.
"""
from __future__ import annotations

import inspect
from datetime import date, datetime, time, timedelta

from app.models import Course, CurriculumSubject, Exam, RevisionSchedule, Topic, TopicDependency, User
from app.services.kb import revision as revision_service
from app.services.kb.mastery import log_event
from app.services.kb.revision import revision_priority

TODAY = date(2026, 6, 10)


def _p(overdue=0, state=None, gaps=0, exam=None) -> dict:
    return revision_priority({"overdue_days": overdue}, state, gaps, exam)


def test_p6_priority_orders_exam_then_gap():
    near_exam, far_exam = _p(exam=3), _p(exam=45)
    gap = _p(gaps=2)
    plain = _p()
    assert near_exam["priority"] > gap["priority"] > plain["priority"]
    assert far_exam["priority"] == plain["priority"]  # an exam beyond 30 days adds nothing
    assert _p(exam=3)["priority"] > _p(exam=20)["priority"]
    # With the same exam distance, the review with an unmet prerequisite goes first; a weaker state too.
    assert _p(exam=5, gaps=1)["priority"] > _p(exam=5)["priority"]
    assert _p(state="learning")["priority"] > _p(state="proficient")["priority"] > _p(state="strong")["priority"]
    assert _p(overdue=10)["priority"] > _p(overdue=2)["priority"]


def test_p6_priority_reason_non_empty():
    assert _p()["reason"]  # nothing special: still explained
    full = _p(overdue=4, state="developing", gaps=2, exam=6)
    for fragment in ("overdue 4 days", "developing", "2 unmet prerequisites", "exam in 6 days"):
        assert fragment in full["reason"]
    assert _p(state=None)["priority"] == 0.0  # an unknown state adds nothing


def test_p6_priority_ignores_study_minutes(db_session):
    assert "minutes" not in " ".join(inspect.signature(revision_priority).parameters)
    db = db_session
    user = User(name="prio", username="prio", email="prio@example.test", password_hash="x", role="student")
    db.add(user)
    db.commit()
    subject = db.query(CurriculumSubject).first()
    ids = []
    for i, name in enumerate(["Alpha", "Beta"]):
        t = Topic(user_id=user.id, subject_id=subject.id, name=name, normalized_name=name.lower(), status="confirmed")
        db.add(t)
        db.flush()
        db.add(RevisionSchedule(user_id=user.id, topic_id=t.id, interval_days=1, ease=2.5, repetitions=0,
                                due_date=datetime.combine(TODAY - timedelta(days=2), time(9, 0))))
        ids.append(t.id)
    db.commit()
    before = revision_service.revision_queue(db, user.id, on=TODAY)["due"]
    for _ in range(12):  # lots of study time on the second topic
        log_event(db, user.id, event_type="study", topic_id=ids[1], value=60.0)
        log_event(db, user.id, event_type="session", topic_id=ids[1], value=25.0)
    db.commit()
    after = revision_service.revision_queue(db, user.id, on=TODAY)["due"]
    assert [(i["topic_id"], i["priority"]) for i in after] == [(i["topic_id"], i["priority"]) for i in before]


def test_p6_queue_orders_by_priority_and_keeps_fsrs_state(db_session):
    """A review with an unmet prerequisite and a near exam goes first, even though it fell due later."""
    db = db_session
    user = User(name="prio2", username="prio2", email="prio2@example.test", password_hash="x", role="student")
    db.add(user)
    db.commit()
    uid = user.id
    subject = db.query(CurriculumSubject).first()
    names = ["Plain", "Gapped", "Prereq"]
    topics = {}
    for name in names:
        t = Topic(user_id=uid, subject_id=subject.id, name=name, normalized_name=name.lower(), status="confirmed")
        db.add(t)
        db.flush()
        topics[name] = t.id
    db.add(TopicDependency(user_id=uid, subject_id=subject.id, prereq_topic_id=topics["Prereq"],
                           postreq_topic_id=topics["Gapped"], provenance="manual"))
    for name, days_ago in (("Plain", 2), ("Gapped", 1)):  # Plain fell due earlier
        db.add(RevisionSchedule(user_id=uid, topic_id=topics[name], interval_days=3, ease=2.5, repetitions=2,
                                stability=4.0, difficulty=5.0, state=2,
                                due_date=datetime.combine(TODAY - timedelta(days=days_ago), time(9, 0))))
    db.commit()
    snapshot = [(r.topic_id, r.stability, r.difficulty, r.interval_days, r.due_date) for r in db.query(RevisionSchedule).all()]

    queue = revision_service.revision_queue(db, uid, on=TODAY)["due"]
    assert [i["topic_name"] for i in queue] == ["Gapped", "Plain"]
    assert "1 unmet prerequisite" in queue[0]["priority_reason"] and queue[0]["priority"] > queue[1]["priority"]

    # An exam in 4 days for the subject lifts both; the order still follows the gap.
    course = Course(title="Synthetic course", user_id=uid, curriculum_subject_id=subject.id)
    db.add(course)
    db.flush()
    db.add(Exam(title="Final", course_id=course.id, date=date.today() + timedelta(days=4)))
    db.commit()
    queue = revision_service.revision_queue(db, uid, on=TODAY)["due"]
    assert all("exam in 4 days" in i["priority_reason"] for i in queue)
    assert [i["topic_name"] for i in queue] == ["Gapped", "Plain"]
    # Ordering reads; FSRS state and stored dates are exactly as they were.
    assert [(r.topic_id, r.stability, r.difficulty, r.interval_days, r.due_date) for r in db.query(RevisionSchedule).all()] == snapshot
