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


# --------------------------------------------------------------------------- #
# Safe question import (preview writes nothing; commit is idempotent)
# --------------------------------------------------------------------------- #
import io  # noqa: E402

HEADER = "question,question_type,options,answer,accepted_answers,explanation,difficulty"
GOOD_CSV_ROWS = [
    '"Which organelle makes ATP?",choice,"Nucleus|Mitochondria|Ribosome|Golgi",Mitochondria,,"It makes ATP.",E',
    '"Name the optimiser used in deep learning.",short_answer,,gradient descent,"SGD|gradient descent method",,M',
    '"What is 6 x 7?",numeric,,42,,,H',
]


def _csv(*rows):
    return ("\n".join((HEADER, *rows)) + "\n").encode("utf-8")


def _upload(client, token, topic_id, data, name="bank.csv", request_id=None, path="preview"):
    form = {"topic_id": str(topic_id)}
    if request_id is not None:
        form["request_id"] = request_id
    return client.post(f"/api/kb/practice/import/{path}", data=form,
                       files={"file": (name, data, "application/octet-stream")}, headers=_auth(token))


class TestImport:
    def test_csv_json_and_xlsx_parse_to_the_same_rows(self):
        from openpyxl import Workbook

        from app.services.kb import question_import as I

        csv_rows = I.parse_import_file("bank.csv", _csv(GOOD_CSV_ROWS[0]))
        json_bytes = json.dumps([{
            "question": "Which organelle makes ATP?", "question_type": "choice",
            "options": ["Nucleus", "Mitochondria", "Ribosome", "Golgi"], "answer": "Mitochondria",
            "explanation": "It makes ATP.", "difficulty": "E",
        }]).encode()
        json_rows = I.parse_import_file("bank.json", json_bytes)
        wb = Workbook()
        ws = wb.active
        ws.append(HEADER.split(","))
        ws.append(["Which organelle makes ATP?", "choice", "Nucleus|Mitochondria|Ribosome|Golgi",
                   "Mitochondria", None, "It makes ATP.", "E"])
        buf = io.BytesIO()
        wb.save(buf)
        xlsx_rows = I.parse_import_file("bank.xlsx", buf.getvalue())

        assert csv_rows[0]["question"] == json_rows[0]["question"] == xlsx_rows[0]["question"]
        assert csv_rows[0]["options"] == "Nucleus|Mitochondria|Ribosome|Golgi"

    def test_unsupported_extension_is_rejected(self, client, db_session):
        from app.services.kb import question_import as I

        with pytest.raises(I.ImportFileError):
            I.parse_import_file("bank.exe", b"MZ")

    def test_oversized_file_is_rejected_before_parsing(self, client, db_session):
        token, topic_id, _ = _setup(client, db_session, "im1")
        big = _csv(*(['"Q?",choice,"a|b|c|d",a,,,M'] * 1) ) + b"#" * (2 * 1024 * 1024)
        r = _upload(client, token, topic_id, big)
        assert r.status_code == 413, r.text

    def test_row_cap_is_enforced(self, client, db_session):
        token, topic_id, _ = _setup(client, db_session, "im2")
        rows = [f'"Q{i}?",short_answer,,ans{i},,,M' for i in range(5001)]
        r = _upload(client, token, topic_id, _csv(*rows))
        assert r.status_code == 422 and "5000" in r.text

    def test_preview_reports_valid_and_malformed_rows_and_writes_nothing(self, client, db_session):
        from app.models import PracticeQuestion

        token, topic_id, uid = _setup(client, db_session, "im3")
        bad = [
            '"",choice,"a|b|c|d",a,,,M',                 # empty question
            '"Pick one?",choice,"a|b|c|d",zebra,,,M',    # answer not among options
            '"Pick two?",choice,"a|a",a,,,M',            # duplicate options
            '"Pick three?",choice,"a|b|c|d|e|f|g",a,,,M',  # too many options
            '"Count?",numeric,,many,,,M',                # numeric answer is not a number
            '"Type?",essay,,x,,,M',                      # unknown question type
            '"Hard?",short_answer,,x,,,Z',               # bad difficulty
        ]
        before = db_session.query(PracticeQuestion).filter_by(user_id=uid).count()
        r = _upload(client, token, topic_id, _csv(GOOD_CSV_ROWS[0], *bad))
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["valid"] == 1 and body["invalid"] == 7
        assert all(e["row"] >= 2 and e["message"] for e in body["errors"])
        assert db_session.query(PracticeQuestion).filter_by(user_id=uid).count() == before

    def test_preview_flags_questions_already_in_the_bank(self, client, db_session):
        from app.services.kb.questions import question_hash

        token, topic_id, uid = _setup(client, db_session, "im4")
        existing = _mcq(db_session, uid, topic_id, text="Which organelle makes ATP?", answer="Mitochondria")
        existing.question_hash = question_hash(existing.question)  # the bank's real dedupe key
        db_session.commit()
        body = _upload(client, token, topic_id, _csv(GOOD_CSV_ROWS[0])).json()
        assert body["duplicates"] == 1 and body["valid"] == 0

    def test_commit_inserts_only_new_valid_questions_as_approved_imports(self, client, db_session):
        from app.models import PracticeQuestion

        token, topic_id, uid = _setup(client, db_session, "im5")
        data = _csv(GOOD_CSV_ROWS[0], GOOD_CSV_ROWS[0], GOOD_CSV_ROWS[1], '"",choice,"a|b",a,,,M')
        r = _upload(client, token, topic_id, data, request_id="batch-1", path="commit")
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["created"] == 2 and body["skipped"] == 1 and len(body["errors"]) == 1
        rows = db_session.query(PracticeQuestion).filter_by(user_id=uid).order_by(PracticeQuestion.id).all()
        assert [q.status for q in rows] == ["approved", "approved"]
        assert {q.generation_source for q in rows} == {"import"}
        typed = next(q for q in rows if q.question_type == "short_answer")
        assert json.loads(typed.accepted_answers_json) == ["SGD", "gradient descent method"]

    def test_commit_is_idempotent_on_client_request_id(self, client, db_session):
        from app.models import PracticeQuestion

        token, topic_id, uid = _setup(client, db_session, "im6")
        first = _upload(client, token, topic_id, _csv(GOOD_CSV_ROWS[2]), request_id="batch-2", path="commit").json()
        second = _upload(client, token, topic_id, _csv(GOOD_CSV_ROWS[2]), request_id="batch-2", path="commit").json()
        assert first["created"] == 1 and second["created"] == 1 and second["replayed"] is True
        assert db_session.query(PracticeQuestion).filter_by(user_id=uid).count() == 1

    def test_import_into_another_users_topic_is_404(self, client, db_session):
        token_a, topic_a, _ = _setup(client, db_session, "im7a")
        token_b, _, _ = _setup(client, db_session, "im7b")
        r = _upload(client, token_b, topic_a, _csv(GOOD_CSV_ROWS[2]), request_id="x-1", path="commit")
        assert r.status_code == 404

    def test_template_is_csv_with_the_expected_header(self, client, db_session):
        token, _, _ = _setup(client, db_session, "im8")
        r = client.get("/api/kb/practice/import/template", headers=_auth(token))
        assert r.status_code == 200 and r.headers["content-type"].startswith("text/csv")
        assert r.text.splitlines()[0] == HEADER

    @pytest.mark.parametrize("name,data", [
        ("bad.csv", b"\xff\xfe\x00bad"),
        ("bad.json", b"not json at all"),
        ("bad.json", b'{"questions": 5}'),
        ("bad.xlsx", b"PK\x03\x04corrupt"),
        ("bad.csv", b"answer,explanation\nx,y\n"),
    ])
    def test_malformed_files_are_422_not_500(self, client, db_session, name, data):
        token, topic_id, _ = _setup(client, db_session, "im9")
        r = _upload(client, token, topic_id, data, name=name)
        assert r.status_code == 422, r.text


