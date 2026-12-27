"""Phase 0 daily-loop endpoints: POST /api/day/plan and /api/day/review,
plus the learning-journal reads/edits over the same DayReview rows."""

from __future__ import annotations

from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.services.kb.day_window import local_today
from app.database import get_db
from app.models import DayReview, User
from app.schemas.intel import DayPlanProposal
from app.services.day_plan import (
    _review_payload,
    accept_plan,
    get_proposal,
    plan_day,
    reject_plan,
    review_day,
)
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


@router.post("/plan/propose")
def post_plan_propose(
    day: date | None = Query(default=None, alias="date"),
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict:
    """Propose a plan for ``day``. Writes no schedule row until accepted."""
    return plan_day(db, current_user.id, day, mode="propose")


@router.get("/plan/proposal", response_model=DayPlanProposal | None)
def get_plan_proposal(
    day: date | None = Query(default=None, alias="date"),
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict | None:
    """The stored proposal for ``day`` (any status), or null when none exists."""
    return get_proposal(db, current_user.id, day)


@router.post("/plan/accept")
def post_plan_accept(
    day: date | None = Query(default=None, alias="date"),
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict:
    """Apply the pending proposal. 409 when none is pending or the inputs changed since it was proposed."""
    try:
        return accept_plan(db, current_user.id, day)
    except ValueError as e:
        raise HTTPException(status_code=409, detail=str(e))


@router.post("/plan/reject")
def post_plan_reject(
    day: date | None = Query(default=None, alias="date"),
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict:
    """Drop the pending proposal and keep the schedule as it is. 409 when none is pending."""
    try:
        return reject_plan(db, current_user.id, day)
    except ValueError as e:
        raise HTTPException(status_code=409, detail=str(e))


@router.post("/review")
def post_review(
    day: date | None = Query(default=None, alias="date"),
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict:
    """Review ``day`` (default today): summary + next focus, one row per date."""
    return review_day(db, current_user.id, day)


@router.get("/reviews")
def get_reviews(
    limit: int = Query(default=14, ge=1, le=60),
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    """Learning-journal history: the caller's reviews, newest first."""
    rows = (
        db.query(DayReview)
        .filter(DayReview.user_id == current_user.id)
        .order_by(DayReview.date.desc(), DayReview.id.desc())
        .limit(limit)
        .all()
    )
    return [_review_payload(r) for r in rows]


class ReviewUpdate(BaseModel):
    """Owner edit to one day's review (learning journal).

    Sentinel distinction matters: a field omitted from the JSON leaves the
    stored value untouched, while a field sent (even ``""``) replaces it.
    ``edited`` is set only when summary or next_focus is sent — a
    learned-only note must not freeze the row against the evening review.
    """

    summary: str | None = Field(default=None, max_length=800)
    next_focus: str | None = Field(default=None, max_length=400)
    learned: str | None = Field(default=None, max_length=800)


@router.put("/review")
def put_review(
    payload: ReviewUpdate,
    day: date | None = Query(default=None, alias="date"),
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict:
    """Create-or-update ``day``'s review with the owner's corrections."""
    day = day or local_today()
    fields = payload.model_dump(exclude_unset=True)

    row = (
        db.query(DayReview)
        .filter(DayReview.user_id == current_user.id, DayReview.date == day)
        .first()
    )
    if row is None:
        row = DayReview(user_id=current_user.id, date=day)
        db.add(row)

    for field_name, value in fields.items():
        setattr(row, field_name, value)
    if "summary" in fields or "next_focus" in fields:
        row.edited = True

    db.commit()
    db.refresh(row)
    return _review_payload(row)
