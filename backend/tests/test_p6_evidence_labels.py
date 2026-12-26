"""Gate 6.12 round 4 (FIX_G, R4-2): payloads say which answers are unverified and whether they count.

The mock attempt and the practice verdict carry ``evidence_status`` and ``counts_toward_mastery`` plus a
human note. Only approved bank items count toward mastery. The learner still sees the score.
"""
from __future__ import annotations

import json

from app.models import CurriculumSubject, LearningEvent, MockTest, MockTestAttempt, PracticeQuestion, Topic, User
from app.services.kb.assessment import grade_interaction, open_interaction
from app.services.kb.mocks import submit_attempt
from app.services.kb.questions import question_hash


def _user(db, tag: str) -> int:
    user = User(name=tag, username=tag, email=f"{tag}@example.test", password_hash="x", role="student")
    db.add(user)
    db.commit()
    return user.id


def _topic(db, uid: int, name: str = "Label topic") -> int:
    subject = db.query(CurriculumSubject).first()
    topic = Topic(user_id=uid, subject_id=subject.id, name=name, normalized_name=name.lower().replace(" ", "-"),
                  status="confirmed")
    db.add(topic)
    db.commit()
    return topic.id


def _question(db, uid: int, topic_id: int, *, status: str, text: str) -> PracticeQuestion:
    row = PracticeQuestion(
        user_id=uid, topic_id=topic_id, question=text,
        options=json.dumps(["Alpha", "Beta", "Gamma", "Delta"]), answer="Alpha",
        explanation="Alpha comes first.", bloom_level="remember", difficulty="M",
        status=status, question_hash=question_hash(text),
    )
    db.add(row)
    db.commit()
    return row


def _practice_events(db, uid: int) -> list[LearningEvent]:
    return db.query(LearningEvent).filter(LearningEvent.user_id == uid, LearningEvent.event_type == "practice").all()


def test_p6_approved_bank_item_still_observed_after_audit(db_session):
    """Control: an approved bank item served and answered still writes one observed practice event and says so."""
    db = db_session
    uid = _user(db, "fg_approved_control")
    tid = _topic(db, uid)
    question = _question(db, uid, tid, status="approved", text="Approved control?")
    interaction = open_interaction(db, uid, question, "M")
    db.commit()

    payload = grade_interaction(db, uid, interaction.id, "Alpha")
    db.commit()

    assert len(_practice_events(db, uid)) == 1
    assert payload["evidence_status"] == "approved"
    assert payload["counts_toward_mastery"] is True


def test_p6_practice_payload_labels_unverified_answer(db_session):
    """R4-2 practice payload: a question rejected after it was served is labelled unverified, not counted."""
    db = db_session
    uid = _user(db, "fg_practice_label")
    tid = _topic(db, uid)
    question = _question(db, uid, tid, status="approved", text="Served then rejected label?")
    interaction = open_interaction(db, uid, question, "M")
    db.commit()
    question.status = "rejected"
    db.commit()

    payload = grade_interaction(db, uid, interaction.id, "Alpha")
    db.commit()

    assert payload["verdict"] == "correct"
    assert payload["evidence_status"] == "unverified"
    assert payload["counts_toward_mastery"] is False
    assert payload["evidence_note"]


def test_p6_mock_attempt_payload_labels_unverified_items(db_session):
    """R4-2 mock payload: each item says whether it is approved (counts) or unverified (does not count)."""
    db = db_session
    uid = _user(db, "fg_mock_label")
    tid = _topic(db, uid)
    approved = _question(db, uid, tid, status="approved", text="Mock label approved?")
    pending = _question(db, uid, tid, status="pending", text="Mock label pending?")
    subject = db.query(CurriculumSubject).first()
    paper = [{"id": q.id, "topic_id": tid, "answer": q.answer, "source": "generated"} for q in (approved, pending)]
    mock = MockTest(user_id=uid, subject_id=subject.id, title="FG mock", duration_mins=60,
                    structure_json=json.dumps({"questions": paper}), status="active")
    db.add(mock)
    db.commit()
    attempt = MockTestAttempt(user_id=uid, mock_test_id=mock.id)
    db.add(attempt)
    db.commit()

    result = submit_attempt(db, uid, attempt.id, {approved.id: "Alpha", pending.id: "Alpha"})
    db.commit()

    by_qid = {row["question_id"]: row for row in result["item_evidence"]}
    assert by_qid[approved.id] == {"question_id": approved.id, "evidence_status": "approved", "counts_toward_mastery": True}
    assert by_qid[pending.id] == {"question_id": pending.id, "evidence_status": "unverified", "counts_toward_mastery": False}
    assert result["unverified_items"] == 1
    assert result["evidence_note"]
    assert result["score"] == 2  # the learner still sees the attempt score
