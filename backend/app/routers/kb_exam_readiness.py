"""P6-27 exam readiness router (Phase 6, D20). Buckets and limitations, never a grade.

- ``GET /api/kb/exam-readiness/{subject_id}`` — readiness buckets for one subject (read-only).

The deprecated score at ``GET /api/kb/forecast/{subject_id}`` keeps its shape; see that router.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import User
from app.services.kb import exam_readiness as exam_readiness_service
from app.services.users import current_user

router = APIRouter(prefix="/api/kb", tags=["kb-exam-readiness"])


@router.get("/exam-readiness/{subject_id}")
def get_exam_readiness(
    subject_id: int,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    return exam_readiness_service.readiness_for_subject(db, current_user.id, subject_id)
