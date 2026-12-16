"""GAP-05 — practice mistake queue, SM-2 review scheduling and safe question import.

Wrong graded answers enter a review queue (``practice_review_state``); reviews are
idempotent (``practice_review_events``); bulk imports are batch-idempotent
(``question_import_batches``). All three tables are new and additive.
"""
from __future__ import annotations

import pytest
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.pool import StaticPool

NEW_TABLES = {"practice_review_state", "practice_review_events", "question_import_batches"}


class TestSchema:
    def test_new_tables_exist_on_a_fresh_database(self, db_session):
        names = set(inspect(db_session.get_bind()).get_table_names())
        assert NEW_TABLES <= names

    def test_new_tables_are_added_to_an_old_schema_and_old_rows_survive(self):
        import app.models  # noqa: F401 - registers every model on Base
        from app.database import Base

        engine = create_engine("sqlite://", poolclass=StaticPool)
        old_tables = [t for t in Base.metadata.sorted_tables if t.name not in NEW_TABLES]
        Base.metadata.create_all(bind=engine, tables=old_tables)
        with engine.begin() as conn:
            conn.execute(text(
                "INSERT INTO practice_questions (id, user_id, topic_id, question, answer, status, question_hash) "
                "VALUES (1, 1, 1, 'kept', 'x', 'approved', 'h1')"
            ))
        assert not (NEW_TABLES & set(inspect(engine).get_table_names()))

        # Startup runs create_all: the three tables appear, existing data is untouched.
        Base.metadata.create_all(bind=engine)
        assert NEW_TABLES <= set(inspect(engine).get_table_names())
        with engine.connect() as conn:
            assert conn.execute(text("SELECT question FROM practice_questions WHERE id = 1")).scalar() == "kept"


class TestScheduleRating:
    """SM-2-style, deterministic. Rating order must be monotone: again < hard < good < easy."""

    def _interval(self, rating, ease=2.5, interval=10.0, reviews=2):
        from app.services.kb.practice_review import schedule_rating

        return schedule_rating(ease, interval, rating, reviews)

    def test_new_card_good_is_three_days_and_easy_is_longer(self):
        from app.services.kb.practice_review import schedule_rating

        assert schedule_rating(2.5, 0.0, "good", 0)[1] == pytest.approx(3.0)
        assert schedule_rating(2.5, 0.0, "easy", 0)[1] == pytest.approx(3.9)

    def test_intervals_are_monotone_in_rating(self):
        order = ["again", "hard", "good", "easy"]
        intervals = [self._interval(r)[1] for r in order]
        assert intervals == sorted(intervals) and len(set(intervals)) == 4

    def test_again_lowers_ease_and_comes_back_within_minutes(self):
        ease, interval = self._interval("again")
        assert ease == pytest.approx(2.3)
        assert interval == pytest.approx(10 / 1440)

    def test_hard_uses_one_point_two_and_good_uses_the_ease(self):
        assert self._interval("hard", interval=10.0)[1] == pytest.approx(12.0)
        assert self._interval("good", interval=10.0, ease=2.5)[1] == pytest.approx(25.0)

    def test_easy_adds_one_point_three_and_raises_ease(self):
        ease, interval = self._interval("easy", interval=10.0, ease=2.5)
        assert interval == pytest.approx(32.5)
        assert ease == pytest.approx(2.65)

    def test_ease_is_bounded_between_one_point_three_and_three(self):
        ease = 2.5
        for _ in range(20):
            ease = self._interval("again", ease=ease)[0]
        assert ease == pytest.approx(1.3)
        for _ in range(20):
            ease = self._interval("easy", ease=ease)[0]
        assert ease == pytest.approx(3.0)

    def test_interval_is_capped_at_365_days(self):
        from app.services.kb.practice_review import MAX_INTERVAL_DAYS

        assert MAX_INTERVAL_DAYS == 365
        assert self._interval("easy", interval=300.0)[1] == pytest.approx(365.0)

    def test_unknown_rating_is_rejected(self):
        with pytest.raises(ValueError):
            self._interval("meh")


# --------------------------------------------------------------------------- #
# Queue, review and session endpoints
# --------------------------------------------------------------------------- #
import hashlib  # noqa: E402
import json  # noqa: E402
from datetime import timedelta  # noqa: E402

SYLLABUS = """\
# Biology

Fall 2026

## Unit 1: Cells
- Organelles
"""
OPTIONS = ["Alpha", "Beta", "Gamma", "Delta"]


def _auth(token):
    return {"Authorization": f"Bearer {token}"}


