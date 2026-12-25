"""P6-12: the overview and "what to study now" read the same learner state (W4 R1, R2, D-3).

Synthetic users, topics and events only. ``reasons`` keeps its exact key set (an existing test pins it);
the new fields sit at the top level of each recommendation.
"""
from __future__ import annotations

from datetime import date, datetime

import pytest

from app.models import CurriculumSubject, LearningEvent, Topic, TopicDependency, User
from app.services.kb import mastery as mastery_service
from app.services.kb.mastery import log_event
from app.services.kb import next_action
from app.services.kb.next_action import recommend

D1, D2, D3 = date(2026, 12, 14), date(2026, 12, 15), date(2026, 12, 16)
STRONG = [(D1, 1.0), (D1, 1.0), (D2, 1.0), (D2, 1.0), (D3, 1.0)]  # 5 items, 3 days: strong
PROFICIENT = [(D1, 1.0), (D2, 1.0), (D3, 1.0)]  # score 1.0, confidence 0.5: proficient
LEARNING = [(D1, 0.0), (D2, 0.0), (D3, 0.0)]


@pytest.fixture(autouse=True)
def _disable_ai(monkeypatch):
    monkeypatch.setattr("app.config.settings.AI_ENABLED", False)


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
    for i, (day, value) in enumerate(results, start=1):
        event = log_event(
            db, uid, event_type="quiz", topic_id=topic.id, value=value, evidence_kind="observed",
            source_type="mock_attempt", source_id=i, event_key=f"mock_item:{topic.id}{i}:{600 + i}",
        )
        db.query(LearningEvent).filter(LearningEvent.id == event.id).update(
            {LearningEvent.created_at: datetime(day.year, day.month, day.day, 12, 0, 0)}
        )
    db.commit()


def _by_topic(db, uid) -> dict[int, dict]:
    return {item["topic_id"]: item for item in recommend(db, uid, limit=50)}


