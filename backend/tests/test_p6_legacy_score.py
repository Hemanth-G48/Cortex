"""P6-10: the legacy mastery score (``GET /api/kb/mastery``, ``topics.mastery_score``) counts only
observed evidence (D13: default applied by the orchestrator, owner not yet decided).

Synthetic users, topics and events only. Self-ratings, study minutes, labs and outcomes never move it,
and inactivity does not decay it (ground rule 3).
"""
from __future__ import annotations

from datetime import datetime, timedelta

from app.models import CurriculumSubject, LearningEvent, Topic, User
from app.services.kb.mastery import _mastery_from_events, log_event, mastery_by_topic


def _user(db, tag: str) -> int:
    user = User(name=tag, username=tag, email=f"{tag}@example.test", password_hash="x", role="student")
    db.add(user)
    db.commit()
    return user.id


def _topic(db, uid: int, name: str) -> Topic:
    subject = db.query(CurriculumSubject).first()
    topic = Topic(
        user_id=uid, subject_id=subject.id, name=name, normalized_name=name.lower(), status="confirmed",
    )
    db.add(topic)
    db.commit()
    return topic


def _legacy(db, uid: int, topic_id: int) -> dict:
    return mastery_by_topic(db, uid, [topic_id])[topic_id]


def test_p6_legacy_score_ignores_study_minutes(db_session):
    """Was 0.60 / `medium` for ten 25-minute sessions (BASELINE section 5)."""
    uid = _user(db_session, "minutes")
    topic = _topic(db_session, uid, "Minutes")
    for _ in range(10):
        log_event(db_session, uid, event_type="session", topic_id=topic.id, value=25.0)
        log_event(db_session, uid, event_type="study", topic_id=topic.id, value=30.0)
    db_session.commit()
    row = _legacy(db_session, uid, topic.id)
    assert row["score"] == 0.0
    assert row["classification"] == "not_assessed"  # XP-F2: gate vocabulary
    assert row["evidence"] == 0
    assert db_session.get(Topic, topic.id).mastery_score == 0.0


def test_p6_legacy_score_ignores_self_rating(db_session):
    """Was 0.70 / `medium` for two self-rated 5/5 revisions."""
    uid = _user(db_session, "ratings")
    topic = _topic(db_session, uid, "Ratings")
    log_event(db_session, uid, event_type="revision", topic_id=topic.id, value=1.0)
    log_event(db_session, uid, event_type="revision", topic_id=topic.id, value=1.0)
    db_session.commit()
    row = _legacy(db_session, uid, topic.id)
    assert row["score"] == 0.0 and row["classification"] == "not_assessed"  # XP-F2: gate vocabulary


def test_p6_legacy_score_ignores_labs_and_outcomes(db_session):
    uid = _user(db_session, "labs")
    topic = _topic(db_session, uid, "Labs")
    for kind in ("lab", "outcome", "mistake", "recall", "doubt"):
        log_event(db_session, uid, event_type=kind, topic_id=topic.id, value=1.0)
    db_session.commit()
    assert _legacy(db_session, uid, topic.id)["score"] == 0.0


def test_p6_legacy_score_activity_next_to_evidence_changes_nothing(db_session):
    uid = _user(db_session, "mixed")
    base = _topic(db_session, uid, "Base")
    noisy = _topic(db_session, uid, "Noisy")
    for topic in (base, noisy):
        log_event(db_session, uid, event_type="quiz", topic_id=topic.id, value=1.0)
        log_event(db_session, uid, event_type="quiz", topic_id=topic.id, value=0.0)
    for _ in range(5):
        log_event(db_session, uid, event_type="study", topic_id=noisy.id, value=60.0)
        log_event(db_session, uid, event_type="revision", topic_id=noisy.id, value=1.0)
    db_session.commit()
    assert _legacy(db_session, uid, noisy.id) == _legacy(db_session, uid, base.id)


def test_p6_legacy_score_counts_verified_practice(db_session):
    """Was 0.30 for two correct and two wrong practice answers alike (practice never counted)."""
    uid = _user(db_session, "practice")
    good = _topic(db_session, uid, "Good")
    bad = _topic(db_session, uid, "Bad")
    for _ in range(2):
        log_event(db_session, uid, event_type="practice", topic_id=good.id, value=1.0)
        log_event(db_session, uid, event_type="practice", topic_id=bad.id, value=0.0)
    db_session.commit()
    good_row, bad_row = _legacy(db_session, uid, good.id), _legacy(db_session, uid, bad.id)
    assert good_row["score"] > 0.5 > bad_row["score"]
    assert good_row["evidence"] == bad_row["evidence"] == 2


def test_p6_legacy_score_grade_counts_at_reduced_weight(db_session):
    """AI-graded results move the score less than a quiz result of the same value (D16, 0.6)."""
    uid = _user(db_session, "grade")
    quiz = _topic(db_session, uid, "Quiz")
    graded = _topic(db_session, uid, "Graded")
    log_event(db_session, uid, event_type="quiz", topic_id=quiz.id, value=1.0)
    log_event(db_session, uid, event_type="grade", topic_id=graded.id, value=1.0)
    db_session.commit()
    assert 0.3 < _legacy(db_session, uid, graded.id)["score"] < _legacy(db_session, uid, quiz.id)["score"]


def test_p6_legacy_score_has_no_idle_decay():
    """Inactivity changes nothing (ground rule 3): the same results score the same at any age."""
    now = datetime.utcnow()

    def results(age_days: int) -> list[LearningEvent]:
        return [
            LearningEvent(event_type="quiz", value=v, created_at=now - timedelta(days=age_days + i))
            for i, v in enumerate((1.0, 1.0, 0.0))
        ]

    assert _mastery_from_events(results(1)) == _mastery_from_events(results(400))
