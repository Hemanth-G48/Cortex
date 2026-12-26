"""P6-30: daily loop assembly in ``today_overview`` (``services/kb/today.py``).

Existing keys are unchanged. New keys are additive: ``priority_topics`` (P6-18 order), ``due_revisions`` (P6-14 queue,
no duplicates), ``upcoming_assessments``, ``weak_areas`` (reuses ``weekly_review._weak_topics``) and ``progress``
(today and this week). Synthetic users, topics and events only; no model calls.
"""
from __future__ import annotations

from datetime import date, datetime, time, timedelta

from app.config import settings
from app.models import Course, CurriculumSubject, Exam, RevisionSchedule, Topic, User
from app.services.kb import weekly_review
from app.services.kb.day_window import local_today
from app.services.kb.mastery import log_event
from app.services.kb.revision import revision_queue
from app.services.kb.today import today_overview

OLD_TOP = {"date", "day_name", "morning", "evening", "review", "carry_over", "captured_today_count"}
OLD_MORNING = {"reviews_due", "next_actions", "schedule", "deadlines", "captured_documents"}
OLD_EVENING = {"focus_minutes", "pomodoros", "journal", "daily"}
NEW_KEYS = {"priority_topics", "due_revisions", "upcoming_assessments", "weak_areas", "progress"}


def _user(db, tag="dl") -> int:
    user = User(name=tag, username=tag, email=f"{tag}@example.test", password_hash="x", role="student")
    db.add(user)
    db.commit()
    return user.id


def _topic(db, uid, subject_id, name) -> Topic:
    topic = Topic(user_id=uid, subject_id=subject_id, name=name, normalized_name=name.lower(), status="confirmed")
    db.add(topic)
    db.commit()
    return topic


def _due(db, uid, topic, days_ago: int) -> None:
    """A revision schedule for ``topic`` whose due date is ``days_ago`` days before today."""
    due = datetime.combine(local_today() - timedelta(days=days_ago), time(12, 0))
    db.add(RevisionSchedule(user_id=uid, topic_id=topic.id, interval_days=1, ease=2.5, repetitions=1, due_date=due))
    db.commit()


def _world(db):
    uid = _user(db)
    subject = db.query(CurriculumSubject).first()
    topics = [_topic(db, uid, subject.id, n) for n in ("Alpha", "Beta", "Gamma")]
    _due(db, uid, topics[0], 1)
    _due(db, uid, topics[1], 2)
    return uid, subject, topics


def test_p6_today_old_keys_unchanged(db_session):
    db = db_session
    uid, _subject, _topics = _world(db)
    out = today_overview(db, uid, local_today())
    assert OLD_TOP <= set(out)
    assert OLD_MORNING <= set(out["morning"])
    assert OLD_EVENING <= set(out["evening"])
    assert out["date"] == local_today().isoformat()
    assert isinstance(out["captured_today_count"], int)
    assert isinstance(out["evening"]["focus_minutes"], (int, float))
    # The old reviews_due keeps its meaning: the revision queue's due list for today.
    expected = [i["schedule_id"] for i in revision_queue(db, uid, on=local_today())["due"]]
    assert [i["schedule_id"] for i in out["morning"]["reviews_due"]] == expected


def test_p6_today_no_duplicate_revision_items(db_session, monkeypatch):
    db = db_session
    uid, _subject, topics = _world(db)
    _due(db, uid, topics[2], 30)  # overdue past the cutoff: still listed once
    # Cap of one: only one review fits today; the overflow is re-spaced and must not appear in due_revisions.
    monkeypatch.setattr(settings, "REVISION_DAILY_CAP", 1)
    out = today_overview(db, uid, local_today())
    schedule_ids = [i["schedule_id"] for i in out["due_revisions"]]
    topic_ids = [i["topic_id"] for i in out["due_revisions"]]
    assert len(schedule_ids) == len(set(schedule_ids)) == 1
    assert len(topic_ids) == len(set(topic_ids))
    priority_ids = [i["topic_id"] for i in out["priority_topics"]]
    assert len(priority_ids) == len(set(priority_ids))


def test_p6_today_additive_keys_present(db_session):
    db = db_session
    uid, subject, topics = _world(db)
    course = Course(title="Synthetic course", user_id=uid, curriculum_subject_id=subject.id)
    db.add(course)
    db.flush()
    db.add(Exam(title="Soon", course_id=course.id, date=local_today() + timedelta(days=3)))
    db.add(Exam(title="Far away", course_id=course.id, date=local_today() + timedelta(days=60)))
    db.commit()
    for _ in range(2):
        log_event(db, uid, event_type="quiz", topic_id=topics[0].id, value=1.0, evidence_kind="observed")
    log_event(db, uid, event_type="session", topic_id=None, value=25.0)

    out = today_overview(db, uid, local_today())
    assert NEW_KEYS <= set(out)

    assert out["priority_topics"]
    assert {"topic_id", "topic_name", "score", "reason"} <= set(out["priority_topics"][0])

    assert {"schedule_id", "topic_id", "topic_name", "priority", "priority_reason"} <= set(out["due_revisions"][0])

    assert [a["title"] for a in out["upcoming_assessments"]] == ["Soon"]
    assert out["upcoming_assessments"][0]["days_until"] == 3

    assert out["weak_areas"] == weekly_review._weak_topics(db, uid)

    assert set(out["progress"]) == {"today", "week"}
    for window in ("today", "week"):
        assert set(out["progress"][window]) == {"observed_results", "sessions", "focus_minutes"}
    assert out["progress"]["today"]["observed_results"] == 2
    assert out["progress"]["today"]["sessions"] == 1
    assert out["progress"]["week"]["observed_results"] >= out["progress"]["today"]["observed_results"]
