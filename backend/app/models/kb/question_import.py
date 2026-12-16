"""Bulk question import batches (GAP-05).

One row per committed import. ``(user_id, client_request_id)`` makes a retried commit replay
its stored result instead of inserting questions twice.
"""

from __future__ import annotations

from sqlalchemy import Column, DateTime, ForeignKey, Integer, String, Text, UniqueConstraint, func

from app.database import Base


class QuestionImportBatch(Base):
    __tablename__ = "question_import_batches"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    topic_id = Column(Integer, ForeignKey("topics.id"), nullable=False, index=True)
    client_request_id = Column(String(64), nullable=False)
    filename = Column(String(255), nullable=True)
    created_count = Column(Integer, nullable=False, default=0)
    skipped_count = Column(Integer, nullable=False, default=0)
    error_count = Column(Integer, nullable=False, default=0)
    result_json = Column(Text, nullable=True)
    created_at = Column(DateTime, server_default=func.now())

    __table_args__ = (
        UniqueConstraint("user_id", "client_request_id", name="uq_question_import_user_request"),
    )
