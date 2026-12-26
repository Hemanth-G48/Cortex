"""P6-09: six-state mastery label (``mastery_policy.state_for``) and the stored ``topics`` columns.

Synthetic users, topics and events only. The migration test runs on a temp COPY of an old-schema
database; ``backend/student_os.db`` is never opened.
"""
from __future__ import annotations

import sqlite3
from datetime import date, datetime
from pathlib import Path

import pytest
from sqlalchemy import create_engine, text

import app.models  # noqa: F401  (registers every model on Base.metadata)
from app import database
from app.database import Base, migrate_schema
from app.models import CurriculumSubject, LearningEvent, Topic, User
from app.services.kb import learner_state
from app.services.kb.mastery import log_event
from app.services.kb.mastery_policy import MASTERY_METHOD, STATES, state_for

W4_FIXTURE = Path(__file__).parent / "fixtures" / "w4" / "legacy_schema_ec2be26.sql"


@pytest.mark.parametrize(
    ("score", "n_raw", "n_days", "confidence", "expected"),
    [
        (0.0, 0, 0, 0.0, "not_assessed"),
        (0.9, 1, 1, 0.2, "insufficient_evidence"),
        (0.9, 2, 2, 0.4, "insufficient_evidence"),  # count gate
        (0.9, 3, 1, 0.5, "insufficient_evidence"),  # day gate
        (0.3999, 3, 2, 0.5, "learning"),
        (0.40, 3, 2, 0.5, "developing"),
        (0.5999, 3, 2, 0.5, "developing"),
        (0.60, 3, 2, 0.5, "proficient"),
        (0.7999, 3, 2, 0.5, "proficient"),
        (0.80, 5, 3, 0.60, "strong"),
        (0.80, 5, 3, 0.5999, "proficient"),  # high score, low confidence is not strong
        (1.0, 3, 2, 0.5, "proficient"),
        (1.0, 8, 4, 0.9, "strong"),
    ],
)
def test_p6_state_table_driven(score, n_raw, n_days, confidence, expected):
    assert state_for(score, n_raw, n_days, confidence) == expected
    assert expected in STATES


def test_p6_state_one_repeated_item_is_insufficient():
    """Five results of the same question are one item (W4 D-1): not enough evidence."""
    assert state_for(1.0, 5, 3, 0.9, n_items=1) == "insufficient_evidence"
    assert state_for(1.0, 5, 3, 0.9, n_items=3) == "strong"


# ---- database-backed probes (BASELINE section 5 table) ------------------------------------------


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


def _observed(db, uid, topic, results, event_type="quiz"):
    """Log one distinct-item observed event per ``(day, value)``."""
    for i, (day, value) in enumerate(results, start=1):
        event = log_event(
            db, uid, event_type=event_type, topic_id=topic.id, value=value,
            source_type="mock_attempt", source_id=i, evidence_kind="observed",
            event_key=f"mock_item:{topic.id}{i}:{900 + i}",
        )
        _set_day(db, event.id, day)
    db.commit()


D1, D2, D3 = date(2026, 12, 14), date(2026, 12, 15), date(2026, 12, 16)


def test_p6_two_correct_quizzes_insufficient(db_session):
    """Was `strong` (two correct quizzes reached 0.79 in the legacy score)."""
    uid = _user(db_session, "two_quiz")
    topic = _topic(db_session, uid, "Paging")
    _observed(db_session, uid, topic, [(D1, 1.0), (D2, 1.0)])
    state = learner_state.topic_state(db_session, uid, topic.id)
    assert state["state"] == "insufficient_evidence"
    assert state["n_raw"] == 2 and state["n_days"] == 2


def test_p6_two_correct_practice_insufficient(db_session):
    """Was `weak` (practice answers never moved the legacy score)."""
    uid = _user(db_session, "two_practice")
    topic = _topic(db_session, uid, "Scheduling")
    _observed(db_session, uid, topic, [(D1, 1.0), (D2, 1.0)], event_type="practice")
    assert learner_state.topic_state(db_session, uid, topic.id)["state"] == "insufficient_evidence"


def test_p6_ten_study_sessions_not_assessed(db_session):
    """Was `medium` (study minutes raised the legacy score)."""
    uid = _user(db_session, "ten_sessions")
    topic = _topic(db_session, uid, "Caching")
    for _ in range(10):
        log_event(db_session, uid, event_type="session", topic_id=topic.id, value=25.0)
    db_session.commit()
    state = learner_state.topic_state(db_session, uid, topic.id)
    assert state["state"] == "not_assessed"
    assert state["n_raw"] == 0


