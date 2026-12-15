"""Feature 5 — web page clipping routes.

``POST /api/kb/clips/preview`` validates, safely fetches and extracts a page
without storing anything. ``POST /api/kb/clips/confirm`` saves the previewed
content as a source document and hands it to the existing ingest pipeline.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import KbChunk, KbDocument, User
from app.schemas.kb import (
    KbClipConfirmRequest,
    KbClipConfirmResponse,
    KbClipPreviewRequest,
    KbClipPreviewResponse,
    KbDocumentResponse,
)
from app.services.kb import web_clip
from app.services.kb.web_clip import ClipError
from app.services.users import current_user

router = APIRouter(prefix="/api/kb", tags=["kb-clip"])


def _doc_response(db: Session, doc: KbDocument) -> KbDocumentResponse:
    resp = KbDocumentResponse.model_validate(doc)
    resp.chunk_count = (
        db.query(func.count(KbChunk.id))
        .filter(KbChunk.document_id == doc.id, KbChunk.user_id == doc.user_id)
        .scalar()
        or 0
    )
    return resp


@router.post("/clips/preview", response_model=KbClipPreviewResponse)
def preview_clip(
    body: KbClipPreviewRequest,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    """Validate, fetch and extract a URL; nothing is stored."""
    try:
        preview = web_clip.preview_clip(db, current_user.id, body.url)
    except ClipError as exc:
        raise HTTPException(exc.status_code, exc.message) from None
    return KbClipPreviewResponse(**preview)


@router.post("/clips/confirm", response_model=KbClipConfirmResponse)
def confirm_clip(
    body: KbClipConfirmRequest,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    """Save the previewed content and run the existing ingest pipeline."""
    try:
        result = web_clip.confirm_clip(db, current_user.id, body.model_dump())
    except ClipError as exc:
        raise HTTPException(exc.status_code, exc.message) from None
    doc = result.get("document")
    return KbClipConfirmResponse(
        document=_doc_response(db, doc) if doc is not None else None,
        deduped=bool(result.get("deduped")),
        duplicate_of_id=result.get("duplicate_of_id"),
        duplicate_reason=result.get("duplicate_reason"),
        warnings=list(result.get("warnings") or []),
    )
