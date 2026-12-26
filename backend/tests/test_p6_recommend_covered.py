"""P6 F6 — recommend() does not return covered topics as filler.

A topic in a covered learner state (proficient or strong) at confidence >= COVERED_CONFIDENCE is not
recommended, so recommend() can return fewer than ``limit`` when fewer topics need work. The general
recommend behaviour is covered by tests/test_kb_next_action.py.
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

## Unit 3: Classification
- Logistic regression
- Decision trees
"""


@pytest.fixture(autouse=True)
def _disable_ai(monkeypatch):
    monkeypatch.setattr("app.config.settings.AI_ENABLED", False)


def _signup(client, uname="f6-user", email="f6@test.com"):
    resp = client.post(
        "/api/auth/signup",
        json={"name": "F6", "username": uname, "email": email,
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


def _make_strong(db, user_id, topic_id):
    """Six observed correct items on two days: strong at confidence above COVERED_CONFIDENCE."""
    for i in range(6):
        event = log_event(db, user_id, event_type="quiz", topic_id=topic_id,
                          value=1.0, event_key=f"mock_item:f6-{topic_id}:{i}")
        db.query(LearningEvent).filter(LearningEvent.id == event.id).update(
            {LearningEvent.created_at: datetime(2026, 12, 14 + i % 2, 12, 0, 0)})
    db.commit()


def test_p6_recommend_excludes_covered_topics(client, db_session):
    token = _signup(client)
    topics = _confirmed_topics(client, token)
    uid = decode_bearer_token(token)["user_id"]
    covered_id = topics[0]["id"]
    _make_strong(db_session, uid, covered_id)

    state = learner_state.topic_state(db_session, uid, covered_id)
    assert state["state"] == "strong"
    assert state["confidence"] >= next_action.COVERED_CONFIDENCE  # the premise of this test

    ids = {r["topic_id"] for r in next_action.recommend(db_session, uid, limit=10)}
    assert covered_id not in ids
    assert ids, "topics that still need work are still recommended"


def test_p6_recommend_returns_fewer_than_limit(client, db_session):
    token = _signup(client, uname="f6-few", email="f6few@test.com")
    topics = _confirmed_topics(client, token)
    uid = decode_bearer_token(token)["user_id"]
    for t in topics[:-1]:
        _make_strong(db_session, uid, t["id"])

    recs = next_action.recommend(db_session, uid, limit=3)
    assert len(recs) < 3
    assert [r["topic_id"] for r in recs] == [topics[-1]["id"]]