def test_p6_two_self_ratings_not_assessed(db_session):
    """Was `medium` (self-rated revisions raised the legacy score)."""
    uid = _user(db_session, "two_ratings")
    topic = _topic(db_session, uid, "Hashing")
    log_event(db_session, uid, event_type="revision", topic_id=topic.id, value=1.0)
    log_event(db_session, uid, event_type="revision", topic_id=topic.id, value=1.0)
    db_session.commit()
    assert learner_state.topic_state(db_session, uid, topic.id)["state"] == "not_assessed"


def test_p6_strong_requires_confidence(db_session):
    uid = _user(db_session, "confidence")
    thin = _topic(db_session, uid, "Thin evidence")
    _observed(db_session, uid, thin, [(D1, 1.0), (D2, 1.0), (D3, 1.0)])  # score 1.0, 3 items
    state = learner_state.topic_state(db_session, uid, thin.id)
    assert state["confidence"] == pytest.approx(0.5)  # 3 / (3 + 3)
    assert state["state"] == "proficient"

    rich = _topic(db_session, uid, "Rich evidence")
    _observed(db_session, uid, rich, [(D1, 1.0), (D1, 1.0), (D2, 1.0), (D2, 1.0), (D3, 1.0)])
    state = learner_state.topic_state(db_session, uid, rich.id)
    assert state["confidence"] == pytest.approx(5 / 8)
    assert state["state"] == "strong"


def test_p6_state_is_stored_with_method_and_reason(db_session):
    uid = _user(db_session, "stored")
    topic = _topic(db_session, uid, "Storage")
    _observed(db_session, uid, topic, [(D1, 0.0), (D2, 0.0), (D3, 0.0)])
    stored = db_session.get(Topic, topic.id)
    assert stored.mastery_state == "learning"
    assert stored.mastery_method == MASTERY_METHOD == "gate-recency-v1"
    state = learner_state.topic_state(db_session, uid, topic.id)
    assert "3 observed result(s) on 3 day(s)" in state["state_reason"]
    assert state["method"] == MASTERY_METHOD


def test_p6_state_ignores_study_minutes_alongside_evidence(db_session):
    """Study minutes next to observed results change nothing about the state."""
    uid = _user(db_session, "minutes")
    topic = _topic(db_session, uid, "Minutes")
    _observed(db_session, uid, topic, [(D1, 0.0), (D2, 0.0), (D3, 0.0)])
    before = learner_state.topic_state(db_session, uid, topic.id)
    for _ in range(20):
        log_event(db_session, uid, event_type="study", topic_id=topic.id, value=60.0)
    db_session.commit()
    after = learner_state.topic_state(db_session, uid, topic.id)
    for key in ("state", "confidence", "n_raw", "n_days", "n_items"):
        assert after[key] == before[key], key


# ---- migration (S3) -----------------------------------------------------------------------------

NEW_TOPIC_COLUMNS = {"mastery_state", "mastery_method"}


@pytest.fixture
def old_copy(tmp_path, monkeypatch):
    path = tmp_path / "w4_copy.db"
    raw = sqlite3.connect(path)
    try:
        raw.executescript(W4_FIXTURE.read_text(encoding="utf-8"))
    finally:
        raw.close()
    eng = create_engine(f"sqlite:///{path}")
    monkeypatch.setattr(database, "engine", eng)
    return eng


def _topic_columns(conn) -> set[str]:
    return {row[1] for row in conn.execute(text("PRAGMA table_info(topics)"))}


def test_p6_topics_migration_old_schema(old_copy):
    def boot():
        Base.metadata.create_all(bind=old_copy)
        migrate_schema()
        Base.metadata.create_all(bind=old_copy)

    with old_copy.connect() as conn:
        assert not (NEW_TOPIC_COLUMNS & _topic_columns(conn))
    boot()
    with old_copy.connect() as conn:
        assert NEW_TOPIC_COLUMNS <= _topic_columns(conn)
        rows = conn.execute(
            text("SELECT name, mastery_state, mastery_method FROM topics ORDER BY id")
        ).fetchall()
        # Existing rows survive; the new columns are NULL until the topic is next refreshed.
        assert [tuple(r) for r in rows] == [("Paging", None, None), ("Scheduling", None, None)]
        schema_before = conn.execute(
            text("SELECT sql FROM sqlite_master WHERE tbl_name='topics' ORDER BY name")
        ).fetchall()
    boot()  # second start is a no-op
    with old_copy.connect() as conn:
        assert conn.execute(
            text("SELECT sql FROM sqlite_master WHERE tbl_name='topics' ORDER BY name")
        ).fetchall() == schema_before
        assert conn.execute(text("PRAGMA integrity_check")).scalar() == "ok"
