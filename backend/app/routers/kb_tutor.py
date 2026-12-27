"""Phase 7 — AI Tutor router (Ideas 61–62, GAP-08).

- ``POST /api/kb/tutor/chat`` — RAG-grounded, cited answers (Idea 61); ``mode`` is ``chat`` or ``solve``.
- ``POST /api/kb/tutor/chat/stream`` — the same turn as server-sent events: ``sources``, ``token``s, ``done``.
- ``POST /api/kb/tutor/doubt`` — gap-first doubt resolution (Idea 62).
- ``GET /api/kb/tutor/sessions`` and ``GET /api/kb/tutor/sessions/{id}`` — list and reopen transcripts.
- ``POST /api/kb/tutor/sessions/{id}/journal`` — save one session to the Learning Journal (one entry per session).

All are user-scoped and budget-capped; deterministic fallbacks work with ``AI_ENABLED=false``.
"""

from __future__ import annotations

import json
import logging
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import TutorMessage, TutorSession, User
from app.services.kb import KbService
from app.services.kb import tutor as tutor_service
from app.services.kb import tutor_journal
from app.services.users import current_user

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/kb", tags=["kb-tutor"])


class TutorChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=4000)
    session_id: int | None = None
    # GAP-08: "solve" runs the bounded plan/step/replan loop and returns its steps.
    # W4-1: "hint" guides without the full answer; "check" ends with one understanding question.
    mode: Literal["chat", "solve", "hint", "check"] = "chat"
    # W5-3: optional note scope; retrieval then uses only that owned document.
    document_id: int | None = None


@router.post("/tutor/chat")
def tutor_chat(
    body: TutorChatRequest,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    result = tutor_service.tutor_chat(
        db, current_user.id, body.message, body.session_id, mode=body.mode, document_id=body.document_id,
    )
    db.commit()
    return result


def _sse(event: str, payload: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"


def _stream_events(body: TutorChatRequest, db: Session, user_id: int):
    failed = False
    try:
        for event, payload in tutor_service.tutor_chat_events(
            db, user_id, body.message, body.session_id, mode=body.mode, document_id=body.document_id,
        ):
            if event == "error":
                failed = True
            yield _sse(event, payload)
    except Exception:  # noqa: BLE001 — any failure ends the stream with an error event, never a half-saved turn
        logger.exception("Tutor stream failed")
        failed = True
        yield _sse("error", {"message": "The tutor could not finish this reply."})
    if failed:
        db.rollback()
    else:
        db.commit()


@router.post("/tutor/chat/stream")
def tutor_chat_stream(
    body: TutorChatRequest,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> StreamingResponse:
    # Check an existing session before the stream starts, so an unknown id is a 404, not an error event.
    if body.session_id is not None:
        tutor_service.get_or_create_session(db, current_user.id, body.session_id)
    tutor_service.require_document(db, current_user.id, body.document_id)
    return StreamingResponse(
        _stream_events(body, db, current_user.id),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


class TutorDoubtRequest(BaseModel):
    question: str = Field(min_length=1, max_length=4000)
    step_where_stuck: str | None = Field(default=None, max_length=2000)
    # W1-7 / H8: continue an existing tutor thread and optionally attribute
    # the doubt to an owned topic explicitly.
    session_id: int | None = None
    topic_id: int | None = None


@router.post("/tutor/doubt")
def tutor_doubt(
    body: TutorDoubtRequest,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    result = tutor_service.tutor_doubt(
        db,
        current_user.id,
        body.question,
        body.step_where_stuck,
        session_id=body.session_id,
        topic_id=body.topic_id,
    )
    db.commit()
    return result


@router.get("/tutor/sessions")
def tutor_sessions(
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    rows = (
        db.query(TutorSession)
        .filter(TutorSession.user_id == current_user.id)
        .order_by(TutorSession.id.desc())
        .limit(50)
        .all()
    )
    ids = [s.id for s in rows]
    counts = dict(
        db.query(TutorMessage.session_id, func.count(TutorMessage.id))
        .filter(TutorMessage.user_id == current_user.id, TutorMessage.session_id.in_(ids))
        .group_by(TutorMessage.session_id)
        .all()
    )
    first_ids = [
        mid for _, mid in db.query(TutorMessage.session_id, func.min(TutorMessage.id))
        .filter(TutorMessage.user_id == current_user.id, TutorMessage.role == "user",
                TutorMessage.session_id.in_(ids))
        .group_by(TutorMessage.session_id)
        .all()
    ]
    first_text = dict(
        db.query(TutorMessage.session_id, TutorMessage.content).filter(TutorMessage.id.in_(first_ids)).all()
    ) if first_ids else {}
    return {
        "items": [
            {
                "id": s.id,
                "created_at": s.created_at.isoformat() if s.created_at else None,
                "updated_at": s.updated_at.isoformat() if s.updated_at else None,
                "title": (first_text.get(s.id) or "New conversation")[:80],
                "message_count": counts.get(s.id, 0),
            }
            for s in rows
        ]
    }


@router.get("/tutor/sessions/{session_id}")
def tutor_transcript(
    session_id: int,
    limit: int = Query(default=200, ge=1, le=500),
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    session = db.get(TutorSession, session_id)
    if session is None or session.user_id != current_user.id:
        raise HTTPException(404, "Tutor session not found")
    rows = (
        db.query(TutorMessage)
        .filter(TutorMessage.session_id == session_id, TutorMessage.user_id == current_user.id)
        .order_by(TutorMessage.id.desc())
        .limit(limit)
        .all()
    )
    rows.reverse()
    return {
        "session": {
            "id": session.id,
            "created_at": session.created_at.isoformat() if session.created_at else None,
            "updated_at": session.updated_at.isoformat() if session.updated_at else None,
        },
        "items": [
            {
                "id": m.id,
                "role": m.role,
                "content": m.content,
                "sources": KbService.json_loads(m.sources) or [],
                "mode": m.mode or "chat",
                "steps": (KbService.json_loads(m.state_json) or {}).get("steps") if m.state_json else None,
                "created_at": m.created_at.isoformat() if m.created_at else None,
            }
            for m in rows
        ],
    }


@router.post("/tutor/sessions/{session_id}/journal")
def save_tutor_session_to_journal(
    session_id: int,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    """F1: create or refresh the one Learning Journal entry for this Tutor session."""
    entry, created = tutor_journal.save_session_to_journal(db, current_user.id, session_id)
    db.commit()
    return {
        "id": entry.id,
        "date": entry.date.isoformat(),
        "content": entry.content,
        "mood": entry.mood,
        "tags": entry.tags,
        "user_id": entry.user_id,
        "created": created,
    }


@router.delete("/tutor/sessions/{session_id}")
def delete_tutor_session(
    session_id: int,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    """W5-2: clear one of the caller's Tutor sessions and its messages. Learning events are kept (D9)."""
    session = db.get(TutorSession, session_id)
    if session is None or session.user_id != current_user.id:
        raise HTTPException(404, "Tutor session not found")
    db.query(TutorMessage).filter(
        TutorMessage.session_id == session_id, TutorMessage.user_id == current_user.id,
    ).delete(synchronize_session=False)
    db.delete(session)
    db.commit()
    return {"deleted": True}
