"""Read-only learner-state facade (Phase 6, P6-08).

A thin read path over the existing services: the gate from ``mastery`` (``topic_gate`` and
``gates_for_topics``), the schedule from ``revision.revision_state``, and the last successful review
from ``learning_events``. It computes no mastery itself and writes nothing.

``state`` (the six-state label), ``confidence`` and ``method`` come from the gate (P6-09). ``reason`` is
the gate's sentence; ``state_reason`` explains the state.
``retention`` (P6-16) is FSRS retrievability shown beside the state. It is None without a review history and
never changes the state: no time-based decay of mastery.
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.models import LearningEvent, Topic
from app.services.kb import mastery as mastery_service
from app.services.kb import revision as revision_service

# A review is successful at grade >= 3, the same threshold as the repetitions rule in apply_review.
# Revision events store grade / 5, so the stored threshold is 0.6 (small epsilon for float rounding).
SUCCESSFUL_REVIEW_VALUE = 3 / 5.0 - 1e-9


def _last_successful_review(db: Session, user_id: int, topic_id: int) -> str | None:
    last = (
        db.query(func.max(LearningEvent.created_at))
        .filter(
            LearningEvent.user_id == user_id,
            LearningEvent.topic_id == topic_id,
            LearningEvent.event_type == "revision",
            LearningEvent.value >= SUCCESSFUL_REVIEW_VALUE,
        )
        .scalar()
    )
    return last.isoformat() if last else None


def _payload(db: Session, user_id: int, topic: Topic, gate: dict, now: datetime | None = None) -> dict:
    schedule = revision_service.revision_state(db, user_id, topic.id, now=now)
    return {
        "topic_id": topic.id,
        "state": gate["state"],
        "stage": gate["stage"],
        "cleared": gate["cleared"],
        "cleared_by": gate["cleared_by"],
        "n_raw": gate["n_raw"],
        "n_days": gate["n_days"],
        "n_items": gate["n_items"],
        "confidence": gate["confidence"],
        "method": gate["method"],
        "last_successful_review": _last_successful_review(db, user_id, topic.id),
        "next_review": schedule["due_date"] if schedule else None,
        "retention": schedule["retention"] if schedule else None,  # P6-16: display only
        "reason": gate["reason"],
        "state_reason": gate["state_reason"],
    }


def topic_state(db: Session, user_id: int, topic_id: int, *, now: datetime | None = None) -> dict | None:
    """Learner state for one topic, or None when the topic is not this user's."""
    topic = db.query(Topic).filter(Topic.id == topic_id, Topic.user_id == user_id).first()
    if topic is None:
        return None
    return _payload(db, user_id, topic, mastery_service.topic_gate(db, user_id, topic), now)


def subject_states(db: Session, user_id: int, subject_id: int, *, now: datetime | None = None) -> list[dict]:
    """Learner state for every topic of one subject, in topic id order."""
    topics = (
        db.query(Topic)
        .filter(Topic.user_id == user_id, Topic.subject_id == subject_id)
        .order_by(Topic.id)
        .all()
    )
    if not topics:
        return []
    gates = mastery_service.gates_for_topics(db, user_id, topics)
    return [_payload(db, user_id, topic, gates[topic.id], now) for topic in topics]
