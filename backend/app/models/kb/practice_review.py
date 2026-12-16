"""Practice mistake queue (GAP-05): spaced review state and an append-only review log.

A wrong graded practice answer upserts a ``PracticeReviewState`` row (due now). A later
correct practice answer releases it. Ratings from the review endpoint move ``due_at`` on
an SM-2 schedule. Events are kept as history and make a repeated ``request_id`` idempotent.
"""

from __future__ import annotations

from sqlalchemy import Column, DateTime, Float, ForeignKey, Integer, String, Text, UniqueConstraint, func

from app.database import Base


class PracticeReviewState(Base):
    __tablename__ = "practice_review_state"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    question_id = Column(Integer, ForeignKey("practice_questions.id"), nullable=False, index=True)
    # active (in the review queue) | released (answered correctly in practice; kept for history).
    status = Column(String(10), nullable=False, default="active", index=True)
    due_at = Column(DateTime, nullable=False, index=True)
    interval_days = Column(Float, nullable=False, default=0.0)
    ease = Column(Float, nullable=False, default=2.5)
    review_count = Column(Integer, nullable=False, default=0)
    lapses = Column(Integer, nullable=False, default=0)
    last_reviewed_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, server_default=func.now())
    updated_at = Column(DateTime, nullable=True)

    __table_args__ = (
        UniqueConstraint("user_id", "question_id", name="uq_practice_review_user_question"),
    )


class PracticeReviewEvent(Base):
    __tablename__ = "practice_review_events"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    question_id = Column(Integer, ForeignKey("practice_questions.id"), nullable=False, index=True)
    # wrong | review | release
    event_type = Column(String(12), nullable=False)
    # again | hard | good | easy for reviews; NULL otherwise.
    rating = Column(String(10), nullable=True)
    # Client idempotency key for reviews (unique per user). NULL for server-side events.
    request_id = Column(String(64), nullable=True)
    interval_days = Column(Float, nullable=True)
    ease = Column(Float, nullable=True)
    # The response replayed on an idempotent retry.
    result_json = Column(Text, nullable=True)
    created_at = Column(DateTime, server_default=func.now())

    __table_args__ = (
        UniqueConstraint("user_id", "request_id", name="uq_practice_review_event_request"),
    )
