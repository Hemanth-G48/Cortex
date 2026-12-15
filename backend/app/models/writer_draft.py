"""WriterDraft model — a writing artifact drafted from Second Brain notes.

Feature 4a. A draft stores the finished Markdown plus the exact source notes it
was generated from (ids and a snapshot of their titles at generation time) so
the sources stay visible after a note is renamed or deleted. Source notes are
never modified: the writer only reads them.

``previous_content`` is written now (not in 4b) so the later diff editor can
offer a one-step undo without a schema migration.
"""

from __future__ import annotations

from sqlalchemy import Boolean, Column, DateTime, ForeignKey, Index, Integer, String, Text, func

from app.database import Base


class WriterDraft(Base):
    __tablename__ = "writer_drafts"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    title = Column(String(300), nullable=False)
    # Key into services.writer.PURPOSES (study_notes, summary, report, ...).
    purpose = Column(String(40), nullable=False, default="study_notes")
    # short | medium | long — changes the generation instructions only.
    length = Column(String(20), nullable=False, default="medium")
    instructions = Column(Text, nullable=True)
    content = Column(Text, nullable=False, default="")
    # The content before the most recent edit (one-step undo for 4b).
    previous_content = Column(Text, nullable=True)
    # JSON list[int] of the selected KbDocument ids (validated on read).
    source_document_ids = Column(Text, nullable=False, default="[]")
    # JSON list[{id, title, path_rel, char_count}] captured at generation time.
    source_snapshot_json = Column(Text, nullable=True)
    # JSON grounding report: cited/uncited/invalid citations + warnings.
    grounding_json = Column(Text, nullable=True)
    ai_generated = Column(Boolean, nullable=False, default=False)
    # ai | fallback (fallback = clearly-labelled plain draft, not AI).
    generator = Column(String(20), nullable=False, default="fallback")
    # Client-supplied idempotency key: a retried create returns the first draft.
    client_request_id = Column(String(100), nullable=True)
    created_at = Column(DateTime, server_default=func.now())
    updated_at = Column(DateTime, nullable=True)

    __table_args__ = (
        # NULL request ids stay distinct in SQLite, so drafts created without
        # an idempotency key never collide.
        Index("uq_writer_drafts_user_request", "user_id", "client_request_id", unique=True),
    )
