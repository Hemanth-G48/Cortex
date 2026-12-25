"""P6-08: read-only learner-state facade (``services/kb/learner_state.py``).

The facade computes nothing itself: it must agree with ``mastery.topic_gate`` and must not write.
Synthetic user, topics and events only.
"""
from __future__ import annotations

from datetime import date, datetime

from app.models import CurriculumSubject, LearningEvent, Topic, User
from app.services.kb import learner_state
from app.services.kb import mastery as mastery_service
from app.services.kb.mastery import log_event


def _user(db, tag: str) -> int:
    user = User(name=tag, username=tag, email=f"{tag}@example.test", password_hash="x", role="student")
    db.add(user)
    db.commit()
    return user.id


def _topic(db, uid: int, name: str, knowledge_type: str = "memory") -> Topic:
    subject = db.query(CurriculumSubject).first()
    topic = Topic(
        user_id=uid, subject_id=subject.id, name=name, normalized_name=name.lower(),
        status="confirmed", knowledge_type=knowledge_type,
    )
    db.add(topic)
    db.commit()
    return topic


def _set_day(db, event_id: int, day: date) -> None:
    db.query(LearningEvent).filter(LearningEvent.id == event_id).update(
        {LearningEvent.created_at: datetime(day.year, day.month, day.day, 12, 0, 0)}
    )


def test_p6_learner_state_matches_gate(db_session):
    uid = _user(db_session, "state_user")
    topic = _topic(db_session, uid, "Paging")
    for attempt_id, day, value in ((1, date(2026, 12, 14), 1.0), (2, date(2026, 12, 14), 1.0),
                                   (3, date(2026, 12, 15), 0.0)):
        event = log_event(
            db_session, uid, event_type="quiz", topic_id=topic.id, value=value,
            source_type="mock_attempt", source_id=attempt_id, evidence_kind="observed",
            event_key=f"mock_item:{attempt_id}:{300 + attempt_id}",
        )
        _set_day(db_session, event.id, day)
    db_session.commit()

    state = learner_state.topic_state(db_session, uid, topic.id)
    gate = mastery_service.topic_gate(db_session, uid, db_session.get(Topic, topic.id))
    for key in ("stage", "cleared", "n_raw", "n_days", "n_items", "reason"):
        assert state[key] == gate[key], key
    assert state["n_raw"] == 3 and state["n_items"] == 3 and state["n_days"] == 2


def test_p6_learner_state_writes_nothing(db_session):
    uid = _user(db_session, "readonly_user")
    topic = _topic(db_session, uid, "Scheduling")
    log_event(db_session, uid, event_type="quiz", topic_id=topic.id, value=1.0)
    db_session.commit()

    learner_state.topic_state(db_session, uid, topic.id)
    learner_state.subject_states(db_session, uid, topic.subject_id)
    assert not db_session.new
    assert not db_session.dirty
    assert not db_session.deleted


def test_p6_last_successful_review_is_latest_grade_three_or_more(db_session):
    uid = _user(db_session, "review_user")
    topic = _topic(db_session, uid, "Caching")
    good = log_event(db_session, uid, event_type="revision", topic_id=topic.id, value=3 / 5.0)
    _set_day(db_session, good.id, date(2026, 12, 10))
    later_bad = log_event(db_session, uid, event_type="revision", topic_id=topic.id, value=2 / 5.0)
    _set_day(db_session, later_bad.id, date(2026, 12, 12))
    db_session.commit()
    state = learner_state.topic_state(db_session, uid, topic.id)
    assert state["last_successful_review"].startswith("2026-12-10")
    # Self-ratings never move the gate.
    assert state["n_raw"] == 0
    # P6-09 fills the placeholders: self-ratings alone leave the topic not assessed, confidence 0.
    assert state["state"] == "not_assessed" and state["confidence"] == 0.0


def test_p6_subject_states_lists_topics_of_subject(db_session):
    uid = _user(db_session, "subject_user")
    first = _topic(db_session, uid, "Locks")
    second = _topic(db_session, uid, "Latches")
    db_session.commit()
    rows = learner_state.subject_states(db_session, uid, first.subject_id)
    assert {r["topic_id"] for r in rows} >= {first.id, second.id}
