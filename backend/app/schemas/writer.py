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
    # Optional stale-revision guard; omitting it keeps the Feature 4a behavior.
    base_content_hash: str | None = Field(default=None, max_length=64)


class WriterSourceRef(BaseModel):
    id: int
    title: str
    path_rel: str | None = None
    char_count: int | None = None


class WriterDraftSummary(BaseModel):
    id: int
    content_hash: str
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


class WriterHunk(BaseModel):
    id: str
    kind: str
    old_start_line: int
    old_end_line: int
    new_start_line: int
    new_end_line: int
    old_lines: list[str] = []
    new_lines: list[str] = []
    old_text: str
    new_text: str
    context_before: list[str] = []
    context_after: list[str] = []
    removed_citations: list[int] = []
    added_citations: list[int] = []
    removes_elaboration: bool = False
    qualifier_warnings: list[str] = []


class WriterEditRequest(BaseModel):
    instruction: str | None = Field(default=None, max_length=MAX_INSTRUCTIONS)
    preset: str | None = None
    scope: str = "document"
    selection_start: int | None = None
    selection_end: int | None = None
    selected_text: str | None = None
    base_content_hash: str = Field(min_length=1, max_length=64)


class WriterEditProposalResponse(BaseModel):
    id: int | None
    draft_id: int
    status: str
    scope: str
    selection_start: int | None = None
    selection_end: int | None = None
    base_content_hash: str
    proposed_content_hash: str | None = None
    instruction: str | None = None
    preset: str | None = None
    changed: bool
    hunks: list[WriterHunk] = []
    warnings: list[str] = []
    created_at: datetime | None = None


class WriterEditAcceptRequest(BaseModel):
    hunk_ids: list[str] = Field(min_length=1)
    acknowledge_attribution_removal: bool = False


class WriterEditAcceptResponse(BaseModel):
    draft: WriterDraftResponse
    applied_hunk_ids: list[str]
    warnings: list[str] = []
    revision_id: int | None = None


class WriterEditRejectResponse(BaseModel):
    ok: bool
    status: str


class WriterRevisionSummary(BaseModel):
    id: int
    draft_id: int
    origin: str
    content_hash: str
    char_count: int
    proposal_id: int | None = None
    created_at: datetime | None = None


class WriterRevisionDetail(WriterRevisionSummary):
    content: str


class WriterRevisionRestoreRequest(BaseModel):
    base_content_hash: str | None = Field(default=None, max_length=64)
