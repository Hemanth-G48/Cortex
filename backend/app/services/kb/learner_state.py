"""Read-only learner-state facade (Phase 6, P6-08).

A thin read path over the existing services: the gate from ``mastery`` (``topic_gate`` and
``gates_for_topics``), the schedule from ``revision.revision_state``, and the last successful review
from ``learning_events``. It computes no mastery itself and writes nothing.

``state`` (the six-state label), ``confidence`` and ``method`` come from the gate (P6-09). ``reason`` is
the gate's sentence; ``state_reason`` explains the state.
``retention`` (P6-16) is FSRS retrievability shown beside the state. It is None without a review history and
never changes the state: no time-based decay of mastery.

Batch reads (``subject_states``, ``user_states``) load the gates, last reviews and schedules for all their topics
in a fixed number of queries, not one set per topic. Output is the same as the per-topic path.
"""

from __future__ import annotations

from collections import defaultdict
from datetime import datetime

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.models import LearningEvent, Topic
from app.models.kb.revision_schedule import RevisionSchedule
from app.services.kb import mastery as mastery_service
from app.services.kb import revision as revision_service

# A review is successful at grade >= 3, the same threshold as the repetitions rule in apply_review.
# Revision events store grade / 5, so the stored threshold is 0.6 (small epsilon for float rounding).
SUCCESSFUL_REVIEW_VALUE = 3 / 5.0 - 1e-9


def _last_successful_reviews(db: Session, user_id: int, topic_ids: list[int]) -> dict[int, str]:
    """Last successful review per topic as ISO text, one grouped query. Topics without one are absent."""
    if not topic_ids:
        return {}
    rows = (
        db.query(LearningEvent.topic_id, func.max(LearningEvent.created_at))
        .filter(
            LearningEvent.user_id == user_id,
            LearningEvent.topic_id.in_(topic_ids),
            LearningEvent.event_type == "revision",
            LearningEvent.value >= SUCCESSFUL_REVIEW_VALUE,
        )
        .group_by(LearningEvent.topic_id)
        .all()
    )
    return {topic_id: last.isoformat() for topic_id, last in rows if last}


def _schedules(db: Session, user_id: int, topic_ids: list[int]) -> dict[int, RevisionSchedule]:
    """The user's schedule row per topic, one query. A topic has at most one row (uq_revision_user_topic)."""
    if not topic_ids:
        return {}
    rows = db.query(RevisionSchedule).filter(
        RevisionSchedule.user_id == user_id,
        RevisionSchedule.topic_id.in_(topic_ids),
    ).all()
    return {rs.topic_id: rs for rs in rows}


def _payload(topic: Topic, gate: dict, last_review: str | None, schedule: RevisionSchedule | None,
             now: datetime | None = None) -> dict:
    sched = revision_service.schedule_payload(schedule, now) if schedule is not None else None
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
        "last_successful_review": last_review,
        "next_review": sched["due_date"] if sched else None,
        "retention": sched["retention"] if sched else None,  # P6-16: display only
        "reason": gate["reason"],
        "state_reason": gate["state_reason"],
    }


def _states_for(
    db: Session, user_id: int, topics: list[Topic], now: datetime | None, gates: dict[int, dict] | None = None,
) -> list[dict]:
    """Payloads for ``topics`` in the given order, with one gate load, one review query, one schedule query.

    ``gates`` (topic id -> gate, covering ``topics``) skips the gate load when the caller already has them.
    """
    ids = [t.id for t in topics]
    gates = mastery_service.gates_for_topics(db, user_id, topics) if gates is None else gates
    reviews = _last_successful_reviews(db, user_id, ids)
    schedules = _schedules(db, user_id, ids)
    return [_payload(t, gates[t.id], reviews.get(t.id), schedules.get(t.id), now) for t in topics]


def topic_state(db: Session, user_id: int, topic_id: int, *, now: datetime | None = None) -> dict | None:
    """Learner state for one topic, or None when the topic is not this user's."""
    topic = db.query(Topic).filter(Topic.id == topic_id, Topic.user_id == user_id).first()
    if topic is None:
        return None
    gate = mastery_service.topic_gate(db, user_id, topic)
    reviews = _last_successful_reviews(db, user_id, [topic.id])
    schedules = _schedules(db, user_id, [topic.id])
    return _payload(topic, gate, reviews.get(topic.id), schedules.get(topic.id), now)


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
    return _states_for(db, user_id, topics, now)


def user_states(
    db: Session, user_id: int, *, now: datetime | None = None, gates: dict[int, dict] | None = None,
) -> dict[int, list[dict]]:
    """Learner states for all of the user's topics, grouped by subject id (topic id order within a subject).

    The same payloads ``subject_states`` returns per subject, computed in one pass for every subject. ``gates`` takes
    ``mastery.gates_for_topics`` over all of the user's topics, when the caller already has them.
    """
    topics = db.query(Topic).filter(Topic.user_id == user_id).order_by(Topic.subject_id, Topic.id).all()
    subject_of = {t.id: t.subject_id for t in topics}
    grouped: dict[int, list[dict]] = defaultdict(list)
    for payload in _states_for(db, user_id, topics, now, gates):
        grouped[subject_of[payload["topic_id"]]].append(payload)
    return dict(grouped)
