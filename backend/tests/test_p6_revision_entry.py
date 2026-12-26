"""P6-13: a topic enters the revision schedule from its first observed result, not from opening it.

Writers under test: ``mocks.submit_attempt``, ``assessment.grade_interaction`` and ``grading.grade_answer``.
Opening a topic, a study session or a study event must write no schedule row and no review grade.
Synthetic user, topics and events only; the model call is mocked.
"""
from __future__ import annotations

import json

from app.models import (
    CurriculumSubject, LearningEvent, MockTest, MockTestAttempt, PracticeQuestion, RevisionSchedule, Topic, User,
)
from app.services.kb import grading as grading_service
from app.services.kb.assessment import grade_interaction, open_interaction
from app.services.kb.mastery import log_event
from app.services.kb.mocks import submit_attempt
from app.services.kb.questions import question_hash


def _user(db, tag: str) -> int:
    user = User(name=tag, username=tag, email=f"{tag}@example.test", password_hash="x", role="student")
    db.add(user)
    db.commit()
    return user.id


def _topic(db, uid: int, name: str) -> Topic:
    subject = db.query(CurriculumSubject).first()
    topic = Topic(user_id=uid, subject_id=subject.id, name=name, normalized_name=name.lower(), status="confirmed")
    db.add(topic)
    db.commit()
    return topic


def _schedules(db, uid: int) -> list[RevisionSchedule]:
    return db.query(RevisionSchedule).filter(RevisionSchedule.user_id == uid).all()


def _revision_events(db, uid: int) -> int:
    return db.query(LearningEvent).filter(
        LearningEvent.user_id == uid, LearningEvent.event_type == "revision"
    ).count()


def _mock(db, uid: int, topic: Topic, topic_id_in_paper: int | None = None):
    tid = topic.id if topic_id_in_paper is None else topic_id_in_paper
    # F1: the paper's question 1 must be an approved bank row for its answer to count as evidence.
    if db.get(PracticeQuestion, 1) is None:
        db.add(PracticeQuestion(
            id=1, user_id=uid, topic_id=tid, question="Paper question one?", options=json.dumps(["A", "B"]),
            answer="A", difficulty="M", status="approved", question_hash=question_hash("Paper question one?"),
        ))
        db.commit()
    mock = MockTest(
        user_id=uid, subject_id=topic.subject_id, title="Synthetic mock", duration_mins=60, status="active",
        structure_json=json.dumps({"questions": [{"id": 1, "topic_id": tid, "answer": "A"}]}),
    )
    db.add(mock)
    db.commit()
    attempt = MockTestAttempt(user_id=uid, mock_test_id=mock.id)
    db.add(attempt)
    db.commit()
    return attempt.id


def _question(db, uid: int, topic: Topic) -> PracticeQuestion:
    text = "Which option is first?"
    row = PracticeQuestion(
        user_id=uid, topic_id=topic.id, question=text, options=json.dumps(["Alpha", "Beta", "Gamma", "Delta"]),
        answer="Alpha", explanation="", bloom_level="Understand", difficulty="M", status="approved",
        question_hash=question_hash(text),
    )
    db.add(row)
    db.commit()
    return row


def test_p6_first_observed_result_enters_schedule(db_session, monkeypatch):
    """Each of the three observed writers puts the topic into the schedule once, without a review grade."""
    db = db_session
    uid = _user(db, "entry_user")
    t_mock, t_practice, t_grade = _topic(db, uid, "Mock topic"), _topic(db, uid, "Practice topic"), _topic(db, uid, "Grade topic")

    # Mock (a wrong answer is still an observed result).
    submit_attempt(db, uid, _mock(db, uid, t_mock), {1: "Z"})
    db.commit()
    # Server-graded practice.
    row = open_interaction(db, uid, _question(db, uid, t_practice), "M")
    db.commit()
    grade_interaction(db, uid, row.id, "Alpha")
    db.commit()
    # AI-graded answer (model mocked).
    monkeypatch.setattr(grading_service.ai_client, "ai_available", lambda: True)
    monkeypatch.setattr(grading_service.ai_client, "generate_json", lambda *a, **k: {"score": 80})
    monkeypatch.setattr(grading_service, "budget_allows", lambda *a, **k: True)
    monkeypatch.setattr(grading_service, "record_generation", lambda *a, **k: None)
    monkeypatch.setattr(grading_service, "retrieve_chunks", lambda *a, **k: [])
    # FIX_G R4-1: the learner attached this free-text answer to a topic (D16), so it counts.
    grading_service.grade_answer(db, uid, "Q?", "A", "A", topic_id=t_grade.id, counts_as_evidence=True)
    db.commit()

    schedules = {s.topic_id: s for s in _schedules(db, uid)}
    assert set(schedules) == {t_mock.id, t_practice.id, t_grade.id}
    assert all(s.repetitions == 0 and s.last_reviewed_at is None and s.stability is None for s in schedules.values())
    assert _revision_events(db, uid) == 0  # entering the schedule is not a review

    # A second observed result does not create a second row or move the first.
    due_before = {tid: s.due_date for tid, s in schedules.items()}
    submit_attempt(db, uid, _mock(db, uid, t_mock), {1: "A"})
    db.commit()
    again = {s.topic_id: s.due_date for s in _schedules(db, uid)}
    assert again == due_before and len(_schedules(db, uid)) == 3


def test_p6_unowned_or_missing_topic_not_scheduled(db_session):
    """A mock question pointing at another user's topic, or at no topic, schedules nothing."""
    db = db_session
    uid, other = _user(db, "owner_user"), _user(db, "other_user")
    foreign = _topic(db, other, "Foreign topic")
    mine = _topic(db, uid, "Own topic")
    submit_attempt(db, uid, _mock(db, uid, mine, topic_id_in_paper=foreign.id), {1: "A"})
    db.commit()
    assert _schedules(db, uid) == [] and _schedules(db, other) == []


def test_p6_opening_topic_writes_no_review(client, db_session):
    """Opening a topic (list and detail reads) creates no schedule row."""
    from tests.test_kb_revision import _auth, _first_topic, _signup

    token = _signup(client, uname="open-user", email="open@test.com")
    profile, topic = _first_topic(client, token)
    assert client.get(f"/api/subjects/{profile['id']}/topics", headers=_auth(token)).status_code == 200
    client.get(f"/api/topics/{topic['id']}/outcomes", headers=_auth(token))
    assert db_session.query(RevisionSchedule).count() == 0
    assert db_session.query(LearningEvent).filter(LearningEvent.event_type == "revision").count() == 0


def test_p6_study_session_writes_no_review_grade(db_session):
    """Activity events (study, session) enter no schedule and write no revision grade."""
    db = db_session
    uid = _user(db, "activity_user")
    topic = _topic(db, uid, "Activity topic")
    log_event(db, uid, event_type="study", topic_id=topic.id, value=30.0)
    log_event(db, uid, event_type="session", topic_id=topic.id, value=25.0)
    db.commit()
    assert _schedules(db, uid) == []
    assert _revision_events(db, uid) == 0