def test_p6_overview_has_accuracy_and_alias(client, db_session):
    resp = client.post(
        "/api/auth/signup",
        json={"name": "ov", "username": "ov-user", "email": "ov@test.com", "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    token = resp.json()["token"]
    uid = db_session.query(User).filter(User.email == "ov@test.com").one().id
    topic = _topic(db_session, uid, "Overview topic")
    _observed(db_session, uid, topic, [(D1, 1.0), (D2, 1.0), (D3, 0.0)])

    body = client.get("/api/kb/mastery/overview", headers={"Authorization": f"Bearer {token}"}).json()
    item = next(i for i in body["items"] if i["topic_id"] == topic.id)
    gate = mastery_service.topic_gate(db_session, uid, db_session.get(Topic, topic.id))
    assert item["accuracy"] == gate["score"]
    assert item["mastery_score"] == item["accuracy"]  # documented alias, kept for existing clients
    # The same state the next-action engine uses.
    assert item["state"] == gate["state"] == "proficient"  # 1, 1, 0 on three days
    assert item["confidence"] == gate["confidence"]
    assert item["state_reason"] == gate["state_reason"]
    for key in ("topic_name", "stage", "next_action", "evidence_count", "gate", "override"):
        assert key in item  # existing keys stay


def test_p6_next_action_ignores_self_rating(db_session):
    uid = _user(db_session, "rater")
    topic = _topic(db_session, uid, "Rated topic")
    _topic(db_session, uid, "Other topic")
    before = _by_topic(db_session, uid)[topic.id]
    for _ in range(5):
        log_event(db_session, uid, event_type="revision", topic_id=topic.id, value=1.0)
    db_session.commit()
    after = _by_topic(db_session, uid)[topic.id]
    assert after["score"] == before["score"]
    assert after["reasons"] == before["reasons"]


def test_p6_next_action_study_time_no_effect(db_session):
    uid = _user(db_session, "studier")
    topic = _topic(db_session, uid, "Studied topic")
    _topic(db_session, uid, "Other topic")
    before = _by_topic(db_session, uid)[topic.id]
    for _ in range(10):
        log_event(db_session, uid, event_type="session", topic_id=topic.id, value=25.0)
        log_event(db_session, uid, event_type="study", topic_id=topic.id, value=30.0)
    db_session.commit()
    after = _by_topic(db_session, uid)[topic.id]
    assert after["score"] == before["score"]
    assert after["reasons"] == before["reasons"]


def test_p6_next_action_weakness_follows_state_and_confidence(db_session):
    uid = _user(db_session, "weakness")
    learning = _topic(db_session, uid, "Learning topic")
    thin = _topic(db_session, uid, "Thin topic")
    strong = _topic(db_session, uid, "Strong topic")
    fresh = _topic(db_session, uid, "Fresh topic")
    _observed(db_session, uid, learning, LEARNING)
    _observed(db_session, uid, thin, PROFICIENT)
    _observed(db_session, uid, strong, STRONG)
    items = _by_topic(db_session, uid)
    # F6: a covered (strong, confident) topic is not recommended, so its weakness is read from its gate.
    assert strong.id not in items
    gates = mastery_service.gates_for_topics(db_session, uid, [learning, thin, strong, fresh])
    assert gates[strong.id]["state"] == "strong"
    weakness = {
        "learning": items[learning.id]["reasons"]["weakness"],
        "thin": items[thin.id]["reasons"]["weakness"],
        "fresh": items[fresh.id]["reasons"]["weakness"],
        "strong": next_action._weakness(gates[strong.id]),
    }
    assert [items[t.id]["state"] for t in (learning, thin, fresh)] == [
        "learning", "proficient", "not_assessed"]
    # Learning is the weakest; strong the least; low-confidence proficient sits in between,
    # and a topic with no evidence is uncertain, not strong.
    assert weakness["learning"] > weakness["fresh"] > weakness["thin"] > weakness["strong"]
    assert weakness["strong"] < 0.3 and weakness["learning"] > 0.8
    assert items[learning.id]["score"] > items[thin.id]["score"]


def test_p6_deferred_prereq_reason_shown(db_session):
    uid = _user(db_session, "deferral")
    prereq = _topic(db_session, uid, "Algebra")
    dependent = _topic(db_session, uid, "Regression")
    db_session.add(TopicDependency(
        user_id=uid, subject_id=prereq.subject_id, prereq_topic_id=prereq.id,
        postreq_topic_id=dependent.id, weight=1.0, provenance="test",
    ))
    db_session.commit()
    mastery_service.set_override(db_session, uid, db_session.get(Topic, prereq.id), "defer", reason="later")
    db_session.commit()

    items = _by_topic(db_session, uid)
    assert prereq.id not in items  # a deferred objective is not recommended itself
    item = items[dependent.id]
    assert item["ready"] is False and item["blocked_by"] == [prereq.id]
    assert "waiting on deferred prerequisite" in item["reason"].lower()
    assert "Algebra" in item["reason"]


def test_p6_open_prereq_reason_is_waiting_not_deferred(db_session):
    """A prerequisite in another subject still gates its dependent; open means plain "waiting"."""
    uid = _user(db_session, "open_prereq")
    base = db_session.query(CurriculumSubject).first()
    other = CurriculumSubject(program_id=base.program_id, name="Other subject", code="OTH1", semester=1)
    db_session.add(other)
    db_session.commit()
    prereq = _topic(db_session, uid, "Algebra")
    prereq.subject_id = other.id
    dependent = _topic(db_session, uid, "Regression")
    db_session.add(TopicDependency(
        user_id=uid, subject_id=other.id, prereq_topic_id=prereq.id,
        postreq_topic_id=dependent.id, weight=1.0, provenance="test",
    ))
    db_session.commit()
    [item] = recommend(db_session, uid, [dependent.subject_id], limit=5)
    assert item["topic_id"] == dependent.id and item["ready"] is False
    assert item["reason"] == "Waiting on prerequisite: Algebra"
