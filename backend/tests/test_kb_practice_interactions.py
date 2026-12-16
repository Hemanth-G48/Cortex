"""GAP-03 (minimal) — durable practice interactions.

A practice session now creates a ``practice_interactions`` row that owns one
question and one answer attempt. Sessions supersede older pending rows for the
same topic. The table is additive: fresh databases get it from ``create_all``
and existing databases get it on the next boot without touching other tables.
"""
from __future__ import annotations

import pytest
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.pool import StaticPool

SYLLABUS = """\
# Machine Learning

Fall 2026

## Unit 1: Foundations
- Linear algebra review
- Probability review
"""


@pytest.fixture(autouse=True)
def _disable_ai(monkeypatch):
    monkeypatch.setattr("app.config.settings.AI_ENABLED", False)


def _signup(client, uname="gap3-user", email="gap3@test.com"):
    resp = client.post(
        "/api/auth/signup",
        json={"name": "Gap3", "username": uname, "email": email,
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


def _seed_question(db_session, token, topic_id, text_="Gap3 question one?", difficulty="M"):
    from app.models import PracticeQuestion
    from app.services.kb import KbService
    from app.services.kb.questions import question_hash

    row = PracticeQuestion(
        user_id=_user_id(token),
        topic_id=topic_id,
        question=text_,
        options=KbService.json_dumps(["Alpha", "Beta", "Gamma", "Delta"]),
        answer="Alpha",
        explanation="Alpha is right.",
        bloom_level="Understand",
        difficulty=difficulty,
        status="approved",
        question_hash=question_hash(text_),
    )
    db_session.add(row)
    db_session.commit()
    return row.id


class TestInteractionModel:
    def test_row_defaults_to_pending_and_round_trips(self, db_session, client):
        from app.models import PracticeInteraction

        token = _signup(client)
        topic = _topic(client, token)
        qid = _seed_question(db_session, token, topic["id"])

        row = PracticeInteraction(
            user_id=_user_id(token), question_id=qid, topic_id=topic["id"], tier="M"
        )
        db_session.add(row)
        db_session.commit()
        db_session.refresh(row)

        assert row.status == "pending"
        assert row.is_correct is None
        assert row.answered_at is None
        assert row.created_at is not None


class TestSessionCreatesInteraction:
    def test_session_returns_interaction_id_and_a_pending_row(self, client, db_session):
        from app.models import PracticeInteraction

        token = _signup(client)
        topic = _topic(client, token)
        qid = _seed_question(db_session, token, topic["id"])

        r = client.post("/api/kb/practice/session", json={"topic_id": topic["id"]}, headers=_auth(token))
        assert r.status_code == 200, r.text
        body = r.json()
        interaction_id = body["interaction_id"]
        assert isinstance(interaction_id, int)
        assert body["question"]["id"] == qid

        row = db_session.get(PracticeInteraction, interaction_id)
        assert row is not None
        assert row.question_id == qid
        assert row.status == "pending"
        assert row.tier == body["session"]["tier"]

    def test_new_session_supersedes_older_pending_interaction(self, client, db_session):
        from app.models import PracticeInteraction

        token = _signup(client)
        topic = _topic(client, token)
        _seed_question(db_session, token, topic["id"])

        first = client.post("/api/kb/practice/session", json={"topic_id": topic["id"]}, headers=_auth(token)).json()
        second = client.post("/api/kb/practice/session", json={"topic_id": topic["id"]}, headers=_auth(token)).json()

        db_session.expire_all()
        old = db_session.get(PracticeInteraction, first["interaction_id"])
        new = db_session.get(PracticeInteraction, second["interaction_id"])
        assert old.status == "superseded"
        assert new.status == "pending"

    def test_session_without_approved_questions_has_no_interaction(self, client, db_session):
        token = _signup(client)
        topic = _topic(client, token)

        r = client.post("/api/kb/practice/session", json={"topic_id": topic["id"]}, headers=_auth(token))
        assert r.status_code == 200, r.text
        assert r.json()["question"] is None
        assert r.json()["interaction_id"] is None


class TestSchemaMigration:
    def test_fresh_database_gets_practice_interactions_table(self):
        from app.database import Base
        import app.models  # noqa: F401  (registers every table)

        engine = create_engine("sqlite://", poolclass=StaticPool)
        Base.metadata.create_all(bind=engine)
        cols = {c["name"] for c in inspect(engine).get_columns("practice_interactions")}
        assert {
            "id", "user_id", "question_id", "topic_id", "tier", "status",
            "submitted_answer", "is_correct", "verdict_source", "feedback",
            "idempotency_key", "result_json", "created_at", "answered_at",
        } <= cols

    def test_existing_database_upgrades_additively(self, monkeypatch):
        """A database from before this change boots cleanly, gets the new table, keeps its rows.

        Real boot order is ``create_all`` then ``migrate_schema`` then ``create_all``;
        the old-shape database is every table except ``practice_interactions``.
        """
        import app.database as database
        from app.database import Base
        import app.models  # noqa: F401

        engine = create_engine("sqlite://", poolclass=StaticPool)
        old_tables = [t for t in Base.metadata.sorted_tables if t.name != "practice_interactions"]
        Base.metadata.create_all(bind=engine, tables=old_tables)
        with engine.begin() as conn:
            conn.execute(text(
                "INSERT INTO practice_questions (id, user_id, topic_id, question, answer, status, question_hash) "
                "VALUES (1, 1, 1, 'old question', 'x', 'approved', 'h1')"
            ))
        assert "practice_interactions" not in inspect(engine).get_table_names()

        monkeypatch.setattr(database, "engine", engine)
        database.migrate_schema()
        Base.metadata.create_all(bind=engine)

        with engine.connect() as conn:
            kept = conn.execute(text("SELECT question FROM practice_questions WHERE id = 1")).scalar()
        assert kept == "old question"
        assert "practice_interactions" in inspect(engine).get_table_names()