def _bomb_xlsx(inflated_mb: int) -> bytes:
    """A zip whose one member inflates to ``inflated_mb`` MB from a few hundred KB of deflate."""
    import zipfile

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as out:
        out.writestr("xl/sharedStrings.xml", b"<sst>" + b"A" * (inflated_mb * 1024 * 1024) + b"</sst>")
    return buf.getvalue()


class TestImportBounds:
    def test_xlsx_inflating_past_30mb_is_rejected_before_openpyxl_runs(self, monkeypatch):
        import openpyxl

        from app.services.kb import question_import as I

        data = _bomb_xlsx(100)
        assert len(data) < I.MAX_BYTES  # the upload cap passes, so the declared-size check is what rejects it
        calls = []
        monkeypatch.setattr(openpyxl, "load_workbook", lambda *a, **k: calls.append(1))
        with pytest.raises(I.ImportFileError, match="30 MB"):
            I.parse_import_file("bomb.xlsx", data)
        assert calls == []

    def test_inflated_xlsx_bomb_is_422_and_nothing_is_stored(self, client, db_session):
        from app.models import PracticeQuestion, QuestionImportBatch

        token, topic_id, uid = _setup(client, db_session, "im10")
        r = _upload(client, token, topic_id, _bomb_xlsx(100), name="bomb.xlsx", request_id="bomb-1", path="commit")
        assert r.status_code == 422, r.text
        assert "30 MB" in r.text
        assert db_session.query(PracticeQuestion).filter_by(user_id=uid).count() == 0
        assert db_session.query(QuestionImportBatch).filter_by(user_id=uid).count() == 0

    def test_a_zip_member_is_never_read_past_its_declared_size(self):
        """A central directory that declares less than the real content: openpyxl reads only the declared bytes."""
        import zipfile

        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as out:
            out.writestr("xl/sharedStrings.xml", b"B" * 1_000_000)
        raw = bytearray(buf.getvalue())
        central = raw.rfind(b"PK\x01\x02")
        raw[central + 24: central + 28] = (1000).to_bytes(4, "little")  # uncompressed size field
        with zipfile.ZipFile(io.BytesIO(bytes(raw))) as archive:
            assert archive.getinfo("xl/sharedStrings.xml").file_size == 1000
            with pytest.raises(zipfile.BadZipFile):  # the CRC no longer matches the 1000 declared bytes
                with archive.open("xl/sharedStrings.xml") as member:
                    member.read()

    def test_json_row_cap_is_checked_during_the_parse(self):
        from app.services.kb import question_import as I

        at_cap = json.dumps([{"question": f"Q{i}?"} for i in range(I.MAX_ROWS)]).encode()
        assert len(I.parse_import_file("bank.json", at_cap)) == I.MAX_ROWS
        over = json.dumps([{"question": f"Q{i}?"} for i in range(I.MAX_ROWS + 1)]).encode()
        with pytest.raises(I.ImportFileError, match="5000"):
            I.parse_import_file("bank.json", over)


