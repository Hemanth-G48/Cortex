"""GAP-06 — three-phase practice-question pipeline (services/kb/question_pipeline.py).

explore (deterministic) -> plan (deterministic) -> generate (one model call per
question, strict validation, one repair attempt, duplicate skip, budget guard).
Candidates persist as ``pending`` only. When nothing valid comes back the
labelled template fallback is used and the metadata says why.
"""
from __future__ import annotations

import json
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.pool import StaticPool

from app.services.kb import question_pipeline as P

SYLLABUS = """\
# Machine Learning

Fall 2026

## Unit 1: Foundations
- Linear algebra review
"""


@pytest.fixture(autouse=True)
def _disable_ai(monkeypatch):
    monkeypatch.setattr("app.config.settings.AI_ENABLED", False)


def _signup(client, uname="gap6-user", email="gap6@test.com"):
    resp = client.post(
        "/api/auth/signup",
        json={"name": "Gap6", "username": uname, "email": email,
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


def _mcq(q, answer="MSE"):
    return {"question": q, "options": ["MSE", "Cross-entropy", "Hinge", "Focal"], "answer": answer,
            "explanation": "Because.", "bloom_level": "Understand"}


def _numeric(q, answer="42"):
    return {"question": q, "answer": answer, "bloom_level": "Apply"}


def _short(q, answer="gradient descent", accepted=("gradient descent method",)):
    return {"question": q, "answer": answer, "accepted_answers": list(accepted), "bloom_level": "Remember"}


# --------------------------------------------------------------------------- #
# Pure pieces
# --------------------------------------------------------------------------- #
class TestPlan:
    def test_plan_spreads_count_across_requested_types_in_order(self):
        assert P.plan_types(5, ["choice", "numeric"]) == ["choice", "numeric", "choice", "numeric", "choice"]

    def test_default_plan_is_all_choice(self):
        assert P.plan_types(3, None) == ["choice", "choice", "choice"]


class TestValidation:
    def test_valid_choice_is_kept_with_its_answer_option(self):
        cand, reason = P.validate_candidate(_mcq("Which loss for regression?"), "choice")
        assert reason == ""
        assert cand["answer"] == "MSE"
        assert cand["options"] == ["MSE", "Cross-entropy", "Hinge", "Focal"]

    def test_choice_answer_must_be_one_of_the_options(self):
        cand, reason = P.validate_candidate(_mcq("Which?", answer="Ridge"), "choice")
        assert cand is None and "option" in reason

    def test_choice_needs_exactly_four_distinct_options(self):
        bad = _mcq("Which?")
        bad["options"] = ["MSE", "MSE", "Hinge", "Focal"]
        assert P.validate_candidate(bad, "choice")[0] is None

    def test_numeric_answer_must_be_a_number(self):
        assert P.validate_candidate(_numeric("How fast?", "42"), "numeric")[0] is not None
        cand, reason = P.validate_candidate(_numeric("How fast?", "forty"), "numeric")
        assert cand is None and reason

    def test_short_answer_keeps_accepted_phrasings_and_has_no_options(self):
        cand, _ = P.validate_candidate(_short("Name the method."), "short_answer")
        assert cand["options"] is None
        assert cand["accepted_answers"] == ["gradient descent method"]

    def test_unknown_type_and_non_object_are_rejected(self):
        assert P.validate_candidate(_short("x?"), "essay")[0] is None
        assert P.validate_candidate(["not", "an", "object"], "choice")[0] is None


# --------------------------------------------------------------------------- #
# Pipeline run, with the model mocked
# --------------------------------------------------------------------------- #
@pytest.fixture
def ai_on(monkeypatch):
    monkeypatch.setattr("app.services.ai_client.ai_available", lambda: True)
    monkeypatch.setattr("app.services.kb.question_pipeline.budget_allows", lambda *a, **k: True)
    monkeypatch.setattr("app.services.kb.question_pipeline.record_generation", lambda *a, **k: None)


EXPLORE_REPLY = {"ideas": ["Organelles", "Energy"]}  # explore phase: opaque JSON, only its text is read
PLAN_REPLY = {"items": [{"type": "choice", "idea": "Organelles"}]}  # plan phase: opaque JSON


def _replies(monkeypatch, replies):
    """Feed one reply per model call, in order; record the prompts.

    A run makes explore and plan calls first, then one call per question, so
    scripted replies start with EXPLORE_REPLY, PLAN_REPLY.
    """
    prompts: list[str] = []
    queue = list(replies)

    def _fake(prompt, **_k):
        prompts.append(prompt)
        return queue.pop(0) if queue else None

    monkeypatch.setattr("app.services.ai_client.generate_json", _fake)
    return prompts


class TestRun:
    def test_three_questions_explore_plan_then_one_call_each_and_mode_is_ai(
        self, client, db_session, monkeypatch, ai_on
    ):
        token = _signup(client)
        topic = _topic(client, token)
        from app.models import Topic

        topic_row = db_session.get(Topic, topic["id"])
        user_id = topic_row.user_id
        prompts = _replies(monkeypatch, [EXPLORE_REPLY, PLAN_REPLY,
                                         _mcq("Q one?"), _numeric("Q two?"), _mcq("Q three?")])

        cands, meta = P.run(db_session, user_id, topic_row, count=3, difficulty="M",
                            question_types=["choice", "numeric"], existing_hashes=set())
        assert [c["question"] for c in cands] == ["Q one?", "Q two?", "Q three?"]
        assert [c["question_type"] for c in cands] == ["choice", "numeric", "choice"]
        assert len(prompts) == 5  # explore + plan + one per question (N + 2)
        assert meta["mode"] == "ai" and meta["fallback_reason"] is None and meta["fallback"] is False
        assert meta["calls"] == 5 and meta["repaired"] == 0

    def test_explore_and_plan_outputs_reach_the_question_prompts(self, client, db_session, monkeypatch, ai_on):
        token = _signup(client, "gap6-ctx", "gap6c@test.com")
        topic = _topic(client, token)
        from app.models import Topic

        topic_row = db_session.get(Topic, topic["id"])
        explore = {"ideas": ["ideas-marker-7731"]}
        prompts = _replies(monkeypatch, [explore, PLAN_REPLY, _mcq("Q ctx?")])

        P.run(db_session, topic_row.user_id, topic_row, count=1, difficulty="M",
              question_types=["choice"], existing_hashes=set())
        assert "ideas-marker-7731" in prompts[2]

    def test_reply_wrapping_its_question_in_a_questions_list_is_accepted(
        self, client, db_session, monkeypatch, ai_on
    ):
        token = _signup(client, "gap6-wrap", "gap6w@test.com")
        topic = _topic(client, token)
        from app.models import Topic

        topic_row = db_session.get(Topic, topic["id"])
        prompts = _replies(monkeypatch, [EXPLORE_REPLY, PLAN_REPLY, {"questions": [_mcq("Q wrapped?")]}])

        cands, meta = P.run(db_session, topic_row.user_id, topic_row, count=1, difficulty="M",
                            question_types=["choice"], existing_hashes=set())
        assert [c["question"] for c in cands] == ["Q wrapped?"]
        assert len(prompts) == 3 and meta["repaired"] == 0 and meta["fallback"] is False

    def test_invalid_reply_gets_one_repair_attempt(self, client, db_session, monkeypatch, ai_on):
        token = _signup(client, "gap6-repair", "gap6r@test.com")
        topic = _topic(client, token)
        from app.models import Topic

        topic_row = db_session.get(Topic, topic["id"])
        bad = _mcq("Q fixed?", answer="Not an option")
        prompts = _replies(monkeypatch, [EXPLORE_REPLY, PLAN_REPLY, bad, _mcq("Q fixed?")])

        cands, meta = P.run(db_session, topic_row.user_id, topic_row, count=1, difficulty="M",
                            question_types=["choice"], existing_hashes=set())
        assert [c["question"] for c in cands] == ["Q fixed?"]
        assert len(prompts) == 4
        assert "rejected" in prompts[3].lower()  # the repair prompt names the rejection
        assert meta["repaired"] == 1 and meta["calls"] == 4

    def test_still_invalid_after_repair_is_dropped_and_falls_back_when_nothing_is_left(
        self, client, db_session, monkeypatch, ai_on
    ):
        token = _signup(client, "gap6-drop", "gap6d@test.com")
        topic = _topic(client, token)
        from app.models import Topic

        topic_row = db_session.get(Topic, topic["id"])
        bad = _mcq("Never valid?", answer="Nope")
        _replies(monkeypatch, [EXPLORE_REPLY, PLAN_REPLY, bad, bad])

        cands, meta = P.run(db_session, topic_row.user_id, topic_row, count=1, difficulty="M",
                            question_types=["choice"], existing_hashes=set())
        assert meta["rejected"] == 1
        assert meta["mode"] == "fallback" and meta["fallback_reason"] == "no_valid_output"
        assert meta["fallback"] is True
        assert cands and all(c["question_type"] == "choice" for c in cands)

    def test_existing_questions_are_not_generated_again_and_are_shown_to_the_model(
        self, client, db_session, monkeypatch, ai_on
    ):
        token = _signup(client, "gap6-hist", "gap6h@test.com")
        topic = _topic(client, token)
        from app.models import Topic
        from app.services.kb.questions import question_hash

        topic_row = db_session.get(Topic, topic["id"])
        known = "Which loss is used for regression?"
        prompts = _replies(monkeypatch, [EXPLORE_REPLY, PLAN_REPLY, _mcq(known), _mcq("A fresh one?")])

        cands, meta = P.run(db_session, topic_row.user_id, topic_row, count=1, difficulty="M",
                            question_types=["choice"], existing_hashes={question_hash(known)},
                            recent_questions=[known])
        # The duplicate is never kept: the slot asks again and the fresh question is used.
        assert [c["question"] for c in cands] == ["A fresh one?"]
        assert meta["duplicates"] == 1 and meta["repaired"] == 1
        assert known in prompts[2]
        assert "repeats a question" in prompts[3]

    def test_budget_exhaustion_makes_no_call_and_falls_back(self, client, db_session, monkeypatch):
        token = _signup(client, "gap6-budget", "gap6b@test.com")
        topic = _topic(client, token)
        from app.models import Topic

        topic_row = db_session.get(Topic, topic["id"])
        monkeypatch.setattr("app.services.ai_client.ai_available", lambda: True)
        monkeypatch.setattr("app.services.kb.question_pipeline.budget_allows", lambda *a, **k: False)
        prompts = _replies(monkeypatch, [_mcq("never asked?")])

        cands, meta = P.run(db_session, topic_row.user_id, topic_row, count=2, difficulty="M",
                            question_types=["choice"], existing_hashes=set())
        assert prompts == []
        assert meta["mode"] == "fallback" and meta["fallback_reason"] == "budget"
        assert meta["fallback"] is True
        assert cands

    def test_ai_unavailable_is_labelled_fallback_with_no_calls(self, client, db_session, monkeypatch):
        token = _signup(client, "gap6-off", "gap6o@test.com")
        topic = _topic(client, token)
        from app.models import Topic

        topic_row = db_session.get(Topic, topic["id"])
        monkeypatch.setattr("app.services.ai_client.ai_available", lambda: False)
        prompts = _replies(monkeypatch, [])

        cands, meta = P.run(db_session, topic_row.user_id, topic_row, count=2, difficulty="M",
                            question_types=["choice"], existing_hashes=set())
        assert prompts == []
        assert meta["mode"] == "fallback" and meta["fallback_reason"] == "ai_unavailable" and meta["calls"] == 0
        assert len(cands) == 2


# --------------------------------------------------------------------------- #
# Endpoint and persistence
# --------------------------------------------------------------------------- #
class TestGenerateEndpoint:
    def test_typed_generation_persists_pending_questions_with_type_and_accepted_answers(
        self, client, db_session, monkeypatch
    ):
        from app.models import PracticeQuestion

        token = _signup(client, "gap6-ep", "gap6e@test.com")
        topic = _topic(client, token)
        monkeypatch.setattr("app.services.ai_client.ai_available", lambda: True)
        monkeypatch.setattr("app.services.kb.question_pipeline.budget_allows", lambda *a, **k: True)
        monkeypatch.setattr("app.services.kb.question_pipeline.record_generation", lambda *a, **k: None)
        _replies(monkeypatch, [EXPLORE_REPLY, PLAN_REPLY,
                               _short("Name the optimiser.", answer="gradient descent",
                                      accepted=["gradient descent method"])])

        r = client.post(
            "/api/kb/practice/generate",
            json={"topic_id": topic["id"], "count": 1, "question_types": ["short_answer"]},
            headers=_auth(token),
        )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["generated"] == 1
        assert body["pipeline"]["mode"] == "ai"
        item = body["items"][0]
        assert item["question_type"] == "short_answer"
        assert item["status"] == "pending"
        assert item["options"] == []

        row = db_session.get(PracticeQuestion, item["id"])
        assert row.question_type == "short_answer"
        assert json.loads(row.accepted_answers_json) == ["gradient descent method"]

    def test_ai_generated_question_is_stored_labelled_ai(self, client, db_session, monkeypatch):
        from app.models import PracticeQuestion

        token = _signup(client, "f2-ai", "f2a@test.com")
        topic = _topic(client, token)
        monkeypatch.setattr("app.services.ai_client.ai_available", lambda: True)
        monkeypatch.setattr("app.services.kb.question_pipeline.budget_allows", lambda *a, **k: True)
        monkeypatch.setattr("app.services.kb.question_pipeline.record_generation", lambda *a, **k: None)
        _replies(monkeypatch, [EXPLORE_REPLY, PLAN_REPLY, _short("Name the optimiser.", answer="SGD")])

        r = client.post("/api/kb/practice/generate",
                        json={"topic_id": topic["id"], "count": 1, "question_types": ["short_answer"]},
                        headers=_auth(token))
        assert r.status_code == 200, r.text
        item = r.json()["items"][0]
        assert item["generation_source"] == "ai"
        assert db_session.get(PracticeQuestion, item["id"]).generation_source == "ai"

    def test_fallback_question_is_stored_labelled_demo(self, client, db_session, monkeypatch):
        from app.models import PracticeQuestion

        token = _signup(client, "f2-demo", "f2d@test.com")
        topic = _topic(client, token)
        monkeypatch.setattr("app.services.ai_client.ai_available", lambda: False)
        _replies(monkeypatch, [])

        r = client.post("/api/kb/practice/generate", json={"topic_id": topic["id"], "count": 2},
                        headers=_auth(token))
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["pipeline"]["fallback"] is True
        assert body["items"] and all(i["generation_source"] == "demo" for i in body["items"])
        for item in body["items"]:
            assert db_session.get(PracticeQuestion, item["id"]).generation_source == "demo"

    def test_count_above_twenty_is_rejected(self, client):
        token = _signup(client, "gap6-max", "gap6m@test.com")
        r = client.post("/api/kb/practice/generate", json={"topic_id": 1, "count": 21}, headers=_auth(token))
        assert r.status_code == 422

    def test_unknown_question_type_is_rejected(self, client):
        token = _signup(client, "gap6-type", "gap6t@test.com")
        r = client.post(
            "/api/kb/practice/generate",
            json={"topic_id": 1, "count": 2, "question_types": ["essay"]},
            headers=_auth(token),
        )
        assert r.status_code == 422


class TestSchemaMigration:
    def test_old_practice_questions_table_gains_the_new_columns(self, monkeypatch):
        import app.database as database
        from app.database import Base
        import app.models  # noqa: F401

        engine = create_engine("sqlite://", poolclass=StaticPool)
        old_tables = [t for t in Base.metadata.sorted_tables if t.name != "practice_interactions"]
        Base.metadata.create_all(bind=engine, tables=old_tables)
        with engine.begin() as conn:
            conn.execute(text("ALTER TABLE practice_questions RENAME TO practice_questions_new"))
            conn.execute(text(
                "CREATE TABLE practice_questions (id INTEGER PRIMARY KEY, user_id INTEGER, "
                "topic_id INTEGER, question TEXT NOT NULL, options TEXT, answer TEXT, "
                "explanation TEXT, bloom_level VARCHAR(30), difficulty VARCHAR(1), "
                "source_chunk_ids TEXT, status VARCHAR(10), question_hash VARCHAR(64) NOT NULL, "
                "created_at DATETIME)"
            ))
            conn.execute(text("INSERT INTO practice_questions (id, user_id, topic_id, question, answer, status, "
                              "question_hash) VALUES (1, 1, 1, 'kept', 'x', 'approved', 'h1')"))
            conn.execute(text("DROP TABLE practice_questions_new"))
        monkeypatch.setattr(database, "engine", engine)
        database.migrate_schema()

        cols = {c["name"] for c in inspect(engine).get_columns("practice_questions")}
        assert {"question_type", "accepted_answers_json", "generation_source"} <= cols
        with engine.connect() as conn:
            row = conn.execute(text(
                "SELECT question, question_type, generation_source FROM practice_questions WHERE id = 1"
            )).one()
        assert row.question == "kept"
        assert row.question_type == "choice"
        # Legacy rows have unknown provenance; they are not relabelled as AI or demo.
        assert row.generation_source is None
