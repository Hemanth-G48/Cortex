"""P6-17 (verification only): the question-level wrong-answer queue is fed exactly once per wrong attempt.

``practice_review`` stays a separate SM-2 style queue (D21). Both feeders are exercised: the mock path
(``mocks.submit_attempt``) and the practice path (``assessment.grade_interaction``). No product code changed.
``test_kb_practice_review.py`` covers the queue's own scheduling, not these feed counts. Synthetic data only.
"""
from __future__ import annotations

import json

import pytest
from fastapi import HTTPException

from app.models import (
    CurriculumSubject, MockTest, MockTestAttempt, PracticeQuestion, PracticeReviewEvent, PracticeReviewState,
    Topic, User,
)
from app.services.kb.assessment import grade_interaction, open_interaction
from app.services.kb.mocks import submit_attempt
from app.services.kb.questions import question_hash


def _setup(db):
    user = User(name="queue", username="queue", email="queue@example.test", password_hash="x", role="student")
    db.add(user)
    db.commit()
    subject = db.query(CurriculumSubject).first()
    topic = Topic(user_id=user.id, subject_id=subject.id, name="Queues", normalized_name="queues", status="confirmed")
    db.add(topic)
    db.commit()
    questions = []
    for i in range(3):
        text = f"Which option is first in set {i}?"
        q = PracticeQuestion(
            user_id=user.id, topic_id=topic.id, question=text, options=json.dumps(["Alpha", "Beta", "Gamma", "Delta"]),
            answer="Alpha", explanation="", bloom_level="Understand", difficulty="M", status="approved",
            question_hash=question_hash(text),
        )
        db.add(q)
        questions.append(q)
    db.commit()
    return user.id, topic, questions


def _wrong_events(db, uid: int, qid: int) -> int:
    return db.query(PracticeReviewEvent).filter(
        PracticeReviewEvent.user_id == uid, PracticeReviewEvent.question_id == qid,
        PracticeReviewEvent.event_type == "wrong",
    ).count()


def _lapses(db, uid: int, qid: int) -> int:
    row = db.query(PracticeReviewState).filter(
        PracticeReviewState.user_id == uid, PracticeReviewState.question_id == qid
    ).first()
    return row.lapses if row else 0


def test_p6_wrong_answer_queued_once_per_attempt(db_session):
    db = db_session
    uid, topic, (q1, q2, q3) = _setup(db)

    # Mock path: q1 wrong, q2 unanswered (wrong in a timed mock), q3 correct. One queue entry each for q1 and q2.
    paper = [{"id": q.id, "topic_id": topic.id, "answer": "A"} for q in (q1, q2, q3)]
    mock = MockTest(user_id=uid, subject_id=topic.subject_id, title="Synthetic mock", duration_mins=60, status="active",
                    structure_json=json.dumps({"questions": paper}))
    db.add(mock)
    db.commit()
    attempt = MockTestAttempt(user_id=uid, mock_test_id=mock.id)
    db.add(attempt)
    db.commit()
    submit_attempt(db, uid, attempt.id, {q1.id: "Z", q3.id: "A"})
    db.commit()
    assert [_wrong_events(db, uid, q.id) for q in (q1, q2, q3)] == [1, 1, 0]
    assert [_lapses(db, uid, q.id) for q in (q1, q2, q3)] == [1, 1, 0]

    # A repeat submit is refused and feeds nothing.
    with pytest.raises(HTTPException) as exc:
        submit_attempt(db, uid, attempt.id, {q1.id: "Z"})
    db.rollback()
    assert exc.value.status_code == 400
    assert [_wrong_events(db, uid, q.id) for q in (q1, q2, q3)] == [1, 1, 0]

    # Practice path: one wrong answer on q3 queues it once; a replay of the same interaction is a 409.
    row = open_interaction(db, uid, q3, "M")
    db.commit()
    grade_interaction(db, uid, row.id, "Gamma", idempotency_key="k1")
    db.commit()
    assert _wrong_events(db, uid, q3.id) == 1 and _lapses(db, uid, q3.id) == 1
    with pytest.raises(HTTPException) as exc:
        grade_interaction(db, uid, row.id, "Gamma", idempotency_key="other")
    db.rollback()
    assert exc.value.status_code == 409
    grade_interaction(db, uid, row.id, "Gamma", idempotency_key="k1")  # idempotent replay returns the stored result
    assert _wrong_events(db, uid, q3.id) == 1 and _lapses(db, uid, q3.id) == 1

    # A second, separate wrong attempt at q1 is a new lapse (once per attempt, not once per question).
    again = open_interaction(db, uid, q1, "M")
    db.commit()
    grade_interaction(db, uid, again.id, "Gamma")
    db.commit()
    assert _wrong_events(db, uid, q1.id) == 2 and _lapses(db, uid, q1.id) == 2
