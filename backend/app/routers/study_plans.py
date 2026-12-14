"""Study plans CRUD."""
from __future__ import annotations

import json
from typing import List

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import StudyPlan, User
from app.schemas.study_plan import StudyPlanCreate, StudyPlanResponse, StudyPlanUpdate
from app.services.users import current_user

router = APIRouter(prefix="/api/study-plans", tags=["study-plans"])


def _to_response(plan: StudyPlan) -> StudyPlanResponse:
    try:
        weeks = json.loads(plan.weeks_json or "[]")
    except json.JSONDecodeError:
        weeks = []
    return StudyPlanResponse(
        id=plan.id,
        subject=plan.subject,
        exam_date=plan.exam_date,
        weeks=weeks,
        created_at=plan.created_at,
    )


def _visible_plans(db: Session, user: User):
    """Plans the current user may see: their own, plus ownerless rows.

    user_id is NULL on legacy/seeded plans (see models/study_plan.py), and
    those must stay visible to the single owner.
    """
    return db.query(StudyPlan).filter(
        or_(StudyPlan.user_id == user.id, StudyPlan.user_id.is_(None))
    )


@router.get("", response_model=List[StudyPlanResponse])
def list_study_plans(
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    plans = _visible_plans(db, current_user).order_by(StudyPlan.id.desc()).all()
    return [_to_response(p) for p in plans]


@router.get("/{plan_id}", response_model=StudyPlanResponse)
def get_study_plan(
    plan_id: int,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    plan = _visible_plans(db, current_user).filter(StudyPlan.id == plan_id).first()
    if not plan:
        raise HTTPException(404, "Study plan not found")
    return _to_response(plan)


@router.post("", response_model=StudyPlanResponse)
def create_study_plan(
    data: StudyPlanCreate,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    plan = StudyPlan(
        user_id=current_user.id,
        subject=data.subject,
        exam_date=data.exam_date,
        weeks_json=json.dumps([w.model_dump() for w in data.weeks], ensure_ascii=False),
    )
    db.add(plan)
    db.commit()
    db.refresh(plan)
    return _to_response(plan)


@router.put("/{plan_id}", response_model=StudyPlanResponse)
def update_study_plan(
    plan_id: int,
    data: StudyPlanUpdate,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    plan = _visible_plans(db, current_user).filter(StudyPlan.id == plan_id).first()
    if not plan:
        raise HTTPException(404, "Study plan not found")
    plan.subject = data.subject
    plan.exam_date = data.exam_date
    plan.weeks_json = json.dumps([w.model_dump() for w in data.weeks], ensure_ascii=False)
    db.commit()
    db.refresh(plan)
    return _to_response(plan)


@router.delete("/{plan_id}")
def delete_study_plan(
    plan_id: int,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    plan = _visible_plans(db, current_user).filter(StudyPlan.id == plan_id).first()
    if not plan:
        raise HTTPException(404, "Study plan not found")
    db.delete(plan)
    db.commit()
    return {"ok": True}
