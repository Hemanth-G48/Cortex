"""IntelState model — keyed Phase 8 state (P8-02/03/04/07).

One row per (user, kind, item_key). It holds what must survive a reload and be
looked up by key: recommendation and risk dismissals, deadline corrections,
planner proposals and pending preference inferences. ``fingerprint`` is the
hash of the evidence the row was written against, so a changed evidence set
can bring an item back. ``reevaluate_after`` is the time-based reappearance
condition. ``ai_logs`` is append-only and ``notifications`` is not state, so
neither fits this role.
"""

from sqlalchemy import Column, DateTime, ForeignKey, Integer, String, Text, UniqueConstraint, func

from app.database import Base


class IntelState(Base):
    __tablename__ = "intel_states"
    __table_args__ = (
        UniqueConstraint("user_id", "kind", "item_key", name="uq_intel_states_user_kind_key"),
    )

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    # recommendation | risk | plan_proposal | preference_inference
    kind = Column(String(40), nullable=False)
    item_key = Column(String(200), nullable=False)
    # active | dismissed | corrected | pending | accepted | rejected | applied
    status = Column(String(20), nullable=False, default="active")
    fingerprint = Column(String(64), nullable=True)
    payload_json = Column(Text, nullable=True)
    reevaluate_after = Column(DateTime, nullable=True)
    created_at = Column(DateTime, server_default=func.now())
    updated_at = Column(DateTime, nullable=True)
