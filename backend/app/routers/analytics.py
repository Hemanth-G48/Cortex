"""Study analytics router."""
from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import User
from app.services import analytics
from app.services.users import current_user

router = APIRouter(prefix="/api/analytics", tags=["analytics"])


@router.get("/summary")
def summary(user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    return analytics.analytics_summary(db, user.id)


@router.get("/weekly-focus")
def weekly_focus(
    weeks: int = 8,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    return analytics.weekly_focus(db, user.id, weeks=weeks)


@router.get("/heatmap")
def heatmap(
    weeks: int = 52,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    return analytics.focus_heatmap(db, user.id, weeks=weeks)
