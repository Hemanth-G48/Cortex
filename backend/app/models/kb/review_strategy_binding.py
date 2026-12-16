"""ReviewStrategyBinding — a review strategy chosen for one subject or one topic (GAP-02).

Resolution is topic -> subject -> the default preset. A binding changes the
desired retention and max-interval scale of the FSRS scheduler for future
reviews; each ``RevisionSchedule`` keeps a snapshot of the strategy it was last
reviewed under. No second scheduler is introduced.
"""

from __future__ import annotations

from sqlalchemy import Column, DateTime, Float, ForeignKey, Integer, String, UniqueConstraint, func

from app.database import Base


class ReviewStrategyBinding(Base):
    __tablename__ = "review_strategy_bindings"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    # subject -> curriculum subject id; topic -> topics.id
    scope = Column(String(10), nullable=False)
    scope_id = Column(Integer, nullable=False)
    preset = Column(String(40), nullable=False)
    desired_retention = Column(Float, nullable=False, default=0.9)
    interval_scale = Column(Float, nullable=False, default=1.0)
    created_at = Column(DateTime, server_default=func.now())
    updated_at = Column(DateTime, server_default=func.now(), onupdate=func.now())

    __table_args__ = (
        UniqueConstraint("user_id", "scope", "scope_id", name="uq_review_strategy_binding_scope"),
    )
