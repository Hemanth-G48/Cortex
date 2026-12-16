"""Reading-quiz source check tests.

An AI note-quiz question is kept only when its ``evidence`` quote is really
in the note (``evidence_key`` containment over ``content[:15000]``). Invented
quotes never reach a saved quiz; a response with nothing grounded is retried
once and then 422s without saving. Also covers ``GET /api/quizzes/{id}``.
"""
from __future__ import annotations

import json
from unittest.mock import patch

from app.models import KbQuizLink, Quiz, QuizAttempt


def _model_reply(value):
    """generate_checked's (text, error_kind, error_detail) for a model answer."""
    return (json.dumps(value), None, None)

NOTE_TEXT = (
    "# Photosynthesis\n\n"
    "Plants convert sunlight into chemical energy through photosynthesis. "
    "Chlorophyll in the leaves absorbs light mainly in the blue and red "
    "spectral bands.\n\n"
    "Oxygen is released as a by-product when water molecules are split "
    "inside the chloroplast.\n"
)

REAL_EVIDENCE = "Plants convert sunlight into chemical energy through photosynthesis"
INVENTED_EVIDENCE = "Photosynthesis occurs exclusively inside animal mitochondria at night"


def _signup(client, uname="rq-user", email="rq@test.com"):
    resp = client.post(
        "/api/auth/signup",
        json={"name": "Rq", "username": uname, "email": email,
              "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["token"]


def _upload(client, token, content: bytes):
    resp = client.post(
        "/api/kb/documents/upload",
        headers={"Authorization": f"Bearer {token}"},
        files={"file": ("note.md", content, "text/markdown")},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["document"]["id"]


def _question(evidence, **overrides):
    q = {
        "question": "What do plants do with sunlight?",
        "options": ["Convert it to chemical energy", "Store it as heat",
                    "Reflect it to the sky", "Emit it as oxygen"],
        "correct_index": 0,
        "explanation": "Photosynthesis stores light energy.",
        "evidence": evidence,
    }
    q.update(overrides)
    return q


def _generate(client, token, doc_id):
    return client.post(
        "/api/kb/quizzes",
        json={"document_id": doc_id, "num_questions": 2, "difficulty": "easy"},
        headers={"Authorization": f"Bearer {token}"},
    )


class TestSourceCheck:
    def test_real_quote_kept_and_shown_in_explanation(self, client, db_session):
        token = _signup(client)
        doc_id = _upload(client, token, NOTE_TEXT.encode())
        mock = {"questions": [_question(REAL_EVIDENCE)]}
        with patch("app.services.ai_client.generate_checked", return_value=_model_reply(mock)):
            r = _generate(client, token, doc_id)
        assert r.status_code == 200, r.text
        questions = r.json()["questions"]
        assert len(questions) == 1
        # GAP-04: the served question has no evidence or explanation; the stored quiz keeps both.
        assert set(questions[0]) == {"question", "options"}
        quiz = db_session.query(Quiz).get(r.json()["id"])
        assert quiz.questions[0]["evidence"] == REAL_EVIDENCE
        assert f'Source: "{REAL_EVIDENCE}"' in quiz.questions[0]["explanation"]

    def test_invented_quote_dropped(self, client, db_session):
        token = _signup(client)
        doc_id = _upload(client, token, NOTE_TEXT.encode())
        mock = {
            "questions": [
                _question(INVENTED_EVIDENCE),
                _question(
                    REAL_EVIDENCE,
                    question="Which pigment absorbs light?",
                    options=["Chlorophyll", "Melanin", "Haemoglobin", "Keratin"],
                ),
            ]
        }
        with patch("app.services.ai_client.generate_checked", return_value=_model_reply(mock)):
            r = _generate(client, token, doc_id)
        assert r.status_code == 200, r.text
        questions = r.json()["questions"]
        assert len(questions) == 1
        assert questions[0]["question"] == "Which pigment absorbs light?"
        assert set(questions[0]) == {"question", "options"}

    def test_bad_correct_index_dropped(self, client, db_session):
        token = _signup(client)
        doc_id = _upload(client, token, NOTE_TEXT.encode())
        mock = {
            "questions": [
                _question(REAL_EVIDENCE, correct_index=9),
                _question(
                    REAL_EVIDENCE,
                    question="Which pigment absorbs light?",
                    options=["Chlorophyll", "Melanin", "Haemoglobin", "Keratin"],
                    correct_index=0,
                ),
            ]
        }
        with patch("app.services.ai_client.generate_checked", return_value=_model_reply(mock)):
            r = _generate(client, token, doc_id)
        assert r.status_code == 200, r.text
        questions = r.json()["questions"]
        assert len(questions) == 1
        assert questions[0]["question"] == "Which pigment absorbs light?"

    def test_all_invented_gives_422_and_saves_no_quiz(self, client, db_session):
        token = _signup(client)
        doc_id = _upload(client, token, NOTE_TEXT.encode())
        mock = {"questions": [_question(INVENTED_EVIDENCE)]}
        with patch(
            "app.services.ai_client.generate_checked", return_value=_model_reply(mock)
        ) as generate_mock:
            r = _generate(client, token, doc_id)
        assert r.status_code == 422, r.text
        assert "No question could be checked against the note" in r.text
        # One retry is allowed, then it gives up.
        assert generate_mock.call_count == 2
        assert db_session.query(Quiz).count() == 0
        assert db_session.query(KbQuizLink).count() == 0

    def test_line_broken_quote_still_matches(self, client, db_session):
        token = _signup(client)
        line_broken = (
            "# Reading\n\n"
            "The committee decided to fall short in\n3\n"
            "delivering the final report on time.\n"
        )
        doc_id = _upload(client, token, line_broken.encode())
        mock = {
            "questions": [
                _question(
                    "fall short in delivering the final report",
                    question="What did the committee do?",
                    options=["Fell short in delivering it", "Delivered early",
                             "Postponed the meeting", "Published a summary"],
                )
            ]
        }
        with patch("app.services.ai_client.generate_checked", return_value=_model_reply(mock)):
            r = _generate(client, token, doc_id)
        assert r.status_code == 200, r.text
        assert len(r.json()["questions"]) == 1

    def test_hyphenated_quote_still_matches(self, client, db_session):
        token = _signup(client)
        hyphenated = (
            "# Tutoring\n\n"
            "The DeepTu-\n4\ntor system adapts quizzes to the reading.\n"
        )
        doc_id = _upload(client, token, hyphenated.encode())
        mock = {
            "questions": [
                _question(
                    "The DeepTutor system adapts quizzes to the reading",
                    question="What does the tutor system adapt?",
                    options=["Quizzes to the reading", "Grades to curves",
                             "Notes to outlines", "Deadlines to exams"],
                )
            ]
        }
        with patch("app.services.ai_client.generate_checked", return_value=_model_reply(mock)):
            r = _generate(client, token, doc_id)
        assert r.status_code == 200, r.text
        assert len(r.json()["questions"]) == 1


class TestGetQuizById:
    def test_get_by_id(self, client, db_session):
        token = _signup(client)
        doc_id = _upload(client, token, NOTE_TEXT.encode())
        mock = {"questions": [_question(REAL_EVIDENCE)]}
        with patch("app.services.ai_client.generate_checked", return_value=_model_reply(mock)):
            created = _generate(client, token, doc_id)
        assert created.status_code == 200, created.text
        quiz_id = created.json()["id"]

        r = client.get(
            f"/api/quizzes/{quiz_id}",
            headers={"Authorization": f"Bearer {token}"},
        )
        assert r.status_code == 200, r.text
        data = r.json()
        assert data["id"] == quiz_id
        assert data["unit_id"] is None
        assert data["generation_source"] == "ai"
        assert len(data["questions"]) == 1
        assert set(data["questions"][0]) == {"question", "options"}

    def test_get_missing_quiz_404(self, client):
        token = _signup(client)
        r = client.get(
            "/api/quizzes/999999",
            headers={"Authorization": f"Bearer {token}"},
        )
        assert r.status_code == 404

    def test_history_still_works(self, client, db_session):
        token = _signup(client)
        r = client.get(
            "/api/quizzes/history",
            headers={"Authorization": f"Bearer {token}"},
        )
        assert r.status_code == 200, r.text
        assert isinstance(r.json(), list)

    def test_history_create_requires_existing_quiz_id(self, client, db_session):
        token = _signup(client)
        for payload in (
            {"score": 1, "total_questions": 2},
            {"quiz_id": 0, "score": 1, "total_questions": 2},
        ):
            r = client.post(
                "/api/quizzes/history",
                json=payload,
                headers={"Authorization": f"Bearer {token}"},
            )
            assert r.status_code == 422, payload
        # A well-formed id that names no quiz is 404 (H5: matches the attempt endpoint).
        r = client.post(
            "/api/quizzes/history",
            json={"quiz_id": 999999, "score": 1, "total_questions": 2},
            headers={"Authorization": f"Bearer {token}"},
        )
        assert r.status_code == 404, r.text
        assert db_session.query(QuizAttempt).count() == 0

        doc_id = _upload(client, token, NOTE_TEXT.encode())
        mock = {"questions": [_question(REAL_EVIDENCE)]}
        with patch("app.services.ai_client.generate_checked", return_value=_model_reply(mock)):
            created = _generate(client, token, doc_id)
        assert created.status_code == 200, created.text
        quiz_id = created.json()["id"]
        ok = client.post(
            "/api/quizzes/history",
            json={"quiz_id": quiz_id, "score": 1, "total_questions": 1},
            headers={"Authorization": f"Bearer {token}"},
        )
        assert ok.status_code == 200, ok.text
        assert ok.json()["quiz_id"] == quiz_id
        assert db_session.query(QuizAttempt).filter_by(quiz_id=quiz_id).count() == 1
