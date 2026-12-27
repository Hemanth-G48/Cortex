"""P6-11: tier selection and the Tutor prerequisite check read the learner state, not the stored
``topics.mastery_classification`` (stale until the next event, W4 B3), plus the one-shot recompute script.

Synthetic users, topics and events only. The script runs on a temp database; ``student_os.db`` is never opened.
"""
from __future__ import annotations

import importlib.util
from datetime import date, datetime
from pathlib import Path

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

import app.models  # noqa: F401  (registers every model on Base.metadata)
from app.database import Base
from app.models import CurriculumSubject, LearningEvent, Topic, TopicDependency, User
from app.services.kb import adaptive
from app.services.kb.mastery import classify, log_event, mastery_by_topic
from app.services.kb.tutor import blocking_concepts

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "phase6_recompute_mastery.py"
D1, D2, D3 = date(2026, 12, 14), date(2026, 12, 15), date(2026, 12, 16)


def _load_script():
    spec = importlib.util.spec_from_file_location("phase6_recompute_mastery", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _user(db, tag: str) -> int:
    user = User(name=tag, username=tag, email=f"{tag}@example.test", password_hash="x", role="student")
    db.add(user)
    db.commit()
    return user.id


def _topic(db, uid: int, name: str) -> Topic:
    subject = db.query(CurriculumSubject).first()
    topic = Topic(
        user_id=uid, subject_id=subject.id, name=name, normalized_name=name.lower(),
        status="confirmed", knowledge_type="memory",
    )
    db.add(topic)
    db.commit()
    return topic


def _observed(db, uid, topic, results):
    """One distinct-item observed ``quiz`` event per ``(day, value)``."""
    for i, (day, value) in enumerate(results, start=1):
        event = log_event(
            db, uid, event_type="quiz", topic_id=topic.id, value=value, evidence_kind="observed",
            source_type="mock_attempt", source_id=i, event_key=f"mock_item:{topic.id}{i}:{800 + i}",
        )
        db.query(LearningEvent).filter(LearningEvent.id == event.id).update(
            {LearningEvent.created_at: datetime(day.year, day.month, day.day, 12, 0, 0)}
        )
    db.commit()


STRONG = [(D1, 1.0), (D1, 1.0), (D2, 1.0), (D2, 1.0), (D3, 1.0)]  # 5 distinct items, 3 days
PROFICIENT = [(D1, 1.0), (D2, 1.0), (D3, 1.0)]  # score 1.0 but confidence 0.5
LEARNING = [(D1, 0.0), (D2, 0.0), (D3, 0.0)]


def _stale(db, topic, classification):
    """Write a stored classification that disagrees with the events (the W4 B3 staleness)."""
    db.query(Topic).filter(Topic.id == topic.id).update({Topic.mastery_classification: classification})
    db.commit()


def test_p6_select_tier_uses_state_not_stale_cache(db_session):
    uid = _user(db_session, "tier")
    strong = _topic(db_session, uid, "Strong topic")
    _observed(db_session, uid, strong, STRONG)
    _stale(db_session, strong, "weak")  # stale cache says weak; the evidence says strong
    assert adaptive.select_tier(db_session, uid, strong.id)["tier"] == "H"

    weak = _topic(db_session, uid, "Weak topic")
    _observed(db_session, uid, weak, LEARNING)
    _stale(db_session, weak, "strong")  # stale cache says strong; the evidence says learning
    result = adaptive.select_tier(db_session, uid, weak.id)
    assert result["tier"] == "E"
    assert "strong" not in result["reason"] and "learning" in result["reason"]


def test_p6_insufficient_evidence_makes_no_tier_claim(db_session):
    """Six quizzes on one day used to read `strong`; one day is insufficient evidence, so tier M."""
    uid = _user(db_session, "cram")
    topic = _topic(db_session, uid, "Crammed topic")
    for _ in range(6):
        log_event(db_session, uid, event_type="quiz", topic_id=topic.id, value=1.0)
    db_session.commit()
    assert mastery_by_topic(db_session, uid, [topic.id])[topic.id]["state"] == "insufficient_evidence"  # XP-F2
    assert adaptive.select_tier(db_session, uid, topic.id)["tier"] == "M"


def _prereq_pair(db, uid):
    prereq = _topic(db, uid, "Algebra review")
    postreq = _topic(db, uid, "Regression")
    db.add(TopicDependency(
        user_id=uid, subject_id=prereq.subject_id, prereq_topic_id=prereq.id,
        postreq_topic_id=postreq.id, weight=1.0, provenance="test",
    ))
    db.commit()
    return prereq, postreq


def _blockers(db, uid) -> list[int]:
    items = [{"snippet": "Regression fits a line.", "heading_path": ""}]
    return [b["topic_id"] for b in blocking_concepts(db, uid, items) if b["kind"] == "prerequisite"]


def test_p6_prereq_check_uses_gate_state(db_session):
    uid = _user(db_session, "prereq")
    # No evidence but a stale 'strong' cache: still blocking.
    prereq, _ = _prereq_pair(db_session, uid)
    _stale(db_session, prereq, "strong")
    assert _blockers(db_session, uid) == [prereq.id]

    # Proficient evidence with a stale 'weak' cache: no longer blocking.
    _observed(db_session, uid, prereq, PROFICIENT)
    _stale(db_session, prereq, "weak")
    assert _blockers(db_session, uid) == []

    # Developing evidence (0.40-0.60) is not mastered.
    other = _user(db_session, "prereq2")
    prereq2, _ = _prereq_pair(db_session, other)
    _observed(db_session, other, prereq2, [(D1, 1.0), (D2, 0.0), (D3, 0.0)])
    assert _blockers(db_session, other) == [prereq2.id]


# ---- recompute script ---------------------------------------------------------------------------


@pytest.fixture
def temp_db(tmp_path):
    url = f"sqlite:///{tmp_path / 'recompute.db'}"
    engine = create_engine(url)
    Base.metadata.create_all(engine)
    session = sessionmaker(bind=engine)()
    session.add(CurriculumSubject(id=1, program_id=1, name="Synthetic", code="SYN", semester=1, credits=3))
    session.add(User(id=1, name="s", username="s", email="s@example.test", password_hash="x", role="student"))
    session.commit()
    yield url, session
    session.close()
    engine.dispose()


def _seed_stale_topics(session):
    topics = []
    for name, results in (("A", STRONG), ("B", LEARNING), ("C", [])):
        topic = Topic(user_id=1, subject_id=1, name=name, normalized_name=name.lower(),
                      status="confirmed", knowledge_type="memory")
        session.add(topic)
        session.flush()
        for i, (day, value) in enumerate(results, start=1):
            session.add(LearningEvent(
                user_id=1, topic_id=topic.id, event_type="quiz", value=value, evidence_kind="observed",
                event_key=f"mock_item:{topic.id}{i}:{700 + i}",
                created_at=datetime(day.year, day.month, day.day, 12, 0, 0),
            ))
        topics.append(topic)
    session.add(LearningEvent(  # activity noise the legacy score used to count
        user_id=1, topic_id=topics[2].id, event_type="study", value=30.0, created_at=datetime(2026, 12, 14),
    ))
    session.commit()
    return topics


def test_p6_recompute_idempotent(temp_db):
    url, session = temp_db
    topics = _seed_stale_topics(session)
    recompute = _load_script()

    dry = recompute.recompute(url, apply=False)
    assert dry["changed"] == 3
    session.expire_all()
    assert all(t.mastery_state is None for t in topics)  # dry run wrote nothing

    first = recompute.recompute(url, apply=True)
    assert first["changed"] == 3
    session.expire_all()
    stored = {t.name: t for t in topics}
    assert [stored[n].mastery_state for n in "ABC"] == ["strong", "learning", "not_assessed"]
    assert all(t.mastery_method == "gate-recency-v1" for t in topics)

    second = recompute.recompute(url, apply=True)
    assert second["changed"] == 0
    # Stored classification agrees with the projection for every topic.
    session.expire_all()
    legacy = mastery_by_topic(session, 1, [t.id for t in topics])
    for t in topics:
        assert t.mastery_state == legacy[t.id]["state"]  # XP-F2: stored gate state == the read-side state
        assert t.mastery_score == pytest.approx(legacy[t.id]["score"], abs=1e-4)
        assert t.mastery_classification == classify(legacy[t.id]["score"], legacy[t.id]["evidence"])