class TestWrongAnswerHooks:
    def test_mock_wrong_and_unanswered_answers_enter_the_queue_and_correct_ones_do_not(self, client, db_session):
        from app.models import MockTest, Topic

        token, topic_id, uid = _setup(client, db_session, "wh1")
        subject_id = db_session.get(Topic, topic_id).subject_id
        texts = [f"Paper question {i}?" for i in range(3)]
        for t in texts:
            _mcq(db_session, uid, topic_id, text=t, answer="Alpha")
        mock_id = client.post("/api/kb/mocks/build", json={"subject_id": subject_id, "question_count": 3},
                              headers=_auth(token)).json()["mock"]["id"]
        attempt_id = client.post(f"/api/kb/mocks/{mock_id}/start", headers=_auth(token)).json()["attempt"]["id"]
        paper = json.loads(db_session.get(MockTest, mock_id).structure_json)["questions"]
        ids = {q["question"]: q["id"] for q in paper}
        answers = {str(ids[texts[0]]): "Not an option", str(ids[texts[2]]): "Alpha"}  # texts[1] is unanswered
        r = client.post(f"/api/kb/mocks/attempts/{attempt_id}/submit", json={"answers": answers}, headers=_auth(token))
        assert r.status_code == 200, r.text
        raw = client.get("/api/kb/practice/review/queue", headers=_auth(token)).text
        assert texts[0] in raw and texts[1] in raw
        assert texts[2] not in raw

    def test_quiz_wrong_answer_is_queued_only_when_the_question_is_in_the_bank(self, client, db_session):
        from app.models import Quiz
        from app.services.kb.questions import question_hash

        token, topic_id, uid = _setup(client, db_session, "wh2")
        banked, unbanked = "Quiz banked question?", "Quiz unbanked question?"
        row = _mcq(db_session, uid, topic_id, text=banked, answer="Alpha")
        row.question_hash = question_hash(banked)
        db_session.commit()
        quiz = Quiz(questions=[
            {"question": banked, "options": OPTIONS, "correct_index": 0, "explanation": ""},
            {"question": unbanked, "options": OPTIONS, "correct_index": 0, "explanation": ""},
        ], difficulty="medium")
        db_session.add(quiz)
        db_session.commit()
        r = client.post(f"/api/quizzes/{quiz.id}/attempt", json={"answers": [1, 1]}, headers=_auth(token))
        assert r.status_code == 200, r.text
        raw = client.get("/api/kb/practice/review/queue", headers=_auth(token)).text
        assert banked in raw
        assert unbanked not in raw

    def test_quiz_correct_answer_is_not_queued(self, client, db_session):
        from app.models import Quiz
        from app.services.kb.questions import question_hash

        token, topic_id, uid = _setup(client, db_session, "wh3")
        text = "Quiz correct question?"
        row = _mcq(db_session, uid, topic_id, text=text, answer="Alpha")
        row.question_hash = question_hash(text)
        db_session.commit()
        quiz = Quiz(questions=[{"question": text, "options": OPTIONS, "correct_index": 0, "explanation": ""}],
                    difficulty="medium")
        db_session.add(quiz)
        db_session.commit()
        r = client.post(f"/api/quizzes/{quiz.id}/attempt", json={"answers": [0]}, headers=_auth(token))
        assert r.status_code == 200, r.text
        assert text not in client.get("/api/kb/practice/review/queue", headers=_auth(token)).text
