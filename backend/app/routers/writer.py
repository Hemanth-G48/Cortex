"""Writer routes — draft, read, edit, download and delete writing artifacts.

Feature 4a. Every query is scoped to the owner (``current_user``) exactly like
the rest of the Second Brain routers; a foreign draft or source note is a 404.
"""

from __future__ import annotations

import re

from fastapi import APIRouter, Depends, Response
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import User
from app.schemas.writer import (
    WriterDraftCreate,
    WriterDraftResponse,
    WriterDraftSummary,
    WriterDraftUpdate,
    WriterEditAcceptRequest,
    WriterEditAcceptResponse,
    WriterEditProposalResponse,
    WriterEditRejectResponse,
    WriterEditRequest,
    WriterRevisionDetail,
    WriterRevisionRestoreRequest,
    WriterRevisionSummary,
)
from app.services import writer, writer_edit
from app.services.users import current_user

router = APIRouter(prefix="/api/writer", tags=["writer"])


@router.get("/options")
def writer_options() -> dict:
    """Purpose/length choices and limits, so the UI need not hardcode them."""
    return {
        "purposes": [
            {"key": key, "label": cfg["label"], "description": cfg["description"]}
            for key, cfg in writer.PURPOSES.items()
        ],
        "lengths": [
            {
                "key": key,
                "label": cfg["label"],
                "description": cfg["description"],
                "min_words": cfg["min_words"],
                "max_words": cfg["max_words"],
            }
            for key, cfg in writer.LENGTHS.items()
        ],
        "default_purpose": writer.DEFAULT_PURPOSE,
        "default_length": writer.DEFAULT_LENGTH,
        "max_sources": writer.MAX_SOURCES,
        "max_source_chars": writer.MAX_SOURCE_CHARS,
        "max_instructions": writer.MAX_INSTRUCTIONS,
        "edit_presets": [
            {"key": key, "label": cfg["label"], "description": cfg["description"]}
            for key, cfg in writer_edit.EDIT_PRESETS.items()
        ],
    }


@router.post("/drafts", response_model=WriterDraftResponse, status_code=201)
def create_writer_draft(
    data: WriterDraftCreate,
    response: Response,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    draft, created = writer.create_draft(
        db,
        current_user.id,
        title=data.title,
        source_document_ids=data.source_document_ids,
        purpose=data.purpose,
        length=data.length,
        instructions=data.instructions,
        client_request_id=data.client_request_id,
    )
    if not created:
        # Idempotent replay of the same client request — no new AI call, no row.
        response.status_code = 200
    return writer.draft_payload(draft)


@router.get("/drafts", response_model=list[WriterDraftSummary])
def list_writer_drafts(
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    drafts = writer.list_drafts(db, current_user.id)
    return [writer.draft_payload(draft, include_content=False) for draft in drafts]


@router.get("/drafts/{draft_id}", response_model=WriterDraftResponse)
def get_writer_draft(
    draft_id: int,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    draft = writer.get_draft(db, current_user.id, draft_id)
    return writer.draft_payload(draft)


@router.put("/drafts/{draft_id}", response_model=WriterDraftResponse)
def update_writer_draft(
    draft_id: int,
    data: WriterDraftUpdate,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    draft = writer.update_draft(
        db,
        current_user.id,
        draft_id,
        title=data.title,
        content=data.content,
        purpose=data.purpose,
        length=data.length,
        instructions=data.instructions,
        base_content_hash=data.base_content_hash,
    )
    return writer.draft_payload(draft)


@router.delete("/drafts/{draft_id}")
def delete_writer_draft(
    draft_id: int,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    writer.delete_draft(db, current_user.id, draft_id)
    return {"ok": True}


# ---------------------------------------------------------------------------
# Feature 4b — edit with a diff (selective acceptance + revision history)
# ---------------------------------------------------------------------------


@router.post(
    "/drafts/{draft_id}/edits",
    response_model=WriterEditProposalResponse,
    status_code=201,
)
def create_writer_edit(
    draft_id: int,
    data: WriterEditRequest,
    response: Response,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    proposal, payload = writer_edit.create_edit_proposal(
        db,
        current_user.id,
        draft_id,
        instruction=data.instruction,
        preset=data.preset,
        scope=data.scope,
        selection_start=data.selection_start,
        selection_end=data.selection_end,
        selected_text=data.selected_text,
        base_content_hash=data.base_content_hash,
    )
    if proposal is None:
        # AI proposed no changes: 200 with id=null, no proposal row.
        response.status_code = 200
    return payload


@router.get(
    "/drafts/{draft_id}/edits/{proposal_id}",
    response_model=WriterEditProposalResponse,
)
def get_writer_edit(
    draft_id: int,
    proposal_id: int,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    proposal = writer_edit.get_edit_proposal(db, current_user.id, draft_id, proposal_id)
    return writer_edit.proposal_payload(proposal)


@router.post(
    "/drafts/{draft_id}/edits/{proposal_id}/accept",
    response_model=WriterEditAcceptResponse,
)
def accept_writer_edit(
    draft_id: int,
    proposal_id: int,
    data: WriterEditAcceptRequest,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    draft, applied_ids, warnings, revision_id = writer_edit.accept_edit_proposal(
        db,
        current_user.id,
        draft_id,
        proposal_id,
        hunk_ids=data.hunk_ids,
        acknowledge_attribution_removal=data.acknowledge_attribution_removal,
    )
    return {
        "draft": writer.draft_payload(draft),
        "applied_hunk_ids": applied_ids,
        "warnings": warnings,
        "revision_id": revision_id,
    }


@router.post(
    "/drafts/{draft_id}/edits/{proposal_id}/reject",
    response_model=WriterEditRejectResponse,
)
def reject_writer_edit(
    draft_id: int,
    proposal_id: int,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    return writer_edit.reject_edit_proposal(db, current_user.id, draft_id, proposal_id)


@router.get(
    "/drafts/{draft_id}/revisions", response_model=list[WriterRevisionSummary]
)
def list_writer_revisions(
    draft_id: int,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    return writer_edit.list_revisions(db, current_user.id, draft_id)


@router.get(
    "/drafts/{draft_id}/revisions/{revision_id}",
    response_model=WriterRevisionDetail,
)
def get_writer_revision(
    draft_id: int,
    revision_id: int,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    return writer_edit.get_revision_payload(db, current_user.id, draft_id, revision_id)


@router.post(
    "/drafts/{draft_id}/revisions/{revision_id}/restore",
    response_model=WriterDraftResponse,
)
def restore_writer_revision(
    draft_id: int,
    revision_id: int,
    data: WriterRevisionRestoreRequest | None = None,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    draft = writer_edit.restore_revision(
        db,
        current_user.id,
        draft_id,
        revision_id,
        base_content_hash=data.base_content_hash if data is not None else None,
    )
    return writer.draft_payload(draft)


def _safe_filename(title: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._ -]+", "_", (title or "").strip()).strip(" ._")
    return (cleaned or "draft")[:80]


@router.get("/drafts/{draft_id}/download")
def download_writer_draft(
    draft_id: int,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    draft = writer.get_draft(db, current_user.id, draft_id)
    body = writer.markdown_export(draft)
    filename = f"{_safe_filename(draft.title)}.md"
    return Response(
        content=body,
        media_type="text/markdown; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )
