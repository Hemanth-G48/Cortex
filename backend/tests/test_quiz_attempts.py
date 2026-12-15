"""Tests for quiz attempt scoring."""
from __future__ import annotations

import json

import pytest
from unittest.mock import patch


def _make_unit(db):
    from app.models import CurriculumSubject, CurriculumUnit, Material
    subject = CurriculumSubject(
        program_id=1,
        name="Attempt Subject",
        code="ATTEMPT-SUBJ",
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
        name="Attempt Unit",
        description="A quiz attempt test unit",
    )
    db.add(unit)
    db.commit()
    db.refresh(unit)

    # Material with enough extracted text for quiz generation (>= 50 chars).
    db.add(Material(
        unit_id=unit.id,
        title="Attempt Notes",
        file_type="txt",
        file_url="/uploads/attempt-notes.txt",
        file_size=200,
        original_file_name="attempt-notes.txt",
        extracted_text=(
            "Sorting algorithms arrange data in a specific order. Common examples "
            "include quicksort, mergesort, and heapsort. Their time complexities "
            "vary and matter for large inputs."
        ),
    ))
    db.commit()
    return unit


class TestQuizAttempts:
    def test_attempt_returns_score_total_percentage_results(self, client, db_session):
        unit = _make_unit(db_session)
        token = client.post("/api/auth/login", json={}).json()["token"]

        mock_questions = [
            {
                "question": "Q1?",
                "options": ["A", "B", "C", "D"],
                "correct_index": 0,
                "explanation": "Expl 1",
            },
            {
                "question": "Q2?",
                "options": ["A", "B", "C", "D"],
                "correct_index": 2,
                "explanation": "Expl 2",
            },
        ]

        with patch("app.services.ai_client.generate_checked", return_value=(json.dumps({"questions": mock_questions}), None, None)):
            resp = client.post(
                "/api/quizzes",
                json={"unit_id": unit.id, "num_questions": 2, "difficulty": "medium"},
                headers={"Authorization": f"Bearer {token}"},
            )
        quiz_id = resp.json()["id"]
        assert resp.json()["generation_source"] == "ai"

        # GET returns the same additive provenance field.
        loaded = client.get(
            f"/api/quizzes/{quiz_id}",
            headers={"Authorization": f"Bearer {token}"},
        )
        assert loaded.status_code == 200
        assert loaded.json()["generation_source"] == "ai"
        resp2 = client.post(
            f"/api/quizzes/{quiz_id}/attempt",
            json={"answers": [0, 1]},
            headers={"Authorization": f"Bearer {token}"},
        )

        assert resp2.status_code == 200
        data = resp2.json()
        assert data["score"] == 1
        assert data["total"] == 2
        assert data["percentage"] == 50.0
        assert len(data["results"]) == 2
        assert data["results"][0]["correct"] is True
        assert data["results"][1]["correct"] is False

    def test_attempt_validates_answer_bounds(self, client, db_session):
        unit = _make_unit(db_session)
        token = client.post("/api/auth/login", json={}).json()["token"]

        mock_questions = [
            {
                "question": "Q1?",
                "options": ["A", "B", "C", "D"],
                "correct_index": 0,
                "explanation": "",
            },
        ]

        with patch("app.services.ai_client.generate_checked", return_value=(json.dumps({"questions": mock_questions}), None, None)):
            resp = client.post(
                "/api/quizzes",
                json={"unit_id": unit.id, "num_questions": 1, "difficulty": "easy"},
                headers={"Authorization": f"Bearer {token}"},
            )
        quiz_id = resp.json()["id"]

        # Answer index out of bounds (4 is not a valid index for 4 options 0-3)
        resp2 = client.post(
            f"/api/quizzes/{quiz_id}/attempt",
            json={"answers": [4]},
            headers={"Authorization": f"Bearer {token}"},
        )

        assert resp2.status_code == 200
        data = resp2.json()
        assert data["score"] == 0
        assert data["total"] == 1

    def test_attempt_invalid_answer_index_handled(self, client, db_session):
        unit = _make_unit(db_session)
        token = client.post("/api/auth/login", json={}).json()["token"]

        mock_questions = [
            {
                "question": "Q1?",
                "options": ["A", "B", "C", "D"],
                "correct_index": 0,
                "explanation": "",
            },
        ]

        with patch("app.services.ai_client.generate_checked", return_value=(json.dumps({"questions": mock_questions}), None, None)):
            resp = client.post(
                "/api/quizzes",
                json={"unit_id": unit.id, "num_questions": 1, "difficulty": "easy"},
                headers={"Authorization": f"Bearer {token}"},
            )
        quiz_id = resp.json()["id"]

        # None as answer (missing)
        resp2 = client.post(
            f"/api/quizzes/{quiz_id}/attempt",
            json={"answers": [None]},
            headers={"Authorization": f"Bearer {token}"},
        )

        assert resp2.status_code == 200
        data = resp2.json()
        assert data["score"] == 0


class TestQuizHistoryValidation:
    """H5: POST /api/quizzes/history requires an existing quiz_id."""

    @staticmethod
    def _stored_quiz(db):
        from app.models import Quiz

        quiz = Quiz(
            unit_id=None,
            questions=[
                {
                    "question": "Q1?",
                    "options": ["A", "B", "C", "D"],
                    "correct_index": 0,
                    "explanation": "",
                }
            ],
            difficulty="medium",
        )
        db.add(quiz)
        db.commit()
        db.refresh(quiz)
        return quiz

    def test_history_creates_attempt_for_existing_quiz(self, client, db_session):
        from app.models import QuizAttempt

        quiz = self._stored_quiz(db_session)
        token = client.post("/api/auth/login", json={}).json()["token"]
        r = client.post(
            "/api/quizzes/history",
            json={"quiz_id": quiz.id, "score": 1, "total_questions": 1},
            headers={"Authorization": f"Bearer {token}"},
        )
        assert r.status_code == 200, r.text
        data = r.json()
        assert data["quiz_id"] == quiz.id
        assert data["score"] == 1
        assert data["total_questions"] == 1
        attempt = db_session.query(QuizAttempt).filter_by(quiz_id=quiz.id).first()
        assert attempt is not None and attempt.answers == []

    def test_history_missing_quiz_id_is_422_and_inserts_nothing(
        self, client, db_session
    ):
        from app.models import QuizAttempt

        token = client.post("/api/auth/login", json={}).json()["token"]
        r = client.post(
            "/api/quizzes/history",
            json={"score": 2, "total_questions": 3},
            headers={"Authorization": f"Bearer {token}"},
        )
        assert r.status_code == 422
        assert db_session.query(QuizAttempt).count() == 0

    def test_history_zero_quiz_id_is_422_and_inserts_nothing(
        self, client, db_session
    ):
        from app.models import QuizAttempt

        token = client.post("/api/auth/login", json={}).json()["token"]
        r = client.post(
            "/api/quizzes/history",
            json={"quiz_id": 0, "score": 2, "total_questions": 3},
            headers={"Authorization": f"Bearer {token}"},
        )
        assert r.status_code == 422
        assert db_session.query(QuizAttempt).count() == 0

    def test_history_nonexistent_quiz_id_is_404_and_inserts_nothing(
        self, client, db_session
    ):
        from app.models import QuizAttempt

        token = client.post("/api/auth/login", json={}).json()["token"]
        r = client.post(
            "/api/quizzes/history",
            json={"quiz_id": 999999, "score": 2, "total_questions": 3},
            headers={"Authorization": f"Bearer {token}"},
        )
        assert r.status_code == 404
        assert db_session.query(QuizAttempt).count() == 0