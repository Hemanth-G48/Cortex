"""WriterDraftRevision model — append-only history of draft content.

Feature 4b. Every content state is snapshotted before it is replaced (and the
initial content on creation) so an accepted AI edit or manual change never
destroys the original. The latest identical content hash is deduplicated.
"""

from __future__ import annotations

from sqlalchemy import Column, DateTime, ForeignKey, Index, Integer, String, Text, func

from app.database import Base


class WriterDraftRevision(Base):
    __tablename__ = "writer_draft_revisions"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    draft_id = Column(Integer, ForeignKey("writer_drafts.id"), nullable=False, index=True)
    content = Column(Text, nullable=False, default="")
    content_hash = Column(String(64), nullable=False)
    # initial | manual_edit | accepted_edit | restore
    origin = Column(String(20), nullable=False)
    proposal_id = Column(Integer, nullable=True)
    created_at = Column(DateTime, server_default=func.now())

    __table_args__ = (
        Index("ix_writer_draft_revisions_user_draft", "user_id", "draft_id"),
    )
