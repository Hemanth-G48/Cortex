"""Phase 6 Wave 4 adaptive practice (P6-23 to P6-25). Synthetic users, topics, questions and events only.

No model call and no real database: the shared in-memory test database is used.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta

from app.models import (
    CurriculumSubject,
    LearningEvent,
    PracticeInteraction,
    PracticeQuestion,
    PracticeReviewState,
    Topic,
    TopicDependency,
    User,
)
from app.services.kb import KbService, adaptive, utcnow
from app.services.kb.mastery import log_event
from app.services.kb.questions import question_hash

D1, D2, D3 = date(2026, 12, 14), date(2026, 12, 15), date(2026, 12, 16)
LEARNING = [(D1, 0.0), (D2, 0.0), (D3, 0.0)]  # state "learning", gate open
DEVELOPING = [(D1, 1.0), (D2, 1.0), (D3, 0.0), (D3, 0.0)]  # state "developing", gate open
STRONG = [(D1, 1.0), (D1, 1.0), (D2, 1.0), (D2, 1.0), (D3, 1.0)]  # gate cleared


def _user(db, tag: str) -> int:
    user = User(name=tag, username=tag, email=f"{tag}@example.test", password_hash="x", role="student")
    db.add(user)
    db.commit()
    return user.id


def _topic(db, uid: int, name: str) -> Topic:
    subject = db.query(CurriculumSubject).first()
    topic = Topic(
        user_id=uid, subject_id=subject.id, name=name, normalized_name=name.lower(),
        status="confirmed", knowledge_type="memory",
    )
    db.add(topic)
    db.commit()
    return topic


def _observed(db, uid, topic, results):
    """One distinct-item observed ``quiz`` event per ``(day, value)``."""
    for i, (day, value) in enumerate(results, start=1):
        event = log_event(
            db, uid, event_type="quiz", topic_id=topic.id, value=value, evidence_kind="observed",
            source_type="mock_attempt", source_id=i, event_key=f"mock_item:{topic.id}{i}:{900 + i}",
        )
        db.query(LearningEvent).filter(LearningEvent.id == event.id).update(
            {LearningEvent.created_at: datetime(day.year, day.month, day.day, 12, 0, 0)}
        )
    db.commit()


def _questions(db, uid, topic, count=1, difficulty="M", status="approved") -> list[int]:
    ids = []
    for i in range(count):
        text = f"P6W4 {topic.name} {difficulty} {status} question {i}"
        row = PracticeQuestion(
            user_id=uid, topic_id=topic.id, question=text,
            options=KbService.json_dumps(["A", "B", "C", "D"]), answer="A", explanation="",
            bloom_level="Understand", difficulty=difficulty, status=status, question_hash=question_hash(text),
        )
        db.add(row)
        db.flush()
        ids.append(row.id)
    db.commit()
    return ids


def _depends(db, uid, prereq: Topic, postreq: Topic) -> None:
    db.add(TopicDependency(
        user_id=uid, subject_id=prereq.subject_id, prereq_topic_id=prereq.id,
        postreq_topic_id=postreq.id, weight=1.0, provenance="manual",
    ))
    db.commit()


def _answered(db, uid, topic, question_ids, correct=False) -> None:
    """Answered practice interactions, oldest first."""
    for qid in question_ids:
        db.add(PracticeInteraction(
            user_id=uid, question_id=qid, topic_id=topic.id, tier="M", status="answered", is_correct=correct,
        ))
        db.flush()
    db.commit()


# ---- P6-23 question selection --------------------------------------------------------------------


def test_p6_select_prefers_weak_topic(db_session):
    """Two open prerequisites: the question comes from the one the learner state says is weaker."""
    uid = _user(db_session, "weak")
    target = _topic(db_session, uid, "Target")
    developing = _topic(db_session, uid, "Developing prereq")  # lower id: would win a plain id-order pick
    learning = _topic(db_session, uid, "Learning prereq")
    for pre in (developing, learning):
        _depends(db_session, uid, pre, target)
    _observed(db_session, uid, developing, DEVELOPING)
    _observed(db_session, uid, learning, LEARNING)
    _questions(db_session, uid, target)
    _questions(db_session, uid, developing)
    learning_ids = _questions(db_session, uid, learning)

    picked = adaptive.select_question(db_session, uid, target.id, "M")
    assert picked.id == learning_ids[0]


def test_p6_no_repeat_within_window(db_session, monkeypatch):
    uid = _user(db_session, "norepeat")
    topic = _topic(db_session, uid, "Rotation topic")
    ids = _questions(db_session, uid, topic, count=4)
    _answered(db_session, uid, topic, ids[:2])

    monkeypatch.setattr("app.config.settings.KB_ADAPTIVE_RECENT_WINDOW", 5)
    assert adaptive.select_question(db_session, uid, topic.id, "M").id == ids[2]

    # A window of one only remembers the latest answer.
    monkeypatch.setattr("app.config.settings.KB_ADAPTIVE_RECENT_WINDOW", 1)
    assert adaptive.select_question(db_session, uid, topic.id, "M").id != ids[1]

    # Every question answered recently: serve the pool again rather than nothing.
    _answered(db_session, uid, topic, ids[2:])
    monkeypatch.setattr("app.config.settings.KB_ADAPTIVE_RECENT_WINDOW", 5)
    assert adaptive.select_question(db_session, uid, topic.id, "M") is not None


def test_p6_review_queue_may_ask_for_a_recent_question(db_session, monkeypatch):
    monkeypatch.setattr("app.config.settings.KB_ADAPTIVE_RECENT_WINDOW", 5)
    uid = _user(db_session, "reviewask")
    plain = _topic(db_session, uid, "Plain topic")
    queued = _topic(db_session, uid, "Queued topic")
    plain_ids = _questions(db_session, uid, plain, count=3)
    queued_ids = _questions(db_session, uid, queued, count=3)
    for topic, ids in ((plain, plain_ids), (queued, queued_ids)):
        _answered(db_session, uid, topic, ids[:1])
    db_session.add(PracticeReviewState(
        user_id=uid, question_id=queued_ids[0], status="active", due_at=utcnow() - timedelta(hours=1),
    ))
    db_session.commit()

    assert adaptive.select_question(db_session, uid, plain.id, "M").id == plain_ids[1]  # skipped as recent
    assert adaptive.select_question(db_session, uid, queued.id, "M").id == queued_ids[0]  # the queue asked


def test_p6_unmet_prereq_serves_prereq_question(db_session):
    uid = _user(db_session, "prereq")
    target = _topic(db_session, uid, "Target")
    prereq = _topic(db_session, uid, "Prereq")
    _depends(db_session, uid, prereq, target)
    target_ids = _questions(db_session, uid, target)
    prereq_ids = _questions(db_session, uid, prereq)

    # No evidence on the prerequisite: its gate is open, so practise it first.
    assert adaptive.select_question(db_session, uid, target.id, "M").id == prereq_ids[0]

    # Prerequisite cleared: the target's own question.
    _observed(db_session, uid, prereq, STRONG)
    assert adaptive.select_question(db_session, uid, target.id, "M").id == target_ids[0]


def test_p6_unmet_prereq_without_a_question_falls_back_to_the_topic(db_session):
    uid = _user(db_session, "prereqnone")
    target = _topic(db_session, uid, "Target")
    prereq = _topic(db_session, uid, "Prereq")
    _depends(db_session, uid, prereq, target)
    target_ids = _questions(db_session, uid, target)
    _questions(db_session, uid, prereq, status="pending")  # unapproved: never served
    assert adaptive.select_question(db_session, uid, target.id, "M").id == target_ids[0]


def test_p6_insufficient_evidence_no_tier_claim(db_session):
    """Two correct results on one day claim neither strong nor weak: tier M, no prerequisite pushed."""
    uid = _user(db_session, "sparse")
    topic = _topic(db_session, uid, "Sparse topic")
    for i in range(2):
        log_event(
            db_session, uid, event_type="practice", topic_id=topic.id, value=1.0, evidence_kind="observed",
            source_type="practice_interaction", source_id=i + 1, event_key=f"practice:{700 + i}",
        )
    db_session.commit()
    ids = _questions(db_session, uid, topic, count=1)

    session = adaptive.select_tier(db_session, uid, topic.id)
    assert session["tier"] == "M"
    assert "insufficient_evidence" in session["reason"]
    assert adaptive.select_question(db_session, uid, topic.id, session["tier"]).id == ids[0]


# ---- P6-24 difficulty moves only with evidence ---------------------------------------------------


def _answer(db, uid, topic, correct, tier="M"):
    return adaptive.record_answer(db, uid, topic.id, tier, correct)


def test_p6_tier_no_move_after_one_answer(db_session):
    uid = _user(db_session, "onetier")
    right, wrong = _topic(db_session, uid, "Right once"), _topic(db_session, uid, "Wrong once")
    for topic in (right, wrong):
        _questions(db_session, uid, topic, count=3, difficulty="E")
        _questions(db_session, uid, topic, count=3, difficulty="M")
        _questions(db_session, uid, topic, count=3, difficulty="H")

    # Accuracy is 1.0 and 0.0, past both thresholds, but one answer is not evidence.
    up = _answer(db_session, uid, right, True)
    down = _answer(db_session, uid, wrong, False)
    assert (up["tier"], up["tier_moved"]) == ("M", False)
    assert (down["tier"], down["tier_moved"]) == ("M", False)
    assert adaptive.select_tier(db_session, uid, right.id)["tier"] == "M"


def test_p6_tier_moves_after_min_answers(db_session, monkeypatch):
    uid = _user(db_session, "mintier")
    climb, drop = _topic(db_session, uid, "Climbs"), _topic(db_session, uid, "Drops")
    for topic in (climb, drop):
        for tier in ("E", "M", "H"):
            _questions(db_session, uid, topic, count=3, difficulty=tier)

    moves = [_answer(db_session, uid, climb, True)["tier_moved"] for _ in range(3)]
    assert moves == [False, False, True]
    assert adaptive.select_tier(db_session, uid, climb.id)["tier"] == "H"

    drops = [_answer(db_session, uid, drop, False)["tier_moved"] for _ in range(3)]
    assert drops == [False, False, True]
    assert adaptive.select_tier(db_session, uid, drop.id)["tier"] == "E"

    # The minimum is a setting; the accuracy thresholds are untouched.
    monkeypatch.setattr("app.config.settings.KB_ADAPTIVE_MIN_TIER_ANSWERS", 1)
    quick = _topic(db_session, uid, "Quick")
    for tier in ("E", "M", "H"):
        _questions(db_session, uid, quick, count=3, difficulty=tier)
    assert _answer(db_session, uid, quick, True)["tier_moved"] is True


def test_p6_tier_reason_says_how_many_answers_are_missing(db_session):
    uid = _user(db_session, "reason")
    topic = _topic(db_session, uid, "Reason topic")
    for tier in ("E", "M", "H"):
        _questions(db_session, uid, topic, count=3, difficulty=tier)
    _answer(db_session, uid, topic, True)
    reason = adaptive.select_tier(db_session, uid, topic.id)["reason"]
    assert "1 of 3" in reason
