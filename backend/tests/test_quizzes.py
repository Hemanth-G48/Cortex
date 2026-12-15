"""Tests for quiz generation and attempts."""
from __future__ import annotations

import pytest
from unittest.mock import patch


def _make_unit(db):
    from app.models import CurriculumSubject, CurriculumUnit, Material
    subject = CurriculumSubject(
        program_id=1,
        name="Quiz Subject",
        code="QUIZ-SUBJ",
        semester=9,
        credits=3,
        is_active=True,
    )
    db.add(subject)
    db.commit()
    db.refresh(subject)
    unit = CurriculumUnit(
        subject_id=subject.id,
        unit_number=1,
        name="Quiz Unit",
        description="A quiz test unit",
    )
    db.add(unit)
    db.commit()
    db.refresh(unit)

    # Material with enough extracted text for quiz generation (>= 50 chars).
    db.add(Material(
        unit_id=unit.id,
        title="Quiz Notes",
        file_type="txt",
        file_url="/uploads/quiz-notes.txt",
        file_size=200,
        original_file_name="quiz-notes.txt",
        extracted_text=(
            "Dynamic programming solves problems by breaking them into overlapping "
            "subproblems. It stores intermediate results to avoid recomputation. "
            "Common applications include the knapsack problem and longest common "
            "subsequence."
        ),
    ))
    db.commit()
    return unit


class TestQuizzesCreate:
    def test_create_quiz_returns_quiz(self, client, db_session):
        unit = _make_unit(db_session)
        token = client.post("/api/auth/login", json={}).json()["token"]

        mock_questions = [
            {
                "question": "What is 2+2?",
                "options": ["3", "4", "5", "6"],
                "correct_index": 1,
                "explanation": "Basic arithmetic",
            }
        ]

        import json

        checked = (json.dumps({"questions": mock_questions}), None, None)
        with patch("app.services.ai_client.generate_checked", return_value=checked):
            resp = client.post(
                "/api/quizzes",
                json={"unit_id": unit.id, "num_questions": 1, "difficulty": "easy"},
                headers={"Authorization": f"Bearer {token}"},
            )

        assert resp.status_code == 200
        data = resp.json()
        assert "id" in data
        assert data["unit_id"] == unit.id
        assert data["difficulty"] == "easy"
        assert len(data["questions"]) == 1

    @pytest.mark.parametrize(
        "checked",
        [
            (None, "empty_output", "The AI provider returned no output."),
            (None, "malformed_output", "The AI provider returned malformed output."),
            ("not json at all", None, None),
        ],
    )
    def test_ai_enabled_unusable_output_is_422_and_nothing_saved(
        self, client, db_session, monkeypatch, checked
    ):
        """H4: AI enabled but unusable output must not save or serve demo questions."""
        monkeypatch.setattr("app.services.ai_client.ai_available", lambda: True)
        unit = _make_unit(db_session)
        token = client.post("/api/auth/login", json={}).json()["token"]

        with patch("app.services.ai_client.generate_checked", return_value=checked):
            resp = client.post(
                "/api/quizzes",
                json={"unit_id": unit.id, "num_questions": 3, "difficulty": "medium"},
                headers={"Authorization": f"Bearer {token}"},
            )

        assert resp.status_code == 422, resp.text
        from app.models import Quiz
        assert db_session.query(Quiz).count() == 0

    @pytest.mark.parametrize(
        "kind", ["unavailable", "timeout", "rate_limit", "auth", "http_error", "interrupted"]
    )
    def test_ai_provider_outage_is_503_and_nothing_saved(
        self, client, db_session, monkeypatch, kind
    ):
        """H4: a model outage is a 503 as on the note-quiz path, never a 422."""
        monkeypatch.setattr("app.services.ai_client.ai_available", lambda: True)
        unit = _make_unit(db_session)
        token = client.post("/api/auth/login", json={}).json()["token"]

        with patch(
            "app.services.ai_client.generate_checked",
            return_value=(None, kind, "The AI provider could not be reached."),
        ):
            resp = client.post(
                "/api/quizzes",
                json={"unit_id": unit.id, "num_questions": 3, "difficulty": "medium"},
                headers={"Authorization": f"Bearer {token}"},
            )

        assert resp.status_code == 503, resp.text
        assert "no quiz was saved" in resp.text
        from app.models import Quiz
        assert db_session.query(Quiz).count() == 0

    def test_ai_generation_exception_is_503_and_nothing_saved(
        self, client, db_session, monkeypatch
    ):
        """H4: an unexpected exception surfaces as 503 (as the note path does), not a 500."""
        monkeypatch.setattr("app.services.ai_client.ai_available", lambda: True)
        unit = _make_unit(db_session)
        token = client.post("/api/auth/login", json={}).json()["token"]

        with patch(
            "app.services.ai_client.generate_checked",
            side_effect=RuntimeError("provider timeout"),
        ):
            resp = client.post(
                "/api/quizzes",
                json={"unit_id": unit.id, "num_questions": 3, "difficulty": "medium"},
                headers={"Authorization": f"Bearer {token}"},
            )

        assert resp.status_code == 503, resp.text
        assert "no quiz was saved" in resp.text
        from app.models import Quiz
        assert db_session.query(Quiz).count() == 0

    def test_ai_disabled_saves_demo_labelled_demo(self, client, db_session, monkeypatch):
        """H4: with AI disabled the demo quiz is saved and labelled generation_source='demo'."""
        monkeypatch.setattr("app.services.ai_client.ai_available", lambda: False)
        unit = _make_unit(db_session)
        token = client.post("/api/auth/login", json={}).json()["token"]

        resp = client.post(
            "/api/quizzes",
            json={"unit_id": unit.id, "num_questions": 3, "difficulty": "medium"},
            headers={"Authorization": f"Bearer {token}"},
        )

        assert resp.status_code == 200, resp.text
        data = resp.json()
        assert data["generation_source"] == "demo"
        assert len(data["questions"]) == 3
        from app.models import Quiz
        assert db_session.query(Quiz).get(data["id"]).generation_source == "demo"