"""Idea 64 — mock tests & exam simulations tests.

Covers paper assembly from the subject's grading scheme/topic weights,
reuse of the approved question bank + on-demand generation, the timed runner
with a server-side duration check, per-topic accuracy analytics, history
views, and per-user isolation.
"""
from __future__ import annotations

from datetime import timedelta

import pytest

from app.services.kb import utcnow

SYLLABUS = """\
# Machine Learning

Fall 2026

## Unit 1: Foundations
- Linear algebra review
- Probability review

## Unit 2: Regression
- Linear regression
- Gradient descent

## Unit 3: Classification
- Logistic regression
- Decision trees
"""


@pytest.fixture(autouse=True)
def _disable_ai(monkeypatch):
    monkeypatch.setattr("app.config.settings.AI_ENABLED", False)


def _signup(client, uname="mck-user", email="mck@test.com"):
    resp = client.post(
        "/api/auth/signup",
        json={"name": "Mck", "username": uname, "email": email,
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


def _build(client, token, subject_id, **kw):
    r = client.post(
        "/api/kb/mocks/build",
        json={"subject_id": subject_id, **kw},
        headers=_auth(token),
    )
    assert r.status_code == 200, r.text
    return r.json()["mock"]


class TestBuild:
    def test_build_creates_paper_from_topics(self, client):
        token = _signup(client)
        profile = _confirmed(client, token)
        mock = _build(client, token, profile["curriculum_subject_id"],
                      question_count=10, duration_mins=45)
        assert mock["id"] > 0
        assert mock["duration_mins"] == 45
        assert mock["question_count"] >= 3
        assert mock["sections"], "expected section structure"
        # Paper starts as a draft until an attempt begins (W1-1 lifecycle).
        assert mock["status"] == "draft"
        # Exam-run surface must never leak answers/explanations.
        assert all("answer" not in q and "explanation" not in q for q in mock["questions"])

    def test_build_reuses_approved_bank(self, client, db_session):
        from app.models import MockTest
        import json as _json

        token = _signup(client)
        profile = _confirmed(client, token)
        # Approve a question for every topic → they must be reused by the paper.
        topics = client.get(
            f"/api/subjects/{profile['id']}/topics", headers=_auth(token)
        ).json()["items"]
        approved_ids: set[int] = set()
        for t in topics:
            items = client.post(
                "/api/kb/practice/generate",
                json={"topic_id": t["id"], "count": 3, "difficulty": "M"},
                headers=_auth(token),
            ).json()["items"]
            for q in items:
                client.post(f"/api/kb/practice/{q['id']}/approve", headers=_auth(token))
                approved_ids.add(q["id"])

        mock = _build(client, token, profile["curriculum_subject_id"], question_count=10)
        row = db_session.query(MockTest).get(mock["id"])
        structure = _json.loads(row.structure_json)
        paper_ids = {q["id"] for q in structure["questions"]}
        # The paper must reuse approved bank questions (not only generate fresh).
        assert paper_ids & approved_ids, "expected the approved bank to be reused"
        assert mock["question_count"] == len(paper_ids)

    def test_build_no_topics_400(self, client):
        token = _signup(client)
        r = client.post(
            "/api/kb/mocks/build",
            json={"subject_id": 9999},
            headers=_auth(token),
        )
        assert r.status_code == 400

    def test_build_other_users_subject_400(self, client):
        t_a = _signup(client, "mck-a", "mcka@test.com")
        t_b = _signup(client, "mck-b", "mckb@test.com")
        profile_a = _confirmed(client, t_a)
        # B has no topics → cannot build against A's subject id.
        r = client.post(
            "/api/kb/mocks/build",
            json={"subject_id": profile_a["curriculum_subject_id"]},
            headers=_auth(t_b),
        )
        assert r.status_code == 400


class TestRunner:
    def _start(self, client, token, mock_id):
        r = client.post(f"/api/kb/mocks/{mock_id}/start", headers=_auth(token))
        assert r.status_code == 200, r.text
        return r.json()["attempt"]

    def test_submit_scores_and_breaks_down(self, client, db_session):
        token = _signup(client)
        profile = _confirmed(client, token)
        mock = _build(client, token, profile["curriculum_subject_id"], question_count=6)
        attempt = self._start(client, token, mock["id"])

        # Read the paper structure to answer correctly.
        from app.models import MockTest

        row = db_session.query(MockTest).get(mock["id"])
        structure = __import__("json").loads(row.structure_json)
        answers = {
            q["id"]: q["answer"]
            for q in structure["questions"]
        }
        r = client.post(
            f"/api/kb/mocks/attempts/{attempt['id']}/submit",
            json={"answers": answers},
            headers=_auth(token),
        )
        assert r.status_code == 200, r.text
        data = r.json()
        assert data["score"] == data["total"]
        assert data["percentage"] == 100.0
        assert data["per_topic"], "expected per-topic analytics"
        assert data["late_submission"] is False

    def test_wrong_answers_score_zero(self, client, db_session):
        token = _signup(client)
        profile = _confirmed(client, token)
        mock = _build(client, token, profile["curriculum_subject_id"], question_count=6)
        attempt = self._start(client, token, mock["id"])

        from app.models import MockTest

        row = db_session.query(MockTest).get(mock["id"])
        structure = __import__("json").loads(row.structure_json)
        wrong = {q["id"]: "definitely not the right answer" for q in structure["questions"]}
        data = client.post(
            f"/api/kb/mocks/attempts/{attempt['id']}/submit",
            json={"answers": wrong},
            headers=_auth(token),
        ).json()
        assert data["score"] == 0
        assert data["total"] == len(structure["questions"])
        assert sum(b["total"] for b in data["per_topic"].values()) == data["total"]
        assert all(b["correct"] == 0 for b in data["per_topic"].values())

    def test_partial_submission_counts_unanswered_as_wrong(self, client, db_session):
        token = _signup(client)
        profile = _confirmed(client, token)
        mock = _build(client, token, profile["curriculum_subject_id"], question_count=6)
        attempt = self._start(client, token, mock["id"])

        from app.models import MockTest

        row = db_session.query(MockTest).get(mock["id"])
        structure = __import__("json").loads(row.structure_json)
        questions = structure["questions"]
        assert len(questions) >= 2
        # Answer exactly one question correctly, leaving the rest unanswered.
        first = questions[0]
        data = client.post(
            f"/api/kb/mocks/attempts/{attempt['id']}/submit",
            json={"answers": {first["id"]: first["answer"]}},
            headers=_auth(token),
        ).json()
        n = len(questions)
        assert data["total"] == n
        assert data["score"] == 1
        assert data["percentage"] == round(1 / n * 100, 1)
        # Every topic in the paper is represented in per_topic, with totals
        # summing to the full paper count.
        topic_ids = {str(q["topic_id"]) for q in questions}
        assert set(data["per_topic"].keys()) == topic_ids
        assert sum(b["total"] for b in data["per_topic"].values()) == n
        topic_totals: dict[str, int] = {}
        for q in questions:
            key = str(q["topic_id"])
            topic_totals[key] = topic_totals.get(key, 0) + 1
        for key, expected_total in topic_totals.items():
            assert data["per_topic"][key]["total"] == expected_total
        answered_key = str(first["topic_id"])
        assert data["per_topic"][answered_key]["correct"] >= 1

    def test_empty_submission_scores_zero(self, client, db_session):
        token = _signup(client)
        profile = _confirmed(client, token)
        mock = _build(client, token, profile["curriculum_subject_id"], question_count=6)
        attempt = self._start(client, token, mock["id"])

        from app.models import MockTest

        row = db_session.query(MockTest).get(mock["id"])
        structure = __import__("json").loads(row.structure_json)
        n = len(structure["questions"])
        data = client.post(
            f"/api/kb/mocks/attempts/{attempt['id']}/submit",
            json={"answers": {}},
            headers=_auth(token),
        ).json()
        assert data["score"] == 0
        assert data["total"] == n
        assert data["percentage"] == 0.0
        assert sum(b["total"] for b in data["per_topic"].values()) == n
        assert all(b["correct"] == 0 for b in data["per_topic"].values())

    def test_status_lifecycle_and_resume_active_attempt(self, client):
        token = _signup(client)
        profile = _confirmed(client, token)
        mock = _build(client, token, profile["curriculum_subject_id"], question_count=6)
        assert mock["status"] == "draft"
        draft = client.get("/api/kb/mocks?status=draft", headers=_auth(token)).json()["items"]
        assert [m["id"] for m in draft] == [mock["id"]]

        first = client.post(f"/api/kb/mocks/{mock['id']}/start", headers=_auth(token)).json()["attempt"]
        active = client.get("/api/kb/mocks?status=active", headers=_auth(token)).json()["items"]
        assert [m["id"] for m in active] == [mock["id"]]
        assert active[0]["status"] == "active"
        # Starting again resumes the same active attempt rather than opening a new one.
        resumed = client.post(f"/api/kb/mocks/{mock['id']}/start", headers=_auth(token)).json()["attempt"]
        assert resumed["id"] == first["id"]

        # Submit via the API; the paper transitions to completed.
        db_session_row = client.get(f"/api/kb/mocks/{mock['id']}/attempts", headers=_auth(token)).json()["items"]
        assert len(db_session_row) == 1
        client.post(
            f"/api/kb/mocks/attempts/{first['id']}/submit",
            json={"answers": {}},
            headers=_auth(token),
        )
        completed = client.get("/api/kb/mocks?status=completed", headers=_auth(token)).json()["items"]
        assert [m["id"] for m in completed] == [mock["id"]]
        assert completed[0]["status"] == "completed"
        assert client.get("/api/kb/mocks?status=active", headers=_auth(token)).json()["items"] == []

    def test_progress_resume_returns_saved_answers_and_remaining_secs(self, client, db_session):
        token = _signup(client)
        profile = _confirmed(client, token)
        mock = _build(client, token, profile["curriculum_subject_id"],
                      question_count=6, duration_mins=30)
        attempt = self._start(client, token, mock["id"])

        from app.models import MockTest

        row = db_session.query(MockTest).get(mock["id"])
        structure = __import__("json").loads(row.structure_json)
        q = structure["questions"][0]
        saved = {str(q["id"]): q["answer"]}
        r = client.post(
            f"/api/kb/mocks/attempts/{attempt['id']}/progress",
            json={"answers": {q["id"]: q["answer"]}},
            headers=_auth(token),
        )
        assert r.status_code == 200, r.text
        assert r.json()["attempt"]["answers"] == saved

        resumed = client.post(f"/api/kb/mocks/{mock['id']}/start", headers=_auth(token)).json()["attempt"]
        assert resumed["id"] == attempt["id"]
        assert resumed["answers"] == saved
        assert 0 < resumed["remaining_secs"] <= 30 * 60
        # The saved progress carries into submission and is scored correctly.
        submitted = client.post(
            f"/api/kb/mocks/attempts/{attempt['id']}/submit",
            json={"answers": {q["id"]: q["answer"]}},
            headers=_auth(token),
        ).json()
        assert submitted["score"] == 1
        assert submitted["total"] == len(structure["questions"])

    def test_progress_after_submit_400(self, client):
        token = _signup(client)
        profile = _confirmed(client, token)
        mock = _build(client, token, profile["curriculum_subject_id"], question_count=6)
        attempt = self._start(client, token, mock["id"])
        ok = client.post(
            f"/api/kb/mocks/attempts/{attempt['id']}/submit",
            json={"answers": {}},
            headers=_auth(token),
        )
        assert ok.status_code == 200
        late_progress = client.post(
            f"/api/kb/mocks/attempts/{attempt['id']}/progress",
            json={"answers": {}},
            headers=_auth(token),
        )
        assert late_progress.status_code == 400

    def test_timer_enforced_late_flag(self, client, db_session):
        token = _signup(client)
        profile = _confirmed(client, token)
        mock = _build(client, token, profile["curriculum_subject_id"],
                      question_count=6, duration_mins=30)
        attempt = self._start(client, token, mock["id"])

        from app.models import MockTestAttempt

        row = db_session.query(MockTestAttempt).get(attempt["id"])
        row.started_at = utcnow() - timedelta(minutes=90)  # way over 30m
        db_session.commit()

        from app.models import MockTest

        mrow = db_session.query(MockTest).get(mock["id"])
        structure = __import__("json").loads(mrow.structure_json)
        answers = {q["id"]: q["answer"] for q in structure["questions"]}
        data = client.post(
            f"/api/kb/mocks/attempts/{attempt['id']}/submit",
            json={"answers": answers},
            headers=_auth(token),
        ).json()
        assert data["late_submission"] is True

    def test_double_submit_400(self, client, db_session):
        token = _signup(client)
        profile = _confirmed(client, token)
        mock = _build(client, token, profile["curriculum_subject_id"], question_count=6)
        attempt = self._start(client, token, mock["id"])

        from app.models import MockTest

        row = db_session.query(MockTest).get(mock["id"])
        structure = __import__("json").loads(row.structure_json)
        answers = {q["id"]: q["answer"] for q in structure["questions"]}
        ok = client.post(
            f"/api/kb/mocks/attempts/{attempt['id']}/submit",
            json={"answers": answers},
            headers=_auth(token),
        )
        assert ok.status_code == 200
        again = client.post(
            f"/api/kb/mocks/attempts/{attempt['id']}/submit",
            json={"answers": answers},
            headers=_auth(token),
        )
        assert again.status_code == 400

    def test_start_other_users_mock_404(self, client):
        t_a = _signup(client, "mck-c", "mckc@test.com")
        t_b = _signup(client, "mck-d", "mckd@test.com")
        profile_a = _confirmed(client, t_a)
        mock = _build(client, t_a, profile_a["curriculum_subject_id"])
        r = client.post(f"/api/kb/mocks/{mock['id']}/start", headers=_auth(t_b))
        assert r.status_code == 404


class TestHistory:
    def test_history_and_attempts(self, client, db_session):
        token = _signup(client)
        profile = _confirmed(client, token)
        mock = _build(client, token, profile["curriculum_subject_id"], question_count=6)
        attempt = client.post(f"/api/kb/mocks/{mock['id']}/start", headers=_auth(token)).json()["attempt"]
        from app.models import MockTest

        row = db_session.query(MockTest).get(mock["id"])
        structure = __import__("json").loads(row.structure_json)
        answers = {q["id"]: q["answer"] for q in structure["questions"]}
        client.post(
            f"/api/kb/mocks/attempts/{attempt['id']}/submit",
            json={"answers": answers},
            headers=_auth(token),
        )

        mocks = client.get("/api/kb/mocks", headers=_auth(token)).json()["items"]
        assert len(mocks) == 1
        atts = client.get(f"/api/kb/mocks/{mock['id']}/attempts", headers=_auth(token)).json()["items"]
        assert len(atts) == 1
        assert atts[0]["score"] == atts[0]["total"]

    def test_history_is_per_user(self, client):
        t_a = _signup(client, "mck-e", "mcke@test.com")
        t_b = _signup(client, "mck-f", "mckf@test.com")
        profile_a = _confirmed(client, t_a)
        _build(client, t_a, profile_a["curriculum_subject_id"])
        assert client.get("/api/kb/mocks", headers=_auth(t_b)).json()["items"] == []
        assert len(client.get("/api/kb/mocks", headers=_auth(t_a)).json()["items"]) == 1
