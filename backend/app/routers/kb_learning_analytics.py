"""P6-29 learning analytics router (Phase 6). Evidence-only, read-only.

- ``GET /api/kb/learning-analytics`` — metrics for the caller, each with its definition string.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import User
from app.services.kb import learning_analytics as learning_analytics_service
from app.services.users import current_user

router = APIRouter(prefix="/api/kb", tags=["kb-learning-analytics"])


@router.get("/learning-analytics")
def get_learning_analytics(
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    return learning_analytics_service.analytics_for_user(db, current_user.id)
