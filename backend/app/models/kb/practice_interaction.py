"""PracticeInteraction — one served practice question and its single graded answer.

GAP-03 (minimal): a practice session creates a ``pending`` row that owns the
question it served. The answer endpoint claims the row once (pending ->
answered) and logs mastery exactly once. Older pending rows for the same topic
become ``superseded`` when a new session starts, so a stale interaction cannot
be graded later.
"""

from __future__ import annotations

from sqlalchemy import Boolean, Column, DateTime, ForeignKey, Integer, String, Text, func

from app.database import Base


class PracticeInteraction(Base):
    __tablename__ = "practice_interactions"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    question_id = Column(Integer, ForeignKey("practice_questions.id"), nullable=False, index=True)
    topic_id = Column(Integer, ForeignKey("topics.id"), nullable=False, index=True)
    # Difficulty tier the question was served at (E | M | H).
    tier = Column(String(1), nullable=True)
    # pending | answered | superseded
    status = Column(String(12), nullable=False, default="pending", index=True)
    submitted_answer = Column(Text, nullable=True)
    is_correct = Column(Boolean, nullable=True)
    # deterministic | judge — which grader produced the verdict.
    verdict_source = Column(String(20), nullable=True)
    feedback = Column(Text, nullable=True)
    # Client-supplied key; a retry with the same key replays ``result_json``.
    idempotency_key = Column(String(64), nullable=True)
    # Full response returned on the answer call (replayed on idempotent retry).
    result_json = Column(Text, nullable=True)
    created_at = Column(DateTime, server_default=func.now())
    answered_at = Column(DateTime, nullable=True)