def _setup(client, db_session, name):
    """Sign up, import one topic, and return (token, topic_id, user_id)."""
    from app.models import Topic

    r = client.post("/api/auth/signup", json={
        "name": name, "username": name, "email": f"{name}@test.com", "password": "pass123", "role": "student",
    })
    assert r.status_code == 201, r.text
    token = r.json()["token"]
    profile = client.post("/api/subjects/import", json={"text": SYLLABUS}, headers=_auth(token)).json()["profile"]
    client.post(f"/api/subjects/{profile['id']}/confirm", json={}, headers=_auth(token))
    client.post(f"/api/subjects/{profile['id']}/topics/generate", headers=_auth(token))
    topic = client.get(f"/api/subjects/{profile['id']}/topics", headers=_auth(token)).json()["items"][0]
    return token, topic["id"], db_session.get(Topic, topic["id"]).user_id


def _mcq(db_session, user_id, topic_id, text="Which is first?", answer="Alpha", status="approved"):
    from app.models import PracticeQuestion

    row = PracticeQuestion(
        user_id=user_id, topic_id=topic_id, question=text, question_type="choice",
        options=json.dumps(OPTIONS), answer=answer, explanation="Because.", bloom_level="Understand",
        difficulty="M", status=status, question_hash=hashlib.sha256(f"{text}|{answer}".encode()).hexdigest(),
    )
    db_session.add(row)
    db_session.commit()
    return row


def _serve(client, token, topic_id):
    r = client.post("/api/kb/practice/session", json={"topic_id": topic_id}, headers=_auth(token))
    assert r.status_code == 200, r.text
    return r.json()


def _answer(client, token, interaction_id, answer):
    r = client.post("/api/kb/practice/answer", json={"interaction_id": interaction_id, "answer": answer},
                    headers=_auth(token))
    assert r.status_code == 200, r.text
    return r.json()


def _queue(client, token):
    r = client.get("/api/kb/practice/review/queue", headers=_auth(token))
    assert r.status_code == 200, r.text
    return r.json()["items"]


