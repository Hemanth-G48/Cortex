"""DayReview model (Phase 0 daily loop).

One evening review per user per date: a short summary of the day plus the
"next focus" carried into tomorrow's plan.
"""

from sqlalchemy import (
    Column,
    Integer,
    String,
    Date,
    Text,
    Boolean,
    DateTime,
    ForeignKey,
    UniqueConstraint,
    func,
)

from app.database import Base


class DayReview(Base):
    __tablename__ = "day_reviews"
    __table_args__ = (
        UniqueConstraint("user_id", "date", name="uq_day_reviews_user_date"),
    )

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    date = Column(Date, nullable=False, index=True)
    summary = Column(Text, nullable=True, default="")
    next_focus = Column(String(500), nullable=True, default="")
    # Learning journal: what the student noted they learned, and whether
    # they corrected summary/next_focus themselves (an edited row is never
    # overwritten by a later automatic review).
    learned = Column(Text, default="")
    edited = Column(Boolean, default=False)
    ai_used = Column(Boolean, default=False)
    created_at = Column(DateTime, server_default=func.now())
