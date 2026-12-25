"""Vault mastery read model (audit defects #40, #71, #76, #82, #96).

Exposes the mastery spine (``LearningEvent`` → per-topic score) as an API so
non-study surfaces can show vault-derived competency: the Life Planner goal
sparkline, the Grades GPA panel, the Leaderboard breakdown, the RPG stat radar
and the Reading insights merge.

``GET /api/kb/mastery``                 → whole-vault aggregate
``GET /api/kb/mastery?subject=<id>``    → one curriculum subject
``GET /api/kb/mastery?subject_name=...``→ resolve a subject by title
"""

from __future__ import annotations

from datetime import date
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import Topic, User
from app.services.kb import mastery as mastery_service
from app.services.users import current_user

router = APIRouter(prefix="/api/kb", tags=["kb-mastery"])


class OverrideIn(BaseModel):
    # master: declare mastered; defer: postpone; reopen: drop the override (back to evidence).
    action: Literal["master", "reopen", "defer"]
    reason: str = Field(min_length=1, max_length=500)
    defer_until: date | None = None


class KnowledgeTypeIn(BaseModel):
    knowledge_type: Literal["memory", "procedure", "concept", "design"]


def _topic_or_404(db: Session, user_id: int, topic_id: int) -> Topic:
    topic = db.query(Topic).filter(Topic.id == topic_id, Topic.user_id == user_id).first()
    if topic is None:
        raise HTTPException(404, "Topic not found")
    return topic


@router.get("/mastery/overview")
def get_mastery_overview(
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
    subject_id: int | None = Query(default=None, description="Curriculum subject id to scope to."),
) -> dict:
    """Per-objective gate, stage, mastery score and override (GAP-01)."""
    q = db.query(Topic).filter(Topic.user_id == current_user.id, Topic.status != "rejected")
    if subject_id is not None:
        q = q.filter(Topic.subject_id == subject_id)
    topics = q.order_by(Topic.id).all()
    ids = [t.id for t in topics]
    gates = mastery_service.gates_for_topics(db, current_user.id, topics)
    overrides = mastery_service.overrides_for_topics(db, current_user.id, ids)
    items = []
    for t in topics:
        gate = gates[t.id]
        items.append({
            "topic_id": t.id,
            "topic_name": t.name,
            "subject_id": t.subject_id,
            "knowledge_type": t.knowledge_type or mastery_service.DEFAULT_KNOWLEDGE_TYPE,
            "stage": gate["stage"],
            "next_action": gate["next_action"],
            # P6-12 (W4 R1): ``accuracy`` is the observed-evidence score from the gate. ``mastery_score``
            # is a documented alias of the same value, kept so existing clients keep working. The
            # mastery label itself is ``state``, with its confidence and a reason sentence.
            "accuracy": gate["score"],
            "mastery_score": gate["score"],
            "state": gate["state"],
            "confidence": gate["confidence"],
            "state_reason": gate["state_reason"],
            "method": gate["method"],
            "evidence_count": gate["n_raw"],
            "gate": {
                "threshold": gate["threshold"],
                "cleared": gate["cleared"],
                "missing": gate["missing"],
                "reason": gate["reason"],
            },
            "override": mastery_service.override_payload(overrides.get(t.id)),
        })
    return {"items": items}


@router.post("/mastery/topics/{topic_id}/override")
def set_topic_override(
    topic_id: int,
    body: OverrideIn,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict:
    """Mark an objective mastered, defer it, or reopen it (drop the override)."""
    topic = _topic_or_404(db, current_user.id, topic_id)
    if body.action == "reopen":
        gate = mastery_service.clear_override(db, current_user.id, topic)
    else:
        gate = mastery_service.set_override(
            db,
            current_user.id,
            topic,
            "master" if body.action == "master" else "defer",
            reason=body.reason,
            defer_until=body.defer_until,
        )
    override = mastery_service.overrides_for_topics(db, current_user.id, [topic.id]).get(topic.id)
    db.commit()
    return {
        "ok": True,
        "topic_id": topic.id,
        "override": mastery_service.override_payload(override),
        "stage": gate["stage"],
    }


@router.delete("/mastery/topics/{topic_id}/override")
def clear_topic_override(
    topic_id: int,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict:
    """Remove a learner override or deferral; the evidence gate applies again."""
    topic = _topic_or_404(db, current_user.id, topic_id)
    gate = mastery_service.clear_override(db, current_user.id, topic)
    db.commit()
    return {"ok": True, "topic_id": topic.id, "stage": gate["stage"]}


@router.put("/mastery/topics/{topic_id}/knowledge-type")
def set_topic_knowledge_type(
    topic_id: int,
    body: KnowledgeTypeIn,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict:
    """Set the knowledge type that selects the gate threshold for one objective."""
    topic = _topic_or_404(db, current_user.id, topic_id)
    topic.knowledge_type = body.knowledge_type
    gate = mastery_service.refresh_gate(db, current_user.id, topic)
    db.commit()
    return {"ok": True, "topic_id": topic.id, "knowledge_type": topic.knowledge_type, "stage": gate["stage"]}


@router.get("/mastery")
def get_mastery(
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
    subject: int | None = Query(
        default=None,
        description="Curriculum subject id to scope the aggregate to.",
    ),
    subject_name: str | None = Query(
        default=None,
        description="Resolve a subject by name when the id is not known (case-insensitive).",
    ),
    days: int = Query(
        mastery_service.TREND_DAYS,
        ge=1,
        le=730,
        description="Window for the mastery sparkline, in days.",
    ),
) -> dict:
    """Vault-derived competency scores + daily trend (read-only)."""
    return mastery_service.mastery_payload(
        db,
        current_user.id,
        subject=subject,
        subject_name=subject_name,
        days=days,
    )
