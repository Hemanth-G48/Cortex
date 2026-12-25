"""P6-16: retention is shown, never applied (spec 4.3, ground rule 3: no time-based decay of mastery).

Behaviour under test: ``revision.revision_state`` (new ``retention`` from FSRS retrievability) and the
``retention`` field of ``learner_state.topic_state``. Retention is a display value: it must not change the
state, the gate or the evidence counts, and a 120-day idle period must leave them as they were.
Existing ``test_kb_revision.py`` and ``test_p6_learner_state.py`` do not cover retention.
Synthetic user, topic and events only.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta

from app.models import CurriculumSubject, LearningEvent, Topic, User
from app.services.kb import learner_state
from app.services.kb import mastery as mastery_service
from app.services.kb import mastery_policy
from app.services.kb import revision as revision_service
from app.services.kb.mastery import log_event

START = datetime(2026, 1, 5, 12, 0, 0)
GATE_FIELDS = ("state", "stage", "cleared", "cleared_by", "n_raw", "n_days", "n_items", "confidence", "reason")


def _setup(db):
    user = User(name="ret", username="ret", email="ret@example.test", password_hash="x", role="student")
    db.add(user)
    db.commit()
    subject = db.query(CurriculumSubject).first()
    topic = Topic(user_id=user.id, subject_id=subject.id, name="Caching", normalized_name="caching",
                  status="confirmed", knowledge_type="memory")
    db.add(topic)
    db.commit()
    return user.id, topic


def _observe(db, uid: int, topic: Topic, days: int) -> None:
    for i in range(days):
        ev = log_event(db, uid, event_type="quiz", topic_id=topic.id, value=1.0, event_key=f"ret:{i}",
                       evidence_kind="observed")
        db.flush()
        db.query(LearningEvent).filter(LearningEvent.id == ev.id).update(
            {LearningEvent.created_at: START + timedelta(days=i)}
        )
    db.commit()


def _gate_view(payload: dict) -> dict:
    return {k: payload[k] for k in GATE_FIELDS}


def test_p6_retention_none_without_review_history(db_session):
    db = db_session
    uid, topic = _setup(db)
    assert learner_state.topic_state(db, uid, topic.id)["retention"] is None  # no schedule at all
    revision_service.first_review(db, uid, topic)  # entered, never reviewed
    db.commit()
    assert revision_service.revision_state(db, uid, topic.id)["retention"] is None
    assert learner_state.topic_state(db, uid, topic.id)["retention"] is None


def test_p6_retention_does_not_change_state(db_session):
    db = db_session
    uid, topic = _setup(db)
    _observe(db, uid, topic, 4)
    before = learner_state.topic_state(db, uid, topic.id)
    assert before["retention"] is None

    revision_service.apply_review(db, uid, topic, 5, reviewed_at=START + timedelta(days=5))
    db.commit()
    now = START + timedelta(days=9)
    after = learner_state.topic_state(db, uid, topic.id, now=now)
    assert 0.0 < after["retention"] < 1.0
    assert _gate_view(after) == _gate_view(before)  # a self-rated review adds retention, not mastery

    # Retention itself falls with time since the last review; the state does not follow it.
    later = learner_state.topic_state(db, uid, topic.id, now=START + timedelta(days=200))
    assert later["retention"] < after["retention"]
    assert _gate_view(later) == _gate_view(before)


def test_p6_inactivity_leaves_mastery_unchanged(db_session, monkeypatch):
    """Move the clock 120 days with no new events: state, gate and counts are identical."""
    db = db_session
    uid, topic = _setup(db)
    _observe(db, uid, topic, 5)
    revision_service.apply_review(db, uid, topic, 4, reviewed_at=START + timedelta(days=6))
    db.commit()
    t0 = START + timedelta(days=7)
    before = learner_state.topic_state(db, uid, topic.id, now=t0)

    class _LaterDate(date):
        @classmethod
        def today(cls):
            return date(2026, 1, 12) + timedelta(days=120)

    monkeypatch.setattr(mastery_policy, "date", _LaterDate)
    monkeypatch.setattr(mastery_service, "utcnow", lambda: t0 + timedelta(days=120))
    events_before = db.query(LearningEvent).filter(LearningEvent.user_id == uid).count()
    after = learner_state.topic_state(db, uid, topic.id, now=t0 + timedelta(days=120))
    assert _gate_view(after) == _gate_view(before)
    assert after["retention"] < before["retention"]  # only the display value moved
    assert db.query(LearningEvent).filter(LearningEvent.user_id == uid).count() == events_before
