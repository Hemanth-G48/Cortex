"""Idea 33 — note-quiz tests.

Note → quiz happy path (mocked), min-content 422, provenance link recorded,
AI-enabled generation failure → 503 with nothing persisted, deterministic
demo quiz only when AI is disabled (labelled generation_source="demo"), and the
quizzes.generation_source column migration.
"""
from __future__ import annotations

import json
from unittest.mock import patch

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.models import KbQuizLink, Quiz


def _model_reply(value):
    """generate_checked's (text, error_kind, error_detail) for a model answer."""
    return (json.dumps(value), None, None)


def _signup(client, uname="qz-user", email="qz@test.com"):
    resp = client.post(
        "/api/auth/signup",
        json={"name": "Qz", "username": uname, "email": email,
              "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["token"]


def _upload(client, token, name="note.md", content=b"# Title\n\n" + b"word " * 200):
    resp = client.post(
        "/api/kb/documents/upload",
        headers={"Authorization": f"Bearer {token}"},
        files={"file": (name, content, "test.md")},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["document"]["id"]


class TestNoteQuiz:
    def test_mocked_note_quiz(self, client, db_session):
        token = _signup(client)
        doc_id = _upload(client, token)
        mock = {
            "questions": [
                {"question": "Q1?", "options": ["a", "b", "c", "d"], "correct_index": 0, "explanation": "e1", "evidence": "word word word word word word word"},
                {"question": "Q2?", "options": ["a", "b", "c", "d"], "correct_index": 1, "explanation": "e2", "evidence": "word word word word word word word"},
            ]
        }
        with patch("app.services.ai_client.generate_checked", return_value=_model_reply(mock)):
            r = client.post(
                "/api/kb/quizzes",
                json={"document_id": doc_id, "num_questions": 2, "difficulty": "easy"},
                headers={"Authorization": f"Bearer {token}"},
            )
        assert r.status_code == 200, r.text
        data = r.json()
        assert data["document_id"] == doc_id
        assert len(data["questions"]) == 2
        assert data["difficulty"] == "easy"

        # Provenance link recorded (phrase 26).
        link = db_session.query(KbQuizLink).filter_by(quiz_id=data["id"]).first()
        assert link is not None and link.document_id == doc_id
        quiz = db_session.query(Quiz).get(data["id"])
        assert quiz.unit_id is None  # note quizzes have no curriculum unit
        assert quiz.generation_source == "ai"

    def test_reverse_provenance_endpoint(self, client, db_session):
        token = _signup(client)
        doc_id = _upload(client, token)
        with patch("app.services.ai_client.generate_checked", return_value=_model_reply({
            "questions": [{"question": "Q?", "options": ["a", "b", "c", "d"],
                           "correct_index": 0, "explanation": "e", "evidence": "word word word word word word word"}]})):
            r = client.post(
                "/api/kb/quizzes",
                json={"document_id": doc_id},
                headers={"Authorization": f"Bearer {token}"},
            )
        quiz_id = r.json()["id"]
        r2 = client.get(
            f"/api/kb/quizzes/{quiz_id}/document",
            headers={"Authorization": f"Bearer {token}"},
        )
        assert r2.status_code == 200
        assert r2.json()["id"] == doc_id

    def test_min_content_gateway_422(self, client):
        token = _signup(client)
        doc_id = _upload(client, token, content=b"tiny")
        r = client.post(
            "/api/kb/quizzes",
            json={"document_id": doc_id},
            headers={"Authorization": f"Bearer {token}"},
        )
        assert r.status_code == 422

    def test_fallback_quiz_when_ai_disabled(self, client, db_session, monkeypatch):
        from app.config import settings
        monkeypatch.setattr(settings, "AI_ENABLED", False)
        token = _signup(client)
        doc_id = _upload(client, token)
        r = client.post(
            "/api/kb/quizzes",
            json={"document_id": doc_id, "num_questions": 5},
            headers={"Authorization": f"Bearer {token}"},
        )
        assert r.status_code == 200, r.text
        # Deterministic demo quiz always has 3 questions.
        assert len(r.json()["questions"]) == 3
        quiz = db_session.query(Quiz).get(r.json()["id"])
        assert quiz is not None
        assert quiz.generation_source == "demo"

    def test_ai_enabled_failure_returns_503_and_persists_nothing(
        self, client, db_session, monkeypatch
    ):
        """H4: AI enabled + provider exception must never persist/serve demo."""
        monkeypatch.setattr("app.services.ai_client.ai_available", lambda: True)
        token = _signup(client)
        doc_id = _upload(client, token)
        with patch(
            "app.services.ai_client.generate_checked",
            return_value=(None, "timeout", "provider timeout"),
        ):
            r = client.post(
                "/api/kb/quizzes",
                json={"document_id": doc_id, "num_questions": 5},
                headers={"Authorization": f"Bearer {token}"},
            )
        assert r.status_code == 503, r.text
        assert "no quiz was saved" in r.text
        assert db_session.query(Quiz).count() == 0
        assert db_session.query(KbQuizLink).count() == 0

    def test_per_user_isolation(self, client):
        token_a = _signup(client, "qz-a", "qza@test.com")
        token_b = _signup(client, "qz-b", "qzb@test.com")
        doc_id = _upload(client, token_a)
        r = client.post(
            "/api/kb/quizzes",
            json={"document_id": doc_id},
            headers={"Authorization": f"Bearer {token_b}"},
        )
        assert r.status_code == 404


class TestQuizzesGenerationSourceMigration:
    def test_legacy_quizzes_gain_generation_source_default_ai(self, monkeypatch):
        """Existing quiz rows must read generation_source="ai" after startup."""
        import app.database as database

        legacy = create_engine(
            "sqlite://",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        with legacy.begin() as conn:
            # Stub every other registered migration table (PRAGMA on a missing
            # table returns empty, but stubs keep the pattern explicit).
            for table in database.COLUMN_MIGRATIONS:
                if table == "quizzes":
                    continue
                conn.execute(text(f"CREATE TABLE {table} (id INTEGER PRIMARY KEY)"))
            # The real pre-feature quizzes table (nullable unit_id: the
            # note-quiz relaxation already shipped; no table rebuild needed).
            conn.execute(
                text(
                    "CREATE TABLE quizzes ("
                    "id INTEGER PRIMARY KEY, unit_id INTEGER, questions JSON, "
                    "difficulty VARCHAR(20), created_at DATETIME)"
                )
            )
            conn.execute(
                text(
                    "INSERT INTO quizzes (unit_id, questions, difficulty) "
                    "VALUES (NULL, '[]', 'medium')"
                )
            )

        monkeypatch.setattr(database, "engine", legacy)
        database.migrate_schema()

        with legacy.connect() as conn:
            cols = {
                row[1]
                for row in conn.execute(text("PRAGMA table_info(quizzes)")).fetchall()
            }
            assert "generation_source" in cols
            value = conn.execute(
                text("SELECT generation_source FROM quizzes")
            ).scalar_one()
            assert value == "ai"

        # The legacy row loads through the ORM with the back-filled label.
        LegacySession = sessionmaker(bind=legacy)
        session = LegacySession()
        row = session.query(Quiz).first()
        assert row is not None and row.generation_source == "ai"
        session.close()

        # Exactly one registry entry for the table; a second run is a no-op.
        assert [k for k in database.COLUMN_MIGRATIONS if k == "quizzes"] == ["quizzes"]
        database.migrate_schema()
        with legacy.connect() as conn:
            value = conn.execute(
                text("SELECT generation_source FROM quizzes")
            ).scalar_one()
            assert value == "ai"


class TestNoteQuizProvenance:
    """GAP-07: a note quiz serves no answer key or evidence until it is attempted,
    keeps its generation source, links back to the note, and returns the
    evidence quote once the attempt is scored."""

    def test_served_note_quiz_hides_key_and_evidence_and_attempt_reveals_them(self, client, db_session):
        token = _signup(client)
        doc_id = _upload(client, token)
        evidence = "word word word word word word word"
        mock = {
            "questions": [
                {"question": "Q1?", "options": ["a", "b", "c", "d"], "correct_index": 2,
                 "explanation": "e1", "evidence": evidence},
                {"question": "Q2?", "options": ["a", "b", "c", "d"], "correct_index": 1,
                 "explanation": "e2", "evidence": evidence},
            ]
        }
        headers = {"Authorization": f"Bearer {token}"}
        with patch("app.services.ai_client.generate_checked", return_value=_model_reply(mock)):
            r = client.post(
                "/api/kb/quizzes",
                json={"document_id": doc_id, "num_questions": 2, "difficulty": "easy"},
                headers=headers,
            )
        assert r.status_code == 200, r.text
        created = r.json()
        assert created["generation_source"] == "ai"
        for q in created["questions"]:
            assert set(q) == {"question", "options"}

        fetched = client.get(f"/api/quizzes/{created['id']}", headers=headers).json()
        for q in fetched["questions"]:
            assert set(q) == {"question", "options"}

        doc = client.get(f"/api/kb/quizzes/{created['id']}/document", headers=headers)
        assert doc.status_code == 200
        assert doc.json()["id"] == doc_id

        scored = client.post(
            f"/api/quizzes/{created['id']}/attempt",
            json={"answers": [2, 0]},
            headers=headers,
        ).json()
        first, second = scored["results"]
        assert first["correct"] is True and first["correct_index"] == 2
        assert first["evidence"] == evidence
        assert second["correct"] is False and second["correct_index"] == 1


class TestNoteQuizOutage:
    """A model outage on the note-quiz path is a 503 with nothing saved; unusable
    model output is a 422. Same rule as the unit-quiz path (ebd150f): the call goes
    through generate_checked, which reports the failure kind."""

    OUTAGE_KINDS = ["unavailable", "timeout", "rate_limit", "auth", "http_error", "interrupted"]

    def _post(self, client, token, doc_id):
        return client.post(
            "/api/kb/quizzes",
            json={"document_id": doc_id, "num_questions": 3},
            headers={"Authorization": f"Bearer {token}"},
        )

    @pytest.mark.parametrize("kind", OUTAGE_KINDS)
    def test_provider_failure_is_503_and_persists_nothing(self, client, db_session, monkeypatch, kind):
        monkeypatch.setattr("app.services.ai_client.ai_available", lambda: True)
        token = _signup(client)
        doc_id = _upload(client, token)
        with patch(
            "app.services.ai_client.generate_checked",
            return_value=(None, kind, "provider down"),
        ) as checked:
            r = self._post(client, token, doc_id)
        assert r.status_code == 503, r.text
        assert "no quiz was saved" in r.text
        assert checked.call_count == 1
        assert db_session.query(Quiz).count() == 0
        assert db_session.query(KbQuizLink).count() == 0

    @pytest.mark.parametrize("kind", ["empty_output", "malformed_output"])
    def test_unusable_output_is_422_and_persists_nothing(self, client, db_session, monkeypatch, kind):
        monkeypatch.setattr("app.services.ai_client.ai_available", lambda: True)
        token = _signup(client)
        doc_id = _upload(client, token)
        with patch(
            "app.services.ai_client.generate_checked",
            return_value=(None, kind, "no usable reply"),
        ):
            r = self._post(client, token, doc_id)
        assert r.status_code == 422, r.text
        assert db_session.query(Quiz).count() == 0
        assert db_session.query(KbQuizLink).count() == 0
