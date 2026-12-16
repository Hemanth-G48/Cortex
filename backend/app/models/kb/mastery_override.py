"""MasteryOverride — a learner's own override or deferral of one topic's gate (GAP-01).

One row per user and topic. ``override`` declares the objective mastered without
waiting for evidence; ``defer`` postpones it so the next-objective engine skips
it. Overrides are learner decisions, not evidence: they never write
``LearningEvent`` rows and never change the observed-evidence score.
"""

from __future__ import annotations

from sqlalchemy import Column, Date, DateTime, ForeignKey, Integer, String, UniqueConstraint, func

from app.database import Base


class MasteryOverride(Base):
    __tablename__ = "mastery_overrides"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    topic_id = Column(Integer, ForeignKey("topics.id"), nullable=False, index=True)
    # master | defer (see services/kb/mastery_policy.OVERRIDE_ACTIONS); reopen deletes the row.
    action = Column(String(10), nullable=False)
    reason = Column(String(500), nullable=False, default="")
    # Deferral end date; NULL means until reopened.
    defer_until = Column(Date, nullable=True)
    created_at = Column(DateTime, server_default=func.now())
    updated_at = Column(DateTime, server_default=func.now(), onupdate=func.now())

    __table_args__ = (
        UniqueConstraint("user_id", "topic_id", name="uq_mastery_override_user_topic"),
    )
