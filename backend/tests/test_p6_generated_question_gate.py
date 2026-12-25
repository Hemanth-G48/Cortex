"""P6-26 — generated-question gate (tests only; no product code changed).

Generated questions are stored ``pending`` by ``questions.generate_for_topic``
(through ``question_pipeline``) and may reach practice only after
``questions.approve_question``. These tests exercise each place that serves
practice questions. Two paths let an unapproved question through today; they
are recorded as ``xfail(strict=True)`` and are NOT fixed here.
"""

from __future__ import annotations

import json

import pytest

from app.models import MockTest, PracticeQuestion, User
from app.services.kb import adaptive as adaptive_service
from app.services.kb import agents as agents_service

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

USERNAME = "p6gate-user"


@pytest.fixture(autouse=True)
def _disable_ai(monkeypatch):
    # AI off: generation takes the labelled deterministic fallback, still stored as pending.
    monkeypatch.setattr("app.config.settings.AI_ENABLED", False)


def _signup(client, uname=USERNAME, email="p6gate@test.com"):
    resp = client.post(
        "/api/auth/signup",
        json={"name": "P6Gate", "username": uname, "email": email,
              "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["token"]


def _auth(token):
    return {"Authorization": f"Bearer {token}"}


def _confirmed(client, token):
    r = client.post("/api/subjects/import", json={"text": SYLLABUS}, headers=_auth(token))
    profile = r.json()["profile"]
    confirmed = client.post(f"/api/subjects/{profile['id']}/confirm", json={}, headers=_auth(token))
    profile = confirmed.json()["profile"]
    client.post(f"/api/subjects/{profile['id']}/topics/generate", headers=_auth(token))
    return profile


def _first_topic(client, token):
    profile = _confirmed(client, token)
    topic = client.get(f"/api/subjects/{profile['id']}/topics", headers=_auth(token)).json()["items"][0]
    return profile, topic


def _generate(client, token, topic_id, count=3):
    r = client.post(
        "/api/kb/practice/generate",
        json={"topic_id": topic_id, "count": count, "difficulty": "M"},
        headers=_auth(token),
    )
    assert r.status_code == 200, r.text
    items = r.json()["items"]
    assert items and all(i["status"] == "pending" for i in items)
    return items


def _user_id(db_session, uname=USERNAME):
    return db_session.query(User).filter(User.username == uname).one().id


def test_p6_unapproved_generated_question_not_served(client, db_session):
    """Pending questions are not served by the session router, review queue or adaptive selection."""
    token = _signup(client)
    _, topic = _first_topic(client, token)
    _generate(client, token, topic["id"])
    uid = _user_id(db_session)

    # Router: adaptive session serves nothing while the only questions are pending.
    r = client.post("/api/kb/practice/session", json={"topic_id": topic["id"]}, headers=_auth(token))
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["question"] is None
    assert body["interaction_id"] is None

    # Review queue: a pending question is never queued as due.
    queue = client.get("/api/kb/practice/review/queue", headers=_auth(token)).json()
    assert queue["items"] == []

    # Adaptive selection called directly: empty approved pool.
    assert adaptive_service.select_question(db_session, uid, topic["id"], "M") is None


def test_p6_approved_generated_question_is_served(client, db_session):
    """Positive control: once approved through the approve endpoint, the same question is served."""
    token = _signup(client)
    _, topic = _first_topic(client, token)
    items = _generate(client, token, topic["id"])
    target = items[0]["id"]

    r = client.post(f"/api/kb/practice/{target}/approve", headers=_auth(token))
    assert r.status_code == 200, r.text

    body = client.post("/api/kb/practice/session", json={"topic_id": topic["id"]}, headers=_auth(token)).json()
    assert body["question"] is not None
    assert body["question"]["id"] == target
    assert "answer" not in body["question"]  # learner view: no answer key


def test_p6_source_reference_kept_on_approval(client, db_session):
    """Approving a generated question keeps its source reference, provenance and topic unchanged."""
    token = _signup(client)
    _, topic = _first_topic(client, token)
    items = _generate(client, token, topic["id"], count=2)
    row = db_session.get(PracticeQuestion, items[0]["id"])
    row.source_chunk_ids = "[101, 202]"
    db_session.commit()

    r = client.post(f"/api/kb/practice/{row.id}/approve", headers=_auth(token))
    assert r.status_code == 200, r.text

    db_session.expire_all()
    approved = db_session.get(PracticeQuestion, row.id)
    assert approved.status == "approved"
    assert approved.source_chunk_ids == "[101, 202]"
    assert approved.generation_source == items[0]["generation_source"]
    assert approved.topic_id == topic["id"]


@pytest.mark.xfail(
    strict=True,
    reason=(
        "mocks.build_paper sets status='approved' on freshly generated questions "
        "(app/services/kb/mocks.py:114) without a learner approval"
    ),
)
def test_p6_unapproved_generated_question_not_served_in_mock_paper(client, db_session):
    """Mock paper must not contain questions generated during build that the learner never approved."""
    token = _signup(client)
    profile, _ = _first_topic(client, token)
    uid = _user_id(db_session)
    r = client.post(
        "/api/kb/mocks/build",
        json={"subject_id": profile["curriculum_subject_id"], "question_count": 5},
        headers=_auth(token),
    )
    assert r.status_code == 200, r.text
    mock_id = r.json()["mock"]["id"]

    generated_ids = {q.id for q in db_session.query(PracticeQuestion).filter(PracticeQuestion.user_id == uid).all()}
    assert generated_ids, "build should have generated candidate questions"

    row = db_session.get(MockTest, mock_id)
    paper_ids = {q["id"] for q in json.loads(row.structure_json)["questions"]}
    assert paper_ids.isdisjoint(generated_ids)


@pytest.mark.xfail(
    strict=True,
    reason=(
        "agents._agent_quizzer returns freshly generated pending candidates as practice items "
        "(app/services/kb/agents.py:75) and they are composed into the learner's practice set"
    ),
)
def test_p6_unapproved_generated_question_not_served_by_agent_quizzer(client, db_session):
    """Quizzer agent output must list only learner-approved questions."""
    token = _signup(client)
    _, topic = _first_topic(client, token)
    uid = _user_id(db_session)

    result = agents_service._agent_quizzer(db_session, uid, {"topic_id": topic["id"], "count": 2})
    assert result["items"], "quizzer should return questions"
    for item in result["items"]:
        row = (
            db_session.query(PracticeQuestion)
            .filter(PracticeQuestion.user_id == uid, PracticeQuestion.question == item["question"])
            .one()
        )
        assert row.status == "approved"
