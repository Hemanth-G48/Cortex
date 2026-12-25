"""P6-02: idempotent ``log_event`` via ``event_key`` (pre-check, savepoint, partial unique index).

Synthetic users and topics only, on the shared ``db_session`` fixture (temp DATABASE_URL).
"""
from __future__ import annotations

import pytest
from sqlalchemy.exc import IntegrityError

from app.models import CurriculumSubject, LearningEvent, Topic, User
from app.services.kb import mastery as mastery_service
from app.services.kb.mastery import log_event


def _user(db, tag: str) -> int:
    user = User(name=tag, username=tag, email=f"{tag}@example.test", password_hash="x", role="student")
    db.add(user)
    db.commit()
    return user.id


def _topic(db, uid: int, name: str = "Parsing") -> int:
    subject = db.query(CurriculumSubject).first()
    topic = Topic(
        user_id=uid, subject_id=subject.id, name=name,
        normalized_name=name.lower(), status="confirmed",
    )
    db.add(topic)
    db.commit()
    return topic.id


def _count(db, uid: int, key: str | None = None) -> int:
    query = db.query(LearningEvent).filter(LearningEvent.user_id == uid)
    if key is not None:
        query = query.filter(LearningEvent.event_key == key)
    return query.count()


def test_p6_log_event_duplicate_key_writes_nothing(db_session):
    uid = _user(db_session, "dupe_user")
    tid = _topic(db_session, uid)
    keys = [f"mock_item:1:{i}" for i in range(100)]
    first = [
        log_event(db_session, uid, event_type="quiz", topic_id=tid, value=1.0, event_key=k)
        for k in keys
    ]
    db_session.commit()
    assert _count(db_session, uid) == 100

    # Replay all 100 keys with a different value: nothing new is written and
    # each replay returns the original row, unchanged.
    replay = [
        log_event(db_session, uid, event_type="quiz", topic_id=tid, value=0.0, event_key=k)
        for k in keys
    ]
    db_session.commit()
    assert _count(db_session, uid) == 100
    assert [r.id for r in replay] == [r.id for r in first]
    assert all(r.value == 1.0 for r in replay)


def test_p6_log_event_savepoint_handles_race(db_session, monkeypatch):
    uid = _user(db_session, "race_user")
    tid = _topic(db_session, uid)
    # Another writer commits this key after our pre-check would have run.
    winner = LearningEvent(
        user_id=uid, topic_id=tid, event_type="practice", value=1.0, event_key="practice:7",
    )
    db_session.add(winner)
    db_session.commit()

    real_lookup = mastery_service._existing_by_key
    calls = {"n": 0}

    def stale_then_real(db, user_id, event_key):
        calls["n"] += 1
        return None if calls["n"] == 1 else real_lookup(db, user_id, event_key)

    monkeypatch.setattr(mastery_service, "_existing_by_key", stale_then_real)
    got = log_event(
        db_session, uid, event_type="practice", topic_id=tid, value=0.0, event_key="practice:7",
    )
    assert got.id == winner.id
    assert _count(db_session, uid, "practice:7") == 1

    # The savepoint rollback left the outer transaction usable: a new key still writes.
    log_event(db_session, uid, event_type="practice", topic_id=tid, value=1.0, event_key="practice:8")
    db_session.commit()
    assert _count(db_session, uid) == 2


def test_p6_log_event_existing_callers_unchanged(db_session):
    """No key: no dedupe, and provenance stays NULL, exactly as before P6-02."""
    uid = _user(db_session, "legacy_user")
    tid = _topic(db_session, uid)
    a = log_event(db_session, uid, event_type="study", topic_id=tid, value=30.0)
    b = log_event(db_session, uid, event_type="study", topic_id=tid, value=30.0)
    db_session.commit()
    assert a.id != b.id
    assert _count(db_session, uid) == 2
    assert a.event_key is None and a.evidence_kind is None and a.source_type is None


def test_p6_event_key_unique_index_is_partial(db_session):
    """Two NULL keys are fine; a duplicate non-NULL key for one user is rejected by the index."""
    uid = _user(db_session, "index_user")
    tid = _topic(db_session, uid)
    db_session.add_all([
        LearningEvent(user_id=uid, topic_id=tid, event_type="study", value=1.0),
        LearningEvent(user_id=uid, topic_id=tid, event_type="study", value=2.0),
    ])
    db_session.commit()
    db_session.add(LearningEvent(user_id=uid, topic_id=tid, event_type="quiz", value=1.0, event_key="k"))
    db_session.commit()
    db_session.add(LearningEvent(user_id=uid, topic_id=tid, event_type="quiz", value=0.0, event_key="k"))
    with pytest.raises(IntegrityError):
        db_session.commit()
    db_session.rollback()
