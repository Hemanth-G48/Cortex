"""P6 F5 — every recommend() result carries a machine-readable reason code.

A proficient or strong topic below COVERED_CONFIDENCE is still recommended: its evidence gate is open, so the
weakness term keeps it in the list (F5 checked this: it is not filler). The reason code says so, so the UI and
the relevance metric can classify it without parsing text.
"""

from __future__ import annotations

from datetime import datetime

import pytest

from app.models import LearningEvent
from app.services.kb import learner_state, next_action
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


def _signup(client, uname, email):
    resp = client.post(
        "/api/auth/signup",
        json={"name": "F5", "username": uname, "email": email,
              "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["token"]


def _auth(token):
    return {"Authorization": f"Bearer {token}"}


def _confirmed_topics(client, token):
    r = client.post("/api/subjects/import", json={"text": SYLLABUS}, headers=_auth(token))
    profile = r.json()["profile"]
    profile = client.post(
        f"/api/subjects/{profile['id']}/confirm", json={}, headers=_auth(token)
    ).json()["profile"]
    client.post(f"/api/subjects/{profile['id']}/topics/generate", headers=_auth(token))
    return client.get(f"/api/subjects/{profile['id']}/topics", headers=_auth(token)).json()["items"]


def _observe(db, user_id, topic_id, days):
    """One correct observed item per entry in ``days`` (a day of December 2026, at noon)."""
    for i, day in enumerate(days):
        event = log_event(db, user_id, event_type="quiz", topic_id=topic_id,
                          value=1.0, event_key=f"mock_item:f5-{topic_id}:{i}")
        db.query(LearningEvent).filter(LearningEvent.id == event.id).update(
            {LearningEvent.created_at: datetime(2026, 12, day, 12, 0, 0)})
    db.commit()


def test_p6_recommend_reason_code_for_low_confidence_proficient(client, db_session):
    token = _signup(client, "f5-low", "f5low@test.com")
    topics = _confirmed_topics(client, token)
    uid = decode_bearer_token(token)["user_id"]
    tid = topics[0]["id"]
    _observe(db_session, uid, tid, [14, 15, 16])  # three observed items on three days

    state = learner_state.topic_state(db_session, uid, tid)
    assert state["state"] == "proficient"  # the premise: covered state, confidence below the cutoff
    assert state["confidence"] < next_action.COVERED_CONFIDENCE

    [rec] = [r for r in next_action.recommend(db_session, uid, limit=10) if r["topic_id"] == tid]
    assert rec["reason_code"] == next_action.REASON_LOW_CONFIDENCE
    assert rec["reason_text"].startswith("Proficient at confidence")
    assert "below 0.60" in rec["reason_text"]


def test_p6_recommend_no_filler_for_proficient(client, db_session):
    token = _signup(client, "f5-filler", "f5filler@test.com")
    topics = _confirmed_topics(client, token)
    uid = decode_bearer_token(token)["user_id"]
    covered_id, low_id = topics[0]["id"], topics[1]["id"]
    _observe(db_session, uid, covered_id, [14 + i % 2 for i in range(6)])  # strong at or above the cutoff
    _observe(db_session, uid, low_id, [14, 15, 16])  # proficient below the cutoff

    recs = {r["topic_id"]: r for r in next_action.recommend(db_session, uid, limit=10)}
    assert covered_id not in recs, "a strong topic at or above the cutoff is not filler"
    assert recs[low_id]["reason_code"] == next_action.REASON_LOW_CONFIDENCE
    for rec in recs.values():
        if rec["state"] in next_action.COVERED_STATES:
            assert rec["confidence"] < next_action.COVERED_CONFIDENCE
            assert rec["reason_code"] == next_action.REASON_LOW_CONFIDENCE


def test_p6_recommend_reason_codes_are_valid(client, db_session):
    token = _signup(client, "f5-valid", "f5valid@test.com")
    topics = _confirmed_topics(client, token)
    uid = decode_bearer_token(token)["user_id"]
    _observe(db_session, uid, topics[0]["id"], [14, 15, 16])  # proficient below the cutoff
    # The other topics have no evidence: not_assessed, weak states.

    recs = next_action.recommend(db_session, uid, limit=10)
    assert {r["topic_id"] for r in recs} == {t["id"] for t in topics}  # none is covered, so all need work
    for rec in recs:
        assert rec["reason_code"] in next_action.RECOMMEND_REASON_CODES
        assert rec["reason_text"], "every reason has human text"
        if rec["state"] not in next_action.COVERED_STATES:
            assert rec["reason_code"] == next_action.REASON_WEAK


def test_p6_recommend_reason_code_blocked_by_prerequisite():
    """A blocked topic gets the blocked code; a deferred prerequisite gets the deferred code."""
    open_prereq = {5: {"cleared": False, "deferred": False}}
    deferred_prereq = {5: {"cleared": False, "deferred": True}}
    learning = {"state": "learning", "confidence": 0.2}

    assert next_action._reason_code(learning, [5], open_prereq) == next_action.REASON_BLOCKED
    assert next_action._reason_code(learning, [5], deferred_prereq) == next_action.REASON_DEFERRED
    assert next_action._reason_code(learning, [], open_prereq) == next_action.REASON_WEAK
