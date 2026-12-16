# Copyright 2025 Data Intelligence Lab, The University of Hong Kong
#
# Adapted from DeepTutor deeptutor/services/practice/scheduler.py, licensed
# under the Apache License, Version 2.0 (see services/deeptutor/LICENSE and
# services/deeptutor/NOTICE). Modified for Cortex; changes are described in
# services/deeptutor/NOTICE.

"""Practice mistake queue and spaced review (GAP-05).

Adapted from DeepTutor (Apache-2.0, (c) 2025 Data Intelligence Lab, HKU):
``deeptutor/services/practice/scheduler.py``, the ``schedule`` policy. Modified:
the state is reduced to ease and interval, ``again`` is 10 minutes, ratings are
capped at 365 days, and the function returns ``(ease, interval_days)`` only.
See services/deeptutor/NOTICE.

This module only schedules. Grading stays in ``services/kb/assessment.py``.
"""

from __future__ import annotations

import json
from datetime import datetime, timedelta
from typing import Literal

from fastapi import HTTPException
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import PracticeQuestion, PracticeReviewEvent, PracticeReviewState
from app.services.kb import utcnow
from app.services.kb.questions import question_hash

Rating = Literal["again", "hard", "good", "easy"]
RATINGS = ("again", "hard", "good", "easy")

START_EASE = 2.5
MIN_EASE = 1.3
MAX_EASE = 3.0
MAX_INTERVAL_DAYS = 365.0
AGAIN_DAYS = 10 / 1440  # ten minutes


def schedule_rating(ease: float, interval_days: float, rating: str, review_count: int) -> tuple[float, float]:
    """Return ``(ease, interval_days)`` after one rating. Deterministic; no model calls."""
    if rating == "again":
        return max(MIN_EASE, ease - 0.2), AGAIN_DAYS
    if rating == "hard":
        return max(MIN_EASE, ease - 0.15), min(MAX_INTERVAL_DAYS, round(max(1.0, interval_days * 1.2), 3))
    if rating not in ("good", "easy"):
        raise ValueError(f"Unknown review rating {rating!r}")
    interval = 3.0 if interval_days <= 1 or review_count == 0 else interval_days * ease
    if rating == "easy":
        interval *= 1.3
        ease = min(MAX_EASE, ease + 0.15)
    return ease, min(MAX_INTERVAL_DAYS, round(interval, 3))


# --------------------------------------------------------------------------- #
# Mistake queue (GAP-05). Deterministic: no model calls, ownership checked on every read and write.
# --------------------------------------------------------------------------- #
ACTIVE, RELEASED = "active", "released"
WRONG, REVIEW, RELEASE = "wrong", "review", "release"
APPROVED = "approved"


def _state(db: Session, user_id: int, question_id: int) -> PracticeReviewState | None:
    return (
        db.query(PracticeReviewState)
        .filter(PracticeReviewState.user_id == user_id, PracticeReviewState.question_id == question_id)
        .first()
    )


def _log(db: Session, user_id: int, question_id: int, event_type: str, **fields) -> None:
    db.add(PracticeReviewEvent(user_id=user_id, question_id=question_id, event_type=event_type, **fields))


def enqueue_wrong_answer(db: Session, user_id: int, question_id: int) -> PracticeReviewState:
    """A graded wrong answer: queue the question due now. Keeps the ease and interval, counts the lapse."""
    now = utcnow()
    row = _state(db, user_id, question_id)
    if row is None:
        row = PracticeReviewState(
            user_id=user_id, question_id=question_id, due_at=now,
            ease=START_EASE, interval_days=0.0, review_count=0, lapses=0,
        )
        db.add(row)
    row.status = ACTIVE
    row.due_at = now
    row.lapses = (row.lapses or 0) + 1
    row.updated_at = now
    _log(db, user_id, question_id, WRONG)
    db.flush()
    return row


def release_question(db: Session, user_id: int, question_id: int) -> None:
    """A correct practice answer clears the question from the active queue. History is kept."""
    row = _state(db, user_id, question_id)
    if row is None or row.status == RELEASED:
        return
    row.status = RELEASED
    row.updated_at = utcnow()
    _log(db, user_id, question_id, RELEASE)
    db.flush()


def enqueue_by_question_text(db: Session, user_id: int, question_text: str) -> bool:
    """Queue the user's approved practice question with this text, if there is one.

    Quiz questions live on the quiz, not in the practice bank, so the only link is the normalised
    question hash. No match means nothing is queued.
    """
    qid = (
        db.query(PracticeQuestion.id)
        .filter(
            PracticeQuestion.user_id == user_id,
            PracticeQuestion.question_hash == question_hash(question_text),
            PracticeQuestion.status == APPROVED,
        )
        .scalar()
    )
    if qid is None:
        return False
    enqueue_wrong_answer(db, user_id, qid)
    return True


