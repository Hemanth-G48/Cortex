"""Academic risk router (P8-04).

- ``GET  /api/kb/risk`` — risks not suppressed by a dismissal (read-only).
- ``POST /api/kb/risk/{item_id}/dismiss`` — suppress one item until its evidence
  changes or its target date has passed. Writes ``intel_states`` only.
- ``POST /api/kb/risk/{item_id}/correct`` — store the user's note or due date.
  The next assessment reads it. Assignment, Exam and Task rows are not changed.
"""

from __future__ import annotations

from datetime import date

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, model_validator
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import User
from app.schemas.intel import IntelStateResult
from app.services.kb import deadline_risk
from app.services.users import current_user

router = APIRouter(prefix="/api/kb", tags=["kb-risk"])


class RiskCorrectBody(BaseModel):
    note: str | None = Field(default=None, max_length=500)
    due_date: date | None = None

    @model_validator(mode="after")
    def _needs_a_value(self) -> "RiskCorrectBody":
        if (self.note or "").strip() == "" and self.due_date is None:
            raise ValueError("give a note or a due_date")
        return self


@router.get("/risk", response_model=deadline_risk.RiskListOut)
def list_risk(
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> deadline_risk.RiskListOut:
    return deadline_risk.list_risks(db, current_user.id)


@router.post("/risk/{item_id}/dismiss", response_model=IntelStateResult)
def dismiss_risk(
    item_id: str,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> IntelStateResult:
    try:
        result = deadline_risk.dismiss(db, current_user.id, item_id)
    except LookupError:
        raise HTTPException(status_code=404, detail="Unknown risk item")
    db.commit()
    return result


@router.post("/risk/{item_id}/correct", response_model=deadline_risk.RiskCorrectionResult)
def correct_risk(
    item_id: str,
    body: RiskCorrectBody,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> deadline_risk.RiskCorrectionResult:
    try:
        result = deadline_risk.correct(
            db, current_user.id, item_id,
            note=(body.note or "").strip() or None, due_date=body.due_date,
        )
    except LookupError:
        raise HTTPException(status_code=404, detail="Unknown risk item")
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    db.commit()
    return result
