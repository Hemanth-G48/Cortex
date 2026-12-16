"""GAP-04 — server-side practice contract (HTTP level).

The session payload never carries the answer key. ``POST /api/kb/practice/answer``
takes an ``interaction_id`` and the learner's answer, grades on the server,
logs mastery exactly once, replays on an idempotent retry, and rejects a
stale or already-answered interaction with 409. Legacy self-reported
``correct`` bodies are rejected.
"""
from __future__ import annotations

import json

import pytest

SYLLABUS = """\
# Machine Learning

Fall 2026

## Unit 1: Foundations
- Linear algebra review
"""


@pytest.fixture(autouse=True)
def _disable_ai(monkeypatch):
    monkeypatch.setattr("app.config.settings.AI_ENABLED", False)


def _signup(client, uname="gap4-user", email="gap4@test.com"):
    resp = client.post(
        "/api/auth/signup",
        json={"name": "Gap4", "username": uname, "email": email,
              "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["token"]


def _auth(token):
    return {"Authorization": f"Bearer {token}"}


def _topic(client, token):
    r = client.post("/api/subjects/import", json={"text": SYLLABUS}, headers=_auth(token))
    profile = r.json()["profile"]
    client.post(f"/api/subjects/{profile['id']}/confirm", json={}, headers=_auth(token))
    client.post(f"/api/subjects/{profile['id']}/topics/generate", headers=_auth(token))
    return client.get(f"/api/subjects/{profile['id']}/topics", headers=_auth(token)).json()["items"][0]


def _user_id(token):
    from app.services.security import decode_bearer_token

    return decode_bearer_token(token)["user_id"]


def _seed(db_session, token, topic_id, *, text_="Which option is first?", options=("Alpha", "Beta", "Gamma", "Delta")):
    """Approved MCQ with answer ``Alpha`` (or an open question when ``options`` is None)."""
    from app.models import PracticeQuestion
    from app.services.kb.questions import question_hash

    row = PracticeQuestion(
        user_id=_user_id(token),
        topic_id=topic_id,
        question=text_,
        options=json.dumps(list(options)) if options is not None else None,
        answer="Alpha",
        explanation="Alpha comes first.",
        bloom_level="Understand",
        difficulty="M",
        status="approved",
        question_hash=question_hash(text_),
    )
    db_session.add(row)
    db_session.commit()
    return row.id


def _session(client, token, topic_id):
    r = client.post("/api/kb/practice/session", json={"topic_id": topic_id}, headers=_auth(token))
    assert r.status_code == 200, r.text
    return r.json()


def _practice_events(db_session, token):
    from app.models.kb.learning_event import LearningEvent

    db_session.expire_all()
    return (
        db_session.query(LearningEvent)
        .filter(LearningEvent.user_id == _user_id(token), LearningEvent.event_type == "practice")
        .all()
    )


class TestSessionPayload:
    def test_served_question_carries_no_answer_key(self, client, db_session):
        token = _signup(client)
        topic = _topic(client, token)
        _seed(db_session, token, topic["id"])

        question = _session(client, token, topic["id"])["question"]
        assert question is not None
        assert "answer" not in question
        assert "explanation" not in question
        assert question["options"] == ["Alpha", "Beta", "Gamma", "Delta"]


class TestServerGrading:
    def test_correct_answer_is_graded_on_the_server_and_logs_mastery_once(self, client, db_session):
        token = _signup(client)
        topic = _topic(client, token)
        _seed(db_session, token, topic["id"])
        served = _session(client, token, topic["id"])

        r = client.post(
            "/api/kb/practice/answer",
            json={"interaction_id": served["interaction_id"], "answer": "Alpha"},
            headers=_auth(token),
        )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["verdict"]["correct"] is True
        assert body["verdict"]["source"] == "deterministic"
        assert body["correct_answer"] == "Alpha"
        assert body["explanation"] == "Alpha comes first."
        assert body["status"] == "answered"
        assert len(_practice_events(db_session, token)) == 1

    def test_wrong_answer_is_incorrect_and_logs_a_zero_event(self, client, db_session):
        token = _signup(client, "gap4-wrong", "gap4w@test.com")
        topic = _topic(client, token)
        _seed(db_session, token, topic["id"])
        served = _session(client, token, topic["id"])

        body = client.post(
            "/api/kb/practice/answer",
            json={"interaction_id": served["interaction_id"], "answer": "Beta"},
            headers=_auth(token),
        ).json()
        assert body["verdict"]["correct"] is False
        events = _practice_events(db_session, token)
        assert len(events) == 1
        assert events[0].value == 0.0

    def test_idempotent_retry_replays_the_stored_result_without_a_second_event(self, client, db_session):
        token = _signup(client, "gap4-idem", "gap4i@test.com")
        topic = _topic(client, token)
        _seed(db_session, token, topic["id"])
        served = _session(client, token, topic["id"])
        payload = {"interaction_id": served["interaction_id"], "answer": "Alpha", "idempotency_key": "k-1"}

        first = client.post("/api/kb/practice/answer", json=payload, headers=_auth(token)).json()
        second = client.post("/api/kb/practice/answer", json=payload, headers=_auth(token)).json()
        assert second == first
        assert len(_practice_events(db_session, token)) == 1

    def test_a_different_answer_to_an_answered_interaction_is_409(self, client, db_session):
        token = _signup(client, "gap4-twice", "gap4t@test.com")
        topic = _topic(client, token)
        _seed(db_session, token, topic["id"])
        iid = _session(client, token, topic["id"])["interaction_id"]
        url = "/api/kb/practice/answer"

        assert client.post(url, json={"interaction_id": iid, "answer": "Alpha"}, headers=_auth(token)).status_code == 200
        r = client.post(url, json={"interaction_id": iid, "answer": "Beta"}, headers=_auth(token))
        assert r.status_code == 409
        assert len(_practice_events(db_session, token)) == 1

    def test_stale_interaction_superseded_by_a_new_session_is_409(self, client, db_session):
        token = _signup(client, "gap4-stale", "gap4s@test.com")
        topic = _topic(client, token)
        _seed(db_session, token, topic["id"])
        first = _session(client, token, topic["id"])
        _session(client, token, topic["id"])

        r = client.post(
            "/api/kb/practice/answer",
            json={"interaction_id": first["interaction_id"], "answer": "Alpha"},
            headers=_auth(token),
        )
        assert r.status_code == 409
        assert _practice_events(db_session, token) == []

    def test_unknown_interaction_is_404(self, client):
        token = _signup(client, "gap4-404", "gap4n@test.com")
        r = client.post(
            "/api/kb/practice/answer",
            json={"interaction_id": 999999, "answer": "Alpha"},
            headers=_auth(token),
        )
        assert r.status_code == 404

    def test_legacy_self_reported_body_is_rejected(self, client, db_session):
        token = _signup(client, "gap4-legacy", "gap4l@test.com")
        topic = _topic(client, token)
        _seed(db_session, token, topic["id"])

        r = client.post(
            "/api/kb/practice/answer",
            json={"topic_id": topic["id"], "tier": "M", "correct": True},
            headers=_auth(token),
        )
        assert r.status_code == 422
        assert _practice_events(db_session, token) == []


class TestOpenAnswerFailsClosed:
    def test_open_answer_with_no_provider_is_503_and_records_nothing(self, client, db_session):
        from app.models import PracticeInteraction

        token = _signup(client, "gap4-open", "gap4o@test.com")
        topic = _topic(client, token)
        _seed(db_session, token, topic["id"], text_="Name the process.", options=None)
        iid = _session(client, token, topic["id"])["interaction_id"]

        r = client.post(
            "/api/kb/practice/answer",
            json={"interaction_id": iid, "answer": "osmosis"},
            headers=_auth(token),
        )
        assert r.status_code == 503
        assert _practice_events(db_session, token) == []

        # Still pending: nothing was recorded, so a later attempt can grade it.
        db_session.expire_all()
        assert db_session.get(PracticeInteraction, iid).status == "pending"