def record_graded(db: Session, user_id: int, question_id: int, correct: bool) -> None:
    """Called once per graded practice answer (assessment.grade_interaction)."""
    if correct:
        release_question(db, user_id, question_id)
    else:
        enqueue_wrong_answer(db, user_id, question_id)


def _due_query(db: Session, user_id: int, topic_id: int | None = None):
    query = (
        db.query(PracticeReviewState, PracticeQuestion)
        .join(PracticeQuestion, PracticeQuestion.id == PracticeReviewState.question_id)
        .filter(
            PracticeReviewState.user_id == user_id,
            PracticeReviewState.status != RELEASED,
            PracticeReviewState.due_at <= utcnow(),
            PracticeQuestion.status == APPROVED,
        )
    )
    if topic_id is not None:
        query = query.filter(PracticeQuestion.topic_id == topic_id)
    return query.order_by(
        PracticeReviewState.due_at.asc(), PracticeReviewState.lapses.desc(), PracticeReviewState.id.asc()
    )


def due_items(db: Session, user_id: int, *, topic_id: int | None = None, limit: int = 20) -> list[tuple]:
    """Due queue rows as (state, question) pairs, most overdue first."""
    return _due_query(db, user_id, topic_id).limit(limit).all()


def next_due_question(db: Session, user_id: int, topic_id: int) -> PracticeQuestion | None:
    """The question a practice session should serve first, if any review is due for the topic."""
    row = _due_query(db, user_id, topic_id).first()
    return row[1] if row else None


def state_payload(row: PracticeReviewState, rating: str | None = None) -> dict:
    return {
        "question_id": row.question_id,
        "rating": rating,
        "status": row.status,
        "due_at": row.due_at.isoformat() if row.due_at else None,
        "interval_days": row.interval_days,
        "ease": row.ease,
        "review_count": row.review_count,
        "lapses": row.lapses,
    }


def _replay(db: Session, user_id: int, request_id: str, question_id: int) -> dict | None:
    prior = (
        db.query(PracticeReviewEvent)
        .filter(PracticeReviewEvent.user_id == user_id, PracticeReviewEvent.request_id == request_id)
        .first()
    )
    if prior is None:
        return None
    if prior.question_id != question_id:
        raise HTTPException(409, "This request id was already used for another question.")
    return json.loads(prior.result_json or "{}")


def apply_review(db: Session, user_id: int, question_id: int, rating: str, request_id: str) -> dict:
    """Apply one SM-2 rating once. A repeated request_id replays the stored result."""
    if rating not in RATINGS:
        raise ValueError(f"Unknown review rating {rating!r}")
    replay = _replay(db, user_id, request_id, question_id)
    if replay is not None:
        return replay
    row = _state(db, user_id, question_id)
    if row is None or row.status == RELEASED:
        raise HTTPException(404, "This question is not in your review queue.")

    now = utcnow()
    ease, interval = schedule_rating(row.ease or START_EASE, row.interval_days or 0.0, rating, row.review_count or 0)
    row.ease = ease
    row.interval_days = interval
    # again stays in the queue now; its short interval only sets the spacing after that
    row.due_at = now if rating == "again" else now + timedelta(days=interval)
    row.review_count = (row.review_count or 0) + 1
    row.last_reviewed_at = now
    row.updated_at = now
    payload = state_payload(row, rating)
    _log(
        db, user_id, question_id, REVIEW, rating=rating, request_id=request_id,
        interval_days=interval, ease=ease, result_json=json.dumps(payload),
    )
    try:
        db.flush()
    except IntegrityError:
        # A concurrent request with the same request_id won the race: replay its result.
        db.rollback()
        replay = _replay(db, user_id, request_id, question_id)
        if replay is None:
            raise HTTPException(409, "This review was already recorded.")
        return replay
    return payload


def analytics(db: Session, user_id: int) -> dict:
    now = utcnow()
    states = db.query(PracticeReviewState).filter(PracticeReviewState.user_id == user_id)
    counts = dict.fromkeys(RATINGS, 0)
    rows = (
        db.query(PracticeReviewEvent.rating, func.count(PracticeReviewEvent.id))
        .filter(PracticeReviewEvent.user_id == user_id, PracticeReviewEvent.event_type == REVIEW)
        .group_by(PracticeReviewEvent.rating)
        .all()
    )
    for rating, n in rows:
        if rating in counts:
            counts[rating] = n
    return {
        "active": states.filter(PracticeReviewState.status != RELEASED).count(),
        "due": states.filter(PracticeReviewState.status != RELEASED, PracticeReviewState.due_at <= now).count(),
        "released": states.filter(PracticeReviewState.status == RELEASED).count(),
        "reviews": sum(counts.values()),
        "by_rating": counts,
    }
