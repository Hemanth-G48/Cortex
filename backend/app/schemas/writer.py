"""Request/response models for the Writer routes (Feature 4a)."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from pydantic import BaseModel, Field

from app.services.writer import MAX_CONTENT, MAX_INSTRUCTIONS, MAX_TITLE


class WriterDraftCreate(BaseModel):
    title: str = Field(min_length=1, max_length=MAX_TITLE)
    source_document_ids: list[int] = Field(min_length=1, max_length=10)
    purpose: str = "study_notes"
    length: str = "medium"
    instructions: str | None = Field(default=None, max_length=MAX_INSTRUCTIONS)
    # Idempotency key: repeating the same create returns the first draft.
    client_request_id: str | None = Field(default=None, max_length=100)


class WriterDraftUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=MAX_TITLE)
    content: str | None = Field(default=None, max_length=MAX_CONTENT)
    purpose: str | None = None
    length: str | None = None
    instructions: str | None = Field(default=None, max_length=MAX_INSTRUCTIONS)


class WriterSourceRef(BaseModel):
    id: int
    title: str
    path_rel: str | None = None
    char_count: int | None = None


class WriterDraftSummary(BaseModel):
    id: int
    title: str
    purpose: str
    length: str
    instructions: str | None = None
    ai_generated: bool
    generator: str
    client_request_id: str | None = None
    source_document_ids: list[int] = []
    sources: list[WriterSourceRef] = []
    grounding: dict[str, Any] = {}
    created_at: datetime | None = None
    updated_at: datetime | None = None


class WriterDraftResponse(WriterDraftSummary):
    content: str
    previous_content: str | None = None
