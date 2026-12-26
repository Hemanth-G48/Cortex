"""P6-05: mock submission writes one observed event per paper question (W4 D-1, D6, D14).

Behaviour under test: ``services/kb/mocks.py`` ``submit_attempt``. Existing ``test_kb_mock_tests.py``
covers scoring and the double-submit 400; nothing there checks the learning events a mock writes.
"""
from __future__ import annotations

import json

import pytest
from fastapi import HTTPException

from app.models import CurriculumSubject, LearningEvent, MockTest, MockTestAttempt, PracticeQuestion, Topic, User
from app.services.kb.mocks import submit_attempt
from app.services.kb.questions import question_hash

QUESTIONS = [
    {"id": 101, "topic_id": None, "answer": "A"},  # topic filled in the fixture
    {"id": 102, "topic_id": None, "answer": "B"},
    {"id": 103, "topic_id": None, "answer": "C"},
]


@pytest.fixture
def paper(db_session):
    """A synthetic user, two topics, a three-question timed mock and an open attempt."""
    user = User(name="mock_user", username="mock_user", email="mock_user@example.test",
                password_hash="x", role="student")
    db_session.add(user)
    db_session.commit()
    uid = user.id
    subject = db_session.query(CurriculumSubject).first()
    t1 = Topic(user_id=uid, subject_id=subject.id, name="Paging", normalized_name="paging", status="confirmed")
    t2 = Topic(user_id=uid, subject_id=subject.id, name="Scheduling", normalized_name="scheduling", status="confirmed")
    db_session.add_all([t1, t2])
    db_session.commit()
    # F1: an item counts as evidence only if its question is approved, so the paper's questions are real approved rows.
    questions = [dict(QUESTIONS[0], topic_id=t1.id), dict(QUESTIONS[1], topic_id=t1.id),
                 dict(QUESTIONS[2], topic_id=t2.id)]
    for q in questions:
        db_session.add(PracticeQuestion(
            id=q["id"], user_id=uid, topic_id=q["topic_id"], question=f"Approved bank question {q['id']}?",
            options=json.dumps(["A", "B", "C", "D"]), answer=q["answer"], difficulty="M", status="approved",
            question_hash=question_hash(f"Approved bank question {q['id']}?"),
        ))
    db_session.commit()
    mock = MockTest(user_id=uid, subject_id=subject.id, title="Synthetic mock", duration_mins=60,
                    structure_json=json.dumps({"questions": questions}), status="active")
    db_session.add(mock)
    db_session.commit()
    attempt = MockTestAttempt(user_id=uid, mock_test_id=mock.id)
    db_session.add(attempt)
    db_session.commit()
    return {"uid": uid, "attempt_id": attempt.id, "t1": t1.id, "t2": t2.id, "db": db_session}


def _item_events(db, uid, attempt_id):
    return (
        db.query(LearningEvent)
        .filter(LearningEvent.user_id == uid, LearningEvent.event_key.like(f"mock_item:{attempt_id}:%"))
        .order_by(LearningEvent.event_key)
        .all()
    )


def test_p6_mock_submit_writes_item_events_once(paper):
    db, uid, aid = paper["db"], paper["uid"], paper["attempt_id"]
    submit_attempt(db, uid, aid, {101: "A", 102: "X", 103: "C"})
    db.commit()
    events = _item_events(db, uid, aid)
    assert [(e.event_key, e.value, e.topic_id, e.evidence_kind) for e in events] == [
        (f"mock_item:{aid}:101", 1.0, paper["t1"], "observed"),
        (f"mock_item:{aid}:102", 0.0, paper["t1"], "observed"),
        (f"mock_item:{aid}:103", 1.0, paper["t2"], "observed"),
    ]
    assert all(e.event_type == "quiz" and e.source_type == "mock_attempt" and e.source_id == aid for e in events)
    # The per-topic aggregate quiz event is no longer written for new attempts.
    assert db.query(LearningEvent).filter(
        LearningEvent.user_id == uid, LearningEvent.event_key.is_(None), LearningEvent.event_type == "quiz"
    ).count() == 0


def test_p6_mock_resubmit_is_idempotent(paper):
    db, uid, aid = paper["db"], paper["uid"], paper["attempt_id"]
    submit_attempt(db, uid, aid, {101: "A", 102: "B", 103: "C"})
    db.commit()
    before = len(_item_events(db, uid, aid))
    with pytest.raises(HTTPException) as exc:
        submit_attempt(db, uid, aid, {101: "X"})
    db.rollback()
    assert exc.value.status_code == 400
    assert len(_item_events(db, uid, aid)) == before == 3


def test_p6_timed_mock_unanswered_counts_wrong(paper):
    """H1 (timed mocks): an unanswered question is an observed wrong item, not missing evidence (D6)."""
    db, uid, aid = paper["db"], paper["uid"], paper["attempt_id"]
    submit_attempt(db, uid, aid, {101: "A"})
    db.commit()
    events = _item_events(db, uid, aid)
    assert len(events) == 3  # answered + unanswered
    values = {e.event_key: e.value for e in events}
    assert values == {
        f"mock_item:{aid}:101": 1.0,
        f"mock_item:{aid}:102": 0.0,
        f"mock_item:{aid}:103": 0.0,
    }
