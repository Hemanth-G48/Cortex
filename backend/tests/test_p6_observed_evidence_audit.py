"""Gate 6.12 round 4 (FIX_G): observed evidence only from approved bank items.

R4-1: the interview path and the free-text grade path wrote an observed ``grade`` event for an
AI-generated question that was never stored or approved. The fix sits in ``grade_answer`` (the only
writer of ``grade`` events) and in ``adaptive.record_answer`` (the practice writer without a bank id).
R4-2: the mock, practice and interview payloads now say which answers are unverified and whether they
count toward mastery. Approved bank items keep writing observed events (controls below).
"""
from __future__ import annotations

import json

import pytest

from app.models import CurriculumSubject, LearningEvent, PracticeQuestion, Topic, User
from app.services.kb import adaptive as adaptive_service
from app.services.kb import interview as interview_service
from app.services.kb.grading import grade_answer
from app.services.kb.mastery import gate_observations
from app.services.kb.questions import question_hash


def _user(db, tag: str) -> int:
    user = User(name=tag, username=tag, email=f"{tag}@example.test", password_hash="x", role="student")
    db.add(user)
    db.commit()
    return user.id


def _topic(db, uid: int, name: str = "Audit topic") -> int:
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


def _grade_events(db, uid: int) -> list[LearningEvent]:
    return db.query(LearningEvent).filter(LearningEvent.user_id == uid, LearningEvent.event_type == "grade").all()


def _practice_events(db, uid: int) -> list[LearningEvent]:
    return db.query(LearningEvent).filter(LearningEvent.user_id == uid, LearningEvent.event_type == "practice").all()


def _observed_count(db, uid: int, tid: int) -> int:
    return len(gate_observations(db, uid, tid))


@pytest.fixture
def ai_grades_90(monkeypatch):
    """AI is available and the grader returns a model verdict of 90 (the path that used to write evidence)."""
    monkeypatch.setattr("app.services.ai_client.ai_available", lambda: True)
    monkeypatch.setattr(
        "app.services.ai_client.generate_json",
        lambda prompt, **kwargs: {"score": 90, "strengths": ["Clear"], "misconceptions": [], "action_items": []},
    )


def test_p6_interview_answer_is_not_observed_evidence(db_session, monkeypatch, ai_grades_90):
    """R4-1 interview path: an AI-generated, never-approved question graded by the model writes no grade event.

    The learner still gets the grade and feedback, labelled unverified, and the topic state does not move.
    """
    db = db_session
    uid = _user(db, "fg_interview")
    tid = _topic(db, uid)
    # The question generator is stubbed to return an AI-shaped question linked to the topic (never stored).
    monkeypatch.setattr(
        interview_service, "_build_questions",
        lambda db_, user_id, skill, level, topics: [
            {"question": "Explain the audit topic.", "topic_id": tid, "expected": "Key idea.", "model_solution": "Key idea."}
        ],
    )
    session = interview_service.start(db, uid, "audit skill")
    db.commit()
    state_before = db.get(Topic, tid).mastery_state

    result = interview_service.answer(db, uid, session.id, 0, "A structured answer with the key idea.")
    db.commit()

    assert result["ai_used"] is True
    assert result["score"] == 90  # the learner still gets the grade
    assert result["evidence_status"] == "unverified"
    assert result["counts_toward_mastery"] is False
    assert result["evidence_note"]
    assert _grade_events(db, uid) == []
    assert _observed_count(db, uid, tid) == 0
    assert db.get(Topic, tid).mastery_state == state_before


def test_p6_grade_answer_unbanked_is_not_observed_evidence(db_session, ai_grades_90):
    """R4-1 shared writer: ``grade_answer`` without the learner-attached flag writes no observed grade event."""
    db = db_session
    uid = _user(db, "fg_grade_unbanked")
    tid = _topic(db, uid)

    out = grade_answer(db, uid, "What is the audit topic?", "Key idea.", "Some answer.", topic_id=tid)
    db.commit()

    assert out["ai_used"] is True
    assert out["grade"]["score"] == 90
    assert out["counts_toward_mastery"] is False
    assert _grade_events(db, uid) == []
    assert _observed_count(db, uid, tid) == 0


def test_p6_grade_answer_learner_topic_keeps_current_behaviour(db_session, ai_grades_90):
    """D16 control: the free-text grade the learner attaches to a topic still writes one grade event (owner default)."""
    db = db_session
    uid = _user(db, "fg_grade_learner")
    tid = _topic(db, uid)

    out = grade_answer(db, uid, "Free-text question?", "Key idea.", "Some answer.", topic_id=tid,
                       counts_as_evidence=True)
    db.commit()

    assert out["counts_toward_mastery"] is True
    assert len(_grade_events(db, uid)) == 1


def test_p6_adaptive_answer_without_question_is_not_observed_evidence(db_session):
    """Adaptive writer: a practice answer with no bank question id writes no observed event; the tier still updates."""
    db = db_session
    uid = _user(db, "fg_adaptive_unbanked")
    tid = _topic(db, uid)

    out = adaptive_service.record_answer(db, uid, tid, "M", True)
    db.commit()

    assert out["counts_toward_mastery"] is False
    assert _practice_events(db, uid) == []
    assert _observed_count(db, uid, tid) == 0


SYLLABUS = """\
# Machine Learning

Fall 2026

## Unit 1: Foundations
- Linear algebra review
- Probability review

## Unit 2: Regression
- Linear regression
- Gradient descent
"""


def test_p6_grade_route_counts_free_text_only_with_learner_topic(client, db_session, monkeypatch):
    """Route wiring (D16): /api/ai/grade-answer counts the free-text grade only when the learner names a topic."""
    from app.services.security import decode_bearer_token

    monkeypatch.setattr("app.config.settings.AI_ENABLED", False)  # topic generation runs without AI, as in test_kb_grading
    resp = client.post("/api/auth/signup", json={"name": "Fg", "username": "fg-route", "email": "fg-route@test.com",
                                                 "password": "pass123", "role": "student"})
    assert resp.status_code == 201, resp.text
    token = resp.json()["token"]
    headers = {"Authorization": f"Bearer {token}"}
    uid = decode_bearer_token(token)["user_id"]
    profile = client.post("/api/subjects/import", json={"text": SYLLABUS}, headers=headers).json()["profile"]
    client.post(f"/api/subjects/{profile['id']}/confirm", json={}, headers=headers)
    client.post(f"/api/subjects/{profile['id']}/topics/generate", headers=headers)
    topic = client.get(f"/api/subjects/{profile['id']}/topics", headers=headers).json()["items"][0]
    monkeypatch.setattr("app.services.ai_client.ai_available", lambda: True)  # now the grader runs as the AI path
    monkeypatch.setattr(
        "app.services.ai_client.generate_json",
        lambda prompt, **kwargs: {"score": 90, "strengths": ["Clear"], "misconceptions": [], "action_items": []},
    )

    body = {"question": "Free-text question?", "expected": "Key idea.", "answer": "Some answer.", "mode": "advanced"}
    no_topic = client.post("/api/ai/grade-answer", json=body, headers=headers).json()
    assert no_topic["ai_used"] is True
    assert no_topic["counts_toward_mastery"] is False
    assert no_topic["evidence_status"] == "unverified"
    assert _grade_events(db_session, uid) == []

    with_topic = client.post("/api/ai/grade-answer", json={**body, "topic_id": topic["id"]}, headers=headers).json()
    assert with_topic["counts_toward_mastery"] is True
    assert with_topic["score"] == 90
    assert len(_grade_events(db_session, uid)) == 1
