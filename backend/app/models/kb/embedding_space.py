"""KbEmbeddingSpace — the registry of embedding spaces (Second Brain Phase 3).

One row per embedding model a user's vectors have been built with. Exactly one
row per user is ``active``: normal retrieval and ingestion use that space and
no other. A migration builds a second space beside it (``building``), which is
validated (``ready``) and then swapped in; the previous one becomes
``retired`` and keeps its vectors until it is purged on explicit request.

``space_key`` is ``provider:model:dim`` and is what ``kb_embeddings.space``
holds for the vectors of this space.
"""

from __future__ import annotations

from sqlalchemy import Column, DateTime, ForeignKey, Index, Integer, String, Text, func, text

from app.database import Base

# active   — the one space retrieval and ingestion use
# building — a migration target; vectors are being generated beside the active space
# ready    — a complete candidate that passed validation and may be activated
# failed   — a candidate whose migration failed or was cancelled; resumable
# retired  — a previous active space; vectors kept for rollback until purged
# purged   — a retired or failed space whose vectors were deleted on request
STATUSES = ("active", "building", "ready", "failed", "retired", "purged")
CANDIDATE_STATUSES = ("building", "ready", "failed")


class KbEmbeddingSpace(Base):
    __tablename__ = "kb_embedding_spaces"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    space_key = Column(String(200), nullable=False)
    provider = Column(String(40), nullable=False)
    model = Column(String(150), nullable=False)
    dim = Column(Integer, nullable=False)
    status = Column(String(20), nullable=False, default="building", index=True)
    created_at = Column(DateTime, server_default=func.now())
    activated_at = Column(DateTime, nullable=True)
    retired_at = Column(DateTime, nullable=True)
    purged_at = Column(DateTime, nullable=True)
    # Counts as of the last migration pass, validation or purge.
    document_count = Column(Integer, default=0)
    vector_count = Column(Integer, default=0)
    # The ``kb_jobs`` row of the migration that builds (or built) this space.
    job_id = Column(Integer, nullable=True)
    last_error = Column(Text, nullable=True)
    # Result of the last validation, kept so it can be inspected later.
    validation_json = Column(Text, nullable=True)
    validated_at = Column(DateTime, nullable=True)
    # On the active space: the space it replaced, which rollback returns to.
    previous_space_id = Column(Integer, nullable=True)

    __table_args__ = (
        Index("uq_kb_embedding_spaces_user_key", "user_id", "space_key", unique=True),
        # The database itself guarantees a single active space per user.
        Index(
            "uq_kb_embedding_spaces_one_active",
            "user_id",
            unique=True,
            sqlite_where=text("status = 'active'"),
        ),
    )