class TestQueueAndReview:
    def test_wrong_graded_answer_enters_the_queue_due_now(self, client, db_session):
        token, topic_id, uid = _setup(client, db_session, "rq1")
        q = _mcq(db_session, uid, topic_id)
        iid = _serve(client, token, topic_id)["interaction_id"]
        assert _answer(client, token, iid, "Beta")["verdict"] == "incorrect"

        items = _queue(client, token)
        assert [i["question_id"] for i in items] == [q.id]
        assert "answer" not in items[0]["question"]  # no answer key on the queue

    def test_wrong_answers_keep_one_row_and_count_lapses(self, client, db_session):
        from app.models import PracticeReviewState

        token, topic_id, uid = _setup(client, db_session, "rq2")
        q = _mcq(db_session, uid, topic_id)
        for _ in range(2):  # the queued question is due again, so the session serves it again
            iid = _serve(client, token, topic_id)["interaction_id"]
            _answer(client, token, iid, "Gamma")
        rows = db_session.query(PracticeReviewState).filter_by(user_id=uid, question_id=q.id).all()
        assert len(rows) == 1 and rows[0].lapses == 2 and rows[0].status == "active"

    def test_correct_practice_answer_releases_the_queued_question(self, client, db_session):
        from app.models import PracticeReviewState

        token, topic_id, uid = _setup(client, db_session, "rq3")
        q = _mcq(db_session, uid, topic_id)
        _answer(client, token, _serve(client, token, topic_id)["interaction_id"], "Beta")
        served = _serve(client, token, topic_id)  # the due review is served first
        assert served["source"] == "review" and served["question"]["id"] == q.id
        assert _answer(client, token, served["interaction_id"], "Alpha")["verdict"] == "correct"

        assert _queue(client, token) == []
        row = db_session.query(PracticeReviewState).filter_by(user_id=uid, question_id=q.id).one()
        assert row.status == "released"

    def test_review_rating_schedules_next_due_and_replays_on_the_same_request_id(self, client, db_session):
        from app.models import PracticeReviewEvent

        token, topic_id, uid = _setup(client, db_session, "rq4")
        q = _mcq(db_session, uid, topic_id)
        _answer(client, token, _serve(client, token, topic_id)["interaction_id"], "Beta")

        body = {"rating": "good", "request_id": "rv-1"}
        first = client.post(f"/api/kb/practice/review/{q.id}", json=body, headers=_auth(token))
        assert first.status_code == 200, first.text
        assert first.json()["interval_days"] == pytest.approx(3.0)
        assert first.json()["review_count"] == 1
        assert _queue(client, token) == []  # no longer due

        again = client.post(f"/api/kb/practice/review/{q.id}", json=body, headers=_auth(token))
        assert again.status_code == 200 and again.json() == first.json()
        reviews = db_session.query(PracticeReviewEvent).filter_by(user_id=uid, event_type="review").all()
        assert len(reviews) == 1

    def test_objective_answer_grades_the_review_deterministically(self, client, db_session):
        token, topic_id, uid = _setup(client, db_session, "rq5")
        q = _mcq(db_session, uid, topic_id)
        _answer(client, token, _serve(client, token, topic_id)["interaction_id"], "Beta")

        r = client.post(f"/api/kb/practice/review/{q.id}", json={"answer": "Beta", "request_id": "rv-2"},
                        headers=_auth(token))
        assert r.status_code == 200, r.text
        assert r.json()["rating"] == "again"
        assert r.json()["interval_days"] == pytest.approx(10 / 1440)

    @pytest.mark.parametrize("body", [
        {"request_id": "x"},
        {"rating": "good", "answer": "Alpha", "request_id": "x"},
        {"rating": "meh", "request_id": "x"},
        {"rating": "good"},
    ])
    def test_review_body_must_give_exactly_one_valid_rating_or_answer(self, client, db_session, body):
        token, topic_id, uid = _setup(client, db_session, "rq6")
        q = _mcq(db_session, uid, topic_id)
        r = client.post(f"/api/kb/practice/review/{q.id}", json=body, headers=_auth(token))
        assert r.status_code == 422

    def test_open_answer_cannot_be_graded_by_the_review_endpoint(self, client, db_session):
        from app.models import PracticeQuestion
        from app.services.kb import practice_review as review_service

        token, topic_id, uid = _setup(client, db_session, "rq7")
        row = PracticeQuestion(user_id=uid, topic_id=topic_id, question="Name the optimiser.",
                               question_type="short_answer", answer="gradient descent", status="approved",
                               question_hash="open-q", options=None)
        db_session.add(row)
        db_session.flush()
        review_service.enqueue_wrong_answer(db_session, uid, row.id)
        db_session.commit()

        r = client.post(f"/api/kb/practice/review/{row.id}", json={"answer": "lattice", "request_id": "o-1"},
                        headers=_auth(token))
        assert r.status_code == 422
        rated = client.post(f"/api/kb/practice/review/{row.id}", json={"rating": "hard", "request_id": "o-2"},
                            headers=_auth(token))
        assert rated.status_code == 200

    def test_review_of_a_question_not_in_the_queue_is_404(self, client, db_session):
        token, topic_id, uid = _setup(client, db_session, "rq8")
        q = _mcq(db_session, uid, topic_id)
        r = client.post(f"/api/kb/practice/review/{q.id}", json={"rating": "good", "request_id": "n-1"},
                        headers=_auth(token))
        assert r.status_code == 404

    def test_another_users_queue_and_reviews_are_not_visible(self, client, db_session):
        token_a, topic_a, uid_a = _setup(client, db_session, "rq9a")
        token_b, _, _ = _setup(client, db_session, "rq9b")
        q = _mcq(db_session, uid_a, topic_a)
        _answer(client, token_a, _serve(client, token_a, topic_a)["interaction_id"], "Beta")

        assert _queue(client, token_b) == []
        r = client.post(f"/api/kb/practice/review/{q.id}", json={"rating": "good", "request_id": "p-1"},
                        headers=_auth(token_b))
        assert r.status_code == 404

    def test_queue_is_ordered_by_due_time(self, client, db_session):
        from app.models import PracticeReviewState
        from app.services.kb import practice_review as review_service

        token, topic_id, uid = _setup(client, db_session, "rq10")
        first = _mcq(db_session, uid, topic_id, text="One?", answer="Alpha")
        second = _mcq(db_session, uid, topic_id, text="Two?", answer="Beta")
        review_service.enqueue_wrong_answer(db_session, uid, first.id)
        review_service.enqueue_wrong_answer(db_session, uid, second.id)
        db_session.commit()
        for qid, minutes_ago in ((first.id, 5), (second.id, 50)):
            row = db_session.query(PracticeReviewState).filter_by(user_id=uid, question_id=qid).one()
            row.due_at = row.due_at - timedelta(minutes=minutes_ago)
        db_session.commit()
        assert [i["question_id"] for i in _queue(client, token)] == [second.id, first.id]

    def test_session_serves_a_due_review_before_the_adaptive_pick(self, client, db_session):
        token, topic_id, uid = _setup(client, db_session, "rq11")
        _mcq(db_session, uid, topic_id, text="One?", answer="Alpha")
        queued = _mcq(db_session, uid, topic_id, text="Two?", answer="Beta")
        from app.services.kb import practice_review as review_service

        review_service.enqueue_wrong_answer(db_session, uid, queued.id)
        db_session.commit()
        served = _serve(client, token, topic_id)
        assert served["source"] == "review" and served["question"]["id"] == queued.id

    def test_analytics_counts_the_queue_and_reviews(self, client, db_session):
        token, topic_id, uid = _setup(client, db_session, "rq12")
        q = _mcq(db_session, uid, topic_id)
        _answer(client, token, _serve(client, token, topic_id)["interaction_id"], "Beta")
        client.post(f"/api/kb/practice/review/{q.id}", json={"rating": "good", "request_id": "a-1"},
                    headers=_auth(token))
        r = client.get("/api/kb/practice/review/analytics", headers=_auth(token))
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["active"] == 1 and body["due"] == 0 and body["released"] == 0
        assert body["reviews"] == 1 and body["by_rating"]["good"] == 1
