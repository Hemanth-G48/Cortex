"""TopicConceptLink: stable topic <-> concept relation (Phase 6, P6-04).

``provenance`` says how the link was made:
  ``name_match``  exact name suggestion from the backfill. Stored for the user to see; never scored.
  ``manual``      the user confirmed it (scored).
  ``ai``          a validated proposal (scored). No Phase 6 code writes it yet.
"""

from __future__ import annotations

from sqlalchemy import Column, DateTime, Float, ForeignKey, Integer, String, UniqueConstraint, func

from app.database import Base

LINK_PROVENANCE = ("name_match", "manual", "ai")


class TopicConceptLink(Base):
    __tablename__ = "topic_concept_links"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    topic_id = Column(Integer, ForeignKey("topics.id"), nullable=False, index=True)
    concept_id = Column(Integer, ForeignKey("kb_concepts.id"), nullable=False, index=True)
    provenance = Column(String(16), nullable=False)
    confidence = Column(Float, nullable=True)
    created_at = Column(DateTime, server_default=func.now())

    __table_args__ = (
        UniqueConstraint("user_id", "topic_id", "concept_id", name="uq_topic_concept_link"),
    )
