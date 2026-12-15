"""H5 — quiz history scores are bounded and unknown quizzes are a 404.

Malformed payloads (missing field, quiz_id <= 0, score above total) are 422.
A well-formed quiz_id that names no quiz is 404, as on the attempt and get
endpoints. Nothing is written in any rejected case.
"""
from __future__ import annotations

NONEXISTENT_QUIZ = 999999


def _token(client):
    return client.post("/api/auth/login", json={}).json()["token"]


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


def test_score_above_total_is_422_and_inserts_nothing(client, db_session):
    from app.models import QuizAttempt

    quiz = _stored_quiz(db_session)
    r = client.post(
        "/api/quizzes/history",
        json={"quiz_id": quiz.id, "score": 5, "total_questions": 1},
        headers={"Authorization": f"Bearer {_token(client)}"},
    )

    assert r.status_code == 422, r.text
    assert db_session.query(QuizAttempt).count() == 0


def test_score_equal_to_total_is_accepted(client, db_session):
    quiz = _stored_quiz(db_session)
    r = client.post(
        "/api/quizzes/history",
        json={"quiz_id": quiz.id, "score": 3, "total_questions": 3},
        headers={"Authorization": f"Bearer {_token(client)}"},
    )

    assert r.status_code == 200, r.text
    assert r.json()["score"] == 3


def test_unknown_quiz_id_is_404_and_inserts_nothing(client, db_session):
    from app.models import QuizAttempt

    r = client.post(
        "/api/quizzes/history",
        json={"quiz_id": NONEXISTENT_QUIZ, "score": 1, "total_questions": 2},
        headers={"Authorization": f"Bearer {_token(client)}"},
    )

    assert r.status_code == 404, r.text
    assert db_session.query(QuizAttempt).count() == 0


def test_unknown_quiz_id_matches_attempt_endpoint_status(client, db_session):
    """Consistency: history and attempt agree on how an unknown quiz is reported."""
    token = _token(client)
    history = client.post(
        "/api/quizzes/history",
        json={"quiz_id": NONEXISTENT_QUIZ, "score": 1, "total_questions": 2},
        headers={"Authorization": f"Bearer {token}"},
    )
    attempt = client.post(
        f"/api/quizzes/{NONEXISTENT_QUIZ}/attempt",
        json={"answers": [0]},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert history.status_code == attempt.status_code == 404
