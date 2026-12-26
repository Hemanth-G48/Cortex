"""P6-06: practice answers carry a durable evidence key (``practice:{interaction_id}``).

Behaviour under test: ``services/kb/assessment.py`` ``grade_interaction`` (the only caller of
``adaptive.record_answer``) and ``services/kb/adaptive.py`` ``record_answer``. Existing
``test_kb_practice_answer.py`` covers grading and the 409 replays but not the learning event key.
"""
from __future__ import annotations

import json

import pytest
from fastapi import HTTPException

from app.models import CurriculumSubject, LearningEvent, PracticeQuestion, Topic, User
from app.services.kb import adaptive as adaptive_service
from app.services.kb.assessment import grade_interaction, open_interaction
from app.services.kb.questions import question_hash

QUESTION_TEXT = "Which option is first?"


def _user(db, tag: str) -> int:
    user = User(name=tag, username=tag, email=f"{tag}@example.test", password_hash="x", role="student")
    db.add(user)
    db.commit()
    return user.id


def _topic(db, uid: int) -> int:
    subject = db.query(CurriculumSubject).first()
    topic = Topic(user_id=uid, subject_id=subject.id, name="Ordering", normalized_name="ordering", status="confirmed")
    db.add(topic)
    db.commit()
    return topic.id


def _question(db, uid: int, topic_id: int) -> PracticeQuestion:
    row = PracticeQuestion(
        user_id=uid, topic_id=topic_id, question=QUESTION_TEXT,
        options=json.dumps(["Alpha", "Beta", "Gamma", "Delta"]), answer="Alpha",
        explanation="Alpha comes first.", bloom_level="Understand", difficulty="M",
        status="approved", question_hash=question_hash(QUESTION_TEXT),
    )
    db.add(row)
    db.commit()
    return row


def _practice_events(db, uid: int) -> list[LearningEvent]:
    return db.query(LearningEvent).filter(
        LearningEvent.user_id == uid, LearningEvent.event_type == "practice"
    ).all()


def test_p6_practice_answer_one_observed_event(db_session):
    uid = _user(db_session, "practice_user")
    tid = _topic(db_session, uid)
    question = _question(db_session, uid, tid)
    interaction = open_interaction(db_session, uid, question, "M")
    db_session.commit()
    grade_interaction(db_session, uid, interaction.id, "Alpha")
    db_session.commit()
    events = _practice_events(db_session, uid)
    assert len(events) == 1
    event = events[0]
    assert event.event_key == f"practice:{interaction.id}"
    assert event.evidence_kind == "observed"
    assert event.source_type == "practice_interaction"
    assert event.source_id == interaction.id
    assert event.value == 1.0


def test_p6_practice_replay_no_second_event(db_session):
    uid = _user(db_session, "replay_user")
    tid = _topic(db_session, uid)
    question = _question(db_session, uid, tid)
    interaction = open_interaction(db_session, uid, question, "M")
    db_session.commit()
    first = grade_interaction(db_session, uid, interaction.id, "Alpha", idempotency_key="k1")
    db_session.commit()
    # Idempotent retry with the same key replays the stored result and writes nothing.
    replay = grade_interaction(db_session, uid, interaction.id, "Alpha", idempotency_key="k1")
    db_session.commit()
    assert replay["interaction_id"] == first["interaction_id"]
    assert len(_practice_events(db_session, uid)) == 1
    # A different answer to the same interaction is refused, and still writes nothing.
    with pytest.raises(HTTPException) as exc:
        grade_interaction(db_session, uid, interaction.id, "Beta")
    db_session.rollback()
    assert exc.value.status_code == 409
    assert len(_practice_events(db_session, uid)) == 1


def test_p6_practice_key_is_durable_in_record_answer(db_session):
    """Even without the claim-once guard, a repeated key writes one event."""
    uid = _user(db_session, "durable_user")
    tid = _topic(db_session, uid)
    question = _question(db_session, uid, tid)  # FIX_G R4-1: an observed event needs an approved bank item
    kwargs = dict(
        source_type="practice_interaction", source_id=42,
        event_key="practice:42", evidence_kind="observed", question_id=question.id,
    )
    adaptive_service.record_answer(db_session, uid, tid, "M", True, **kwargs)
    adaptive_service.record_answer(db_session, uid, tid, "M", True, **kwargs)
    db_session.commit()
    assert len(_practice_events(db_session, uid)) == 1
