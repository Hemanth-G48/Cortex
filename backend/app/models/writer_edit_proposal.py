"""WriterEditProposal model — one AI-proposed edit with a server-computed diff.

Feature 4b. The AI only returns proposed replacement text for the selected
scope; the server stores the exact base/proposed scope text and the computed
hunk list (``hunks_json``) and assembles any accepted subset from those stored
lines without ever calling the model again.
"""

from __future__ import annotations

from sqlalchemy import Column, DateTime, ForeignKey, Index, Integer, String, Text, func

from app.database import Base


class WriterEditProposal(Base):
    __tablename__ = "writer_edit_proposals"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    draft_id = Column(Integer, ForeignKey("writer_drafts.id"), nullable=False, index=True)
    instruction = Column(Text, nullable=True)
    preset = Column(String(40), nullable=True)
    # document | selection
    scope = Column(String(20), nullable=False, default="document")
    selection_start = Column(Integer, nullable=True)
    selection_end = Column(Integer, nullable=True)
    # sha256 hex of the draft content the proposal was computed against.
    base_content_hash = Column(String(64), nullable=False)
    proposed_content_hash = Column(String(64), nullable=True)
    # Exact scope text before/after the edit; hunks are recomputed from these on
    # accept so the stored diff can never be trusted blindly.
    base_scope_text = Column(Text, nullable=False, default="")
    proposed_scope_text = Column(Text, nullable=False, default="")
    hunks_json = Column(Text, nullable=False, default="[]")
    warnings_json = Column(Text, nullable=True, default="[]")
    # pending | accepted | rejected
    status = Column(String(20), nullable=False, default="pending")
    accepted_hunk_ids_json = Column(Text, nullable=True)
    applied_content_hash = Column(String(64), nullable=True)
    created_at = Column(DateTime, server_default=func.now())
    updated_at = Column(DateTime, nullable=True)

    __table_args__ = (
        Index("ix_writer_edit_proposals_user_draft", "user_id", "draft_id"),
    )
