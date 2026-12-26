"""F2 (gate 6.12 round 3): a qualitative prerequisite that is strong but not cleared is honest and actionable.

``concept`` and ``design`` have no accuracy threshold, so accuracy never clears them. The rule stays: only a
manual mark (``Mark mastered`` on the mastery map, the override route) clears them, and an explanation check
once one exists. What changes: the prerequisite is recommended with ``needs_explanation_check`` instead of being
skipped as covered, and its dependent names the prerequisite and the action that clears it.
"""

from __future__ import annotations

from datetime import datetime

import pytest

from app.models import LearningEvent, Topic as TopicModel, TopicDependency
from app.services.kb import mastery, next_action
from app.services.kb.mastery import log_event
from app.services.security import decode_bearer_token

SYLLABUS = """\
# Machine Learning

Fall 2026

## Unit 1: Foundations
- Linear algebra review
- Probability review

## Unit 2: Regression
- Linear regression
- Gradient descent
"""


@pytest.fixture(autouse=True)
def _disable_ai(monkeypatch):
    monkeypatch.setattr("app.config.settings.AI_ENABLED", False)


def _signup(client, uname):
    resp = client.post(
        "/api/auth/signup",
        json={"name": "F2", "username": uname, "email": f"{uname}@test.com",
              "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["token"]


def _confirmed_topics(client, token):
    auth = {"Authorization": f"Bearer {token}"}
    profile = client.post("/api/subjects/import", json={"text": SYLLABUS}, headers=auth).json()["profile"]
    profile = client.post(f"/api/subjects/{profile['id']}/confirm", json={}, headers=auth).json()["profile"]
    client.post(f"/api/subjects/{profile['id']}/topics/generate", headers=auth)
    return client.get(f"/api/subjects/{profile['id']}/topics", headers=auth).json()["items"]


def _observe_correct(db, user_id, topic_id, days):
    """One correct observed item per entry in ``days`` (December 2026, noon), so each is a distinct item."""
    for i, day in enumerate(days):
        event = log_event(db, user_id, event_type="quiz", topic_id=topic_id,
                          value=1.0, event_key=f"mock_item:f2-{topic_id}:{i}")
        db.query(LearningEvent).filter(LearningEvent.id == event.id).update(
            {LearningEvent.created_at: datetime(2026, 12, day, 12, 0, 0)})
    db.commit()


def _strong_prerequisite_setup(client, db, uname):
    """Prerequisite (default type ``concept``) with 8 of 8 correct on 3 days; dependent blocked by it."""
    token = _signup(client, uname)
    topics = _confirmed_topics(client, token)
    uid = decode_bearer_token(token)["user_id"]
    prereq, dependent = topics[0], topics[1]
    db.add(TopicDependency(user_id=uid, subject_id=prereq["subject_id"],
                           prereq_topic_id=prereq["id"], postreq_topic_id=dependent["id"]))
    db.commit()
    _observe_correct(db, uid, prereq["id"], [14, 14, 14, 15, 15, 15, 16, 16])
    return uid, prereq, dependent


def test_p6_qualitative_prerequisite_recommended_with_needs_explanation_check(client, db_session):
    """The strong, uncleared prerequisite is not skipped as covered: it gets ``needs_explanation_check``."""
    uid, prereq, _ = _strong_prerequisite_setup(client, db_session, "f2-needs-check")

    recs = next_action.recommend(db_session, uid, limit=10)
    [rec] = [r for r in recs if r["topic_id"] == prereq["id"]]
    assert rec["state"] == "strong"
    assert rec["gate"]["cleared"] is False
    assert rec["reason_code"] == next_action.REASON_NEEDS_CHECK == "needs_explanation_check"
    assert "Mark mastered" in rec["reason_text"]
    assert "Strong" in rec["reason_text"]


def test_p6_qualitative_dependent_reason_names_prerequisite_and_clear_action(client, db_session):
    """The dependent's reason names the exact prerequisite and what clears it."""
    uid, prereq, dependent = _strong_prerequisite_setup(client, db_session, "f2-dependent-text")

    gates = mastery.gates_for_topics(db_session, uid, [db_session.get(TopicModel, prereq["id"])])
    names = {prereq["id"]: prereq["name"]}
    reason = next_action._reason({"state_reason": "x"}, [prereq["id"]], gates, names)
    assert reason.startswith(f"Waiting on prerequisite: {prereq['name']}")
    assert "Mark mastered" in reason
    assert "explanation check" in reason


def test_p6_qualitative_prerequisite_mark_mastered_releases_dependent(client, db_session):
    """Manual 'Mark mastered' (the existing override route) clears the prerequisite and releases its dependent."""
    uid, prereq, dependent = _strong_prerequisite_setup(client, db_session, "f2-release")
    prereq_topic = db_session.get(TopicModel, prereq["id"])

    before = next_action._unmet(mastery.gates_for_topics(db_session, uid, [prereq_topic]), [prereq["id"]])
    assert before == [prereq["id"]]

    mastery.set_override(db_session, uid, prereq_topic, "master", reason="Explained it to myself")
    db_session.commit()

    gates = mastery.gates_for_topics(db_session, uid, [prereq_topic])
    assert gates[prereq["id"]]["cleared"] is True and gates[prereq["id"]]["cleared_by"] == "override"
    assert next_action._unmet(gates, [prereq["id"]]) == []


def test_p6_qualitative_accuracy_alone_does_not_clear_prerequisite(client, db_session):
    """Guard: 8 of 8 correct does not clear a ``concept`` topic; the gate is not weakened."""
    uid, prereq, _ = _strong_prerequisite_setup(client, db_session, "f2-guard")
    gate = mastery.gates_for_topics(db_session, uid, [db_session.get(TopicModel, prereq["id"])])[prereq["id"]]
    assert gate["threshold"] is None
    assert gate["cleared"] is False and gate["cleared_by"] is None
    assert gate["stage"] != "completed"
