"""F1 (gate 6.12 round 3): an answer to a question that is not approved is not observed mastery evidence.

Mission R-6 and the approval rule (P6-26): only approved questions may change learner state. The
mock path, the practice path and the adaptive writer all reach ``mastery.log_event``; the rule is
enforced there, so every caller gets it. The attempt score the learner sees is unchanged.
"""
from __future__ import annotations

import json

from app.models import CurriculumSubject, LearningEvent, MockTest, MockTestAttempt, PracticeQuestion, Topic, User
from app.services.kb import adaptive as adaptive_service
from app.services.kb import questions as questions_service
from app.services.kb.assessment import grade_interaction, open_interaction
from app.services.kb.mastery import gate_observations
from app.services.kb.mocks import submit_attempt
from app.services.kb.questions import question_hash


def _user(db, tag: str) -> int:
    user = User(name=tag, username=tag, email=f"{tag}@example.test", password_hash="x", role="student")
    db.add(user)
    db.commit()
    return user.id


def _topic(db, uid: int, name: str = "Pending topic") -> int:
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


def _observed(db, uid: int, topic_id: int) -> list:
    return gate_observations(db, uid, topic_id)


def _mock_attempt(db, uid: int, topic_id: int, questions: list[PracticeQuestion]) -> int:
    subject = db.query(CurriculumSubject).first()
    paper = [{"id": q.id, "topic_id": topic_id, "answer": q.answer, "source": "generated"} for q in questions]
    mock = MockTest(user_id=uid, subject_id=subject.id, title="F1 mock", duration_mins=60,
                    structure_json=json.dumps({"questions": paper}), status="active")
    db.add(mock)
    db.commit()
    attempt = MockTestAttempt(user_id=uid, mock_test_id=mock.id)
    db.add(attempt)
    db.commit()
    return attempt.id


def test_p6_pending_question_answer_is_not_observed_evidence(db_session):
    """Mock path: a pending generated question in a paper writes no observed event and moves no mastery."""
    db = db_session
    uid = _user(db, "f1_mock_pending")
    tid = _topic(db, uid)
    pending = _question(db, uid, tid, status="pending", text="Pending mock question?")
    attempt_id = _mock_attempt(db, uid, tid, [pending])
    state_before = db.get(Topic, tid).mastery_state

    result = submit_attempt(db, uid, attempt_id, {pending.id: "Alpha"})
    db.commit()

    events = db.query(LearningEvent).filter(LearningEvent.user_id == uid, LearningEvent.event_key.like("mock_item:%")).all()
    assert events == []
    assert _observed(db, uid, tid) == []
    assert db.get(Topic, tid).mastery_state == state_before
    # The learner still sees the attempt score.
    assert result["score"] == 1 and result["total"] == 1


def test_p6_approved_question_answer_still_observed(db_session):
    """Control: an approved question in the same kind of mock paper still writes one observed item event."""
    db = db_session
    uid = _user(db, "f1_mock_approved")
    tid = _topic(db, uid)
    approved = _question(db, uid, tid, status="approved", text="Approved mock question?")
    pending = _question(db, uid, tid, status="pending", text="Pending mock question two?")
    attempt_id = _mock_attempt(db, uid, tid, [approved, pending])

    submit_attempt(db, uid, attempt_id, {approved.id: "Alpha", pending.id: "Alpha"})
    db.commit()

    keys = sorted(
        e.event_key for e in db.query(LearningEvent).filter(
            LearningEvent.user_id == uid, LearningEvent.event_key.like("mock_item:%")
        )
    )
    assert keys == [f"mock_item:{attempt_id}:{approved.id}"]
    assert len(_observed(db, uid, tid)) == 1


def test_p6_pending_question_practice_answer_is_not_observed_evidence(db_session):
    """Practice path: a question rejected after it was served does not become observed evidence when answered."""
    db = db_session
    uid = _user(db, "f1_practice_unapproved")
    tid = _topic(db, uid)
    question = _question(db, uid, tid, status="approved", text="Served then rejected?")
    interaction = open_interaction(db, uid, question, "M")
    db.commit()
    question.status = "rejected"  # the learner rejects it before answering
    db.commit()

    payload = grade_interaction(db, uid, interaction.id, "Alpha")
    db.commit()

    assert payload["verdict"] == "correct"  # the answer is still checked and shown
    assert db.query(LearningEvent).filter(LearningEvent.user_id == uid, LearningEvent.event_type == "practice").count() == 0
    assert _observed(db, uid, tid) == []


def test_p6_pending_question_adaptive_record_is_not_observed_evidence(db_session):
    """Adaptive writer: ``record_answer`` given an unapproved question id writes no observed event."""
    db = db_session
    uid = _user(db, "f1_adaptive_pending")
    tid = _topic(db, uid)
    pending = _question(db, uid, tid, status="pending", text="Adaptive pending?")

    adaptive_service.record_answer(
        db, uid, tid, "M", True, source_type="practice_interaction", source_id=pending.id,
        event_key=f"practice:{pending.id}", evidence_kind="observed", question_id=pending.id,
    )
    db.commit()

    assert db.query(LearningEvent).filter(LearningEvent.user_id == uid, LearningEvent.event_type == "practice").count() == 0
    assert _observed(db, uid, tid) == []


def test_p6_pending_quizzer_candidates_write_no_evidence(db_session, monkeypatch):
    """Agent quizzer path: generated candidates are returned as pending and never write learning events."""
    from app.services.kb.agents import _agent_quizzer

    db = db_session
    uid = _user(db, "f1_quizzer_pending")
    tid = _topic(db, uid)

    def fake_generate(db_, user_id, topic_, *, count=None, difficulty=None):
        return [_question(db_, user_id, topic_.id, status="pending", text=f"Quizzer candidate {count}?")]

    monkeypatch.setattr(questions_service, "generate_for_topic", fake_generate)
    out = _agent_quizzer(db, uid, {"topic_id": tid, "count": 2})
    db.commit()

    assert out["items"] and all(item["requires_approval"] for item in out["items"])
    assert db.query(LearningEvent).filter(LearningEvent.user_id == uid).count() == 0
    assert _observed(db, uid, tid) == []
