"""Idea 97 / P8-02 — recommendation engine router.

- ``GET /api/kb/recommendations`` — the one ranked list with explainable reasons (phrase 65).
- ``POST /api/kb/recommendations/{item_id}/feedback`` — accept/skip logged (phrase 66); skip dismisses,
  accept records acceptance.
- ``POST /api/kb/recommendations/{item_id}/dismiss`` and ``/restore`` — persistent dismissal (report 2.3).
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import User
from app.services.kb import recommendations as rec_service
from app.services.users import current_user

router = APIRouter(prefix="/api/kb", tags=["kb-recommendations"])


@router.get("/recommendations")
def list_recommendations(
    limit: int = Query(default=5, ge=1, le=30),
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    return rec_service.list_recommendations(db, current_user.id, limit=limit, commit_impressions=True)


@router.get("/recommendations/dismissed")
def list_dismissed_recommendations(
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    items = rec_service.dismissed(db, current_user.id)
    return {"items": items, "total": len(items)}


class RecommendationFeedbackRequest(BaseModel):
    action: str = Field(pattern="^(accept|skip)$")


@router.post("/recommendations/{item_id}/feedback")
def recommendation_feedback(
    item_id: str,
    body: RecommendationFeedbackRequest,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    try:
        result = rec_service.record_feedback(
            db, current_user.id, item_id, body.action
        )
    except ValueError as e:
        raise HTTPException(400, str(e))
    db.commit()
    return result


@router.post("/recommendations/{item_id}/dismiss")
def dismiss_recommendation(
    item_id: str,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    try:
        result = rec_service.dismiss(db, current_user.id, item_id)
    except LookupError:
        raise HTTPException(404, "not a current recommendation")
    db.commit()
    return result


@router.post("/recommendations/{item_id}/restore")
def restore_recommendation(
    item_id: str,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    result = rec_service.restore(db, current_user.id, item_id)
    db.commit()
    return result
