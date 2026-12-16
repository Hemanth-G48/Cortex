"""GAP-04 / GAP-07 — quiz answer keys stay on the server until an attempt is scored.

``GET /api/quizzes/{id}`` (and the create responses) return only the question
text and options. ``POST /api/quizzes/{id}/attempt`` returns the correct index,
explanation and note evidence for each question after submission.
"""
from __future__ import annotations

import pytest

from app.services.quizzes import public_questions

QUESTIONS = [
    {
        "question": "Which is a prime?",
        "options": ["4", "5", "6", "8"],
        "correct_index": 1,
        "explanation": "5 has no divisors but 1 and itself.",
        "evidence": "five is prime because it has no other divisors",
    },
    {
        "question": "Which is even?",
        "options": ["3", "7", "10", "11"],
        "correct_index": 2,
        "explanation": "",
    },
]


@pytest.fixture(autouse=True)
def _disable_ai(monkeypatch):
    monkeypatch.setattr("app.config.settings.AI_ENABLED", False)


def _signup(client, uname="quiz-pub", email="quizpub@test.com"):
    resp = client.post(
        "/api/auth/signup",
        json={"name": "Quiz", "username": uname, "email": email,
              "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["token"]


def _auth(token):
    return {"Authorization": f"Bearer {token}"}


def _quiz(db_session):
    from app.models import Quiz

    quiz = Quiz(unit_id=None, questions=QUESTIONS, difficulty="medium", generation_source="ai")
    db_session.add(quiz)
    db_session.commit()
    return quiz.id


class TestPublicQuestions:
    def test_strips_key_explanation_and_evidence_and_keeps_order(self):
        out = public_questions(QUESTIONS)
        assert out == [
            {"question": "Which is a prime?", "options": ["4", "5", "6", "8"]},
            {"question": "Which is even?", "options": ["3", "7", "10", "11"]},
        ]

    def test_empty_input_is_empty(self):
        assert public_questions(None) == []
        assert public_questions([]) == []


class TestQuizEndpoints:
    def test_get_returns_public_questions_only(self, client, db_session):
        token = _signup(client)
        quiz_id = _quiz(db_session)

        r = client.get(f"/api/quizzes/{quiz_id}", headers=_auth(token))
        assert r.status_code == 200, r.text
        for q in r.json()["questions"]:
            assert set(q) == {"question", "options"}

    def test_attempt_returns_key_explanation_and_evidence_after_submit(self, client, db_session):
        token = _signup(client, "quiz-pub2", "quizpub2@test.com")
        quiz_id = _quiz(db_session)

        r = client.post(f"/api/quizzes/{quiz_id}/attempt", json={"answers": [1, 0]}, headers=_auth(token))
        assert r.status_code == 200, r.text
        first, second = r.json()["results"]
        assert first["correct"] is True
        assert first["correct_index"] == 1
        assert first["explanation"] == "5 has no divisors but 1 and itself."
        assert first["evidence"] == "five is prime because it has no other divisors"
        assert second["correct"] is False
        assert second["correct_index"] == 2

    def test_unknown_quiz_is_404(self, client):
        token = _signup(client, "quiz-pub3", "quizpub3@test.com")
        assert client.get("/api/quizzes/999999", headers=_auth(token)).status_code == 404
