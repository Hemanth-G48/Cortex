"""P6-26 — generated-question gate.

Generated questions are stored ``pending`` by ``questions.generate_for_topic`` (through
``question_pipeline``) and may reach practice only after ``questions.approve_question``. These tests
exercise each place that serves or uses generated questions. F2 (fix A) closed the two paths that used to
let an unapproved question through: mock papers and the quizzer agent. Under the owner default (not yet
decided), a validated generated question may sit in a mock paper, labelled ``source=generated``; it
stays ``pending`` and is never practice until approved.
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


def _build(client, token, subject_id, question_count=5):
    r = client.post(
        "/api/kb/mocks/build",
        json={"subject_id": subject_id, "question_count": question_count},
        headers=_auth(token),
    )
    assert r.status_code == 200, r.text
    return r.json()["mock"]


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


def test_p6_unapproved_generated_question_not_served_in_mock_paper(client, db_session):
    """Generated questions in a mock paper are validated, labelled source=generated, and stay pending."""
    token = _signup(client)
    profile, _ = _first_topic(client, token)
    mock = _build(client, token, profile["curriculum_subject_id"])

    row = db_session.get(MockTest, mock["id"])
    paper = json.loads(row.structure_json)["questions"]
    generated = [q for q in paper if q["source"] == "generated"]
    assert generated, "build should have used validated generated candidates"
    for q in generated:
        assert db_session.get(PracticeQuestion, q["id"]).status == "pending"


def test_p6_unapproved_generated_question_not_served_by_agent_quizzer(client, db_session):
    """Quizzer candidates are marked pending and requires_approval; their rows stay pending (not practice)."""
    token = _signup(client)
    _, topic = _first_topic(client, token)
    uid = _user_id(db_session)

    result = agents_service._agent_quizzer(db_session, uid, {"topic_id": topic["id"], "count": 2})
    assert result["items"], "quizzer should return questions"
    for item in result["items"]:
        assert item["status"] == "pending"
        assert item["requires_approval"] is True
        row = (
            db_session.query(PracticeQuestion)
            .filter(PracticeQuestion.user_id == uid, PracticeQuestion.question == item["question"])
            .one()
        )
        assert row.status == "pending"


def test_p6_mock_paper_uses_validated_questions_only(client, db_session, monkeypatch):
    """A generated candidate that fails the validate step never reaches the paper; the paper is short."""
    token = _signup(client)
    profile, _ = _first_topic(client, token)
    monkeypatch.setattr(
        "app.services.kb.question_pipeline.validate_candidate",
        lambda raw, question_type: (None, "rejected by test"),
    )
    mock = _build(client, token, profile["curriculum_subject_id"], question_count=5)

    assert mock["question_count"] == 0
    assert mock["short_by"] == 5
    assert mock["requested_count"] == 5


def test_p6_mock_paper_short_when_bank_empty(client, db_session, monkeypatch):
    """With no approved bank and no generation, the paper is shorter and says by how much."""
    token = _signup(client)
    profile, _ = _first_topic(client, token)
    monkeypatch.setattr("app.services.kb.questions.generate_for_topic", lambda *a, **k: [])
    mock = _build(client, token, profile["curriculum_subject_id"], question_count=5)

    assert mock["question_count"] == 0
    assert mock["short_by"] == 5
    assert mock["requested_count"] == 5


def test_p6_quizzer_items_marked_pending(client, db_session):
    """Quizzer items are pending with requires_approval, and the composed study plan lists none as practice."""
    token = _signup(client)
    _, topic = _first_topic(client, token)
    uid = _user_id(db_session)

    result = agents_service._agent_quizzer(db_session, uid, {"topic_id": topic["id"], "count": 2})
    assert result["items"]
    assert all(i["status"] == "pending" and i["requires_approval"] is True for i in result["items"])

    text = agents_service._compose_result([], [{"agent": "quizzer", "output": result}])
    assert "Practice set" not in text
