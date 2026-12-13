"""Phase 0 daily-loop endpoints: POST /api/day/plan and /api/day/review."""

from __future__ import annotations

from datetime import date

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import User
from app.services.day_plan import plan_day, review_day
from app.services.users import current_user

router = APIRouter(prefix="/api/day", tags=["day"])


@router.post("/plan")
def post_plan(
    day: date | None = Query(default=None, alias="date"),
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict:
    """Plan ``day`` (default today): gather candidates, place blocks."""
    return plan_day(db, current_user.id, day)


@router.post("/review")
def post_review(
    day: date | None = Query(default=None, alias="date"),
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict:
    """Review ``day`` (default today): summary + next focus, one row per date."""
    return review_day(db, current_user.id, day)
