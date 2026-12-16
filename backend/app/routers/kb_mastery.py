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

from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import Topic, TopicDependency, User
from app.services.kb import mastery as mastery_service
from app.services.kb import mastery_policy
from app.services.users import current_user

router = APIRouter(prefix="/api/kb", tags=["kb-mastery"])


class OverrideIn(BaseModel):
    action: Literal["override", "defer"]


class KnowledgeTypeIn(BaseModel):
    knowledge_type: Literal["memory", "procedure", "concept", "design"]


def _topic_or_404(db: Session, user_id: int, topic_id: int) -> Topic:
    topic = db.query(Topic).filter(Topic.id == topic_id, Topic.user_id == user_id).first()
    if topic is None:
        raise HTTPException(404, "Topic not found")
    return topic


def _gate_body(topic: Topic, gate: dict) -> dict:
    return {"topic_id": topic.id, "name": topic.name, "subject_id": topic.subject_id, **gate}


@router.get("/mastery/overview")
def get_mastery_overview(
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
    subject: int | None = Query(default=None, description="Curriculum subject id to scope to."),
) -> dict:
    """Per-objective mastery gates, stages, overrides and the next objective (GAP-01)."""
    q = db.query(Topic).filter(Topic.user_id == current_user.id, Topic.status != "rejected")
    if subject is not None:
        q = q.filter(Topic.subject_id == subject)
    topics = q.order_by(Topic.id).all()
    gates = mastery_service.gates_for_topics(db, current_user.id, topics)

    prereqs: dict[int, list[int]] = {}
    for dep in db.query(TopicDependency).filter(TopicDependency.user_id == current_user.id).all():
        prereqs.setdefault(dep.postreq_topic_id, []).append(dep.prereq_topic_id)

    rows: list[dict] = []
    candidates: list[dict] = []
    for topic in topics:
        gate = gates[topic.id]
        unmet = [p for p in prereqs.get(topic.id, []) if not gates.get(p, {"cleared": False})["cleared"]]
        rows.append({**_gate_body(topic, gate), "prereq_unmet_ids": unmet})
        candidates.append({
            "topic_id": topic.id,
            "sort_key": (topic.subject_id, topic.id),
            "stage": gate["stage"],
            "deferred": gate["deferred"],
            "prereqs_cleared": not unmet,
        })
    chosen = mastery_policy.next_objective(candidates)
    next_obj = None
    if chosen is not None:
        name = next(r["name"] for r in rows if r["topic_id"] == chosen["topic_id"])
        next_obj = {
            "topic_id": chosen["topic_id"],
            "name": name,
            "stage": chosen["stage"],
            "next_action": chosen["next_action"],
        }
    return {
        "summary": mastery_policy.map_summary(gates.values()),
        "next_objective": next_obj,
        "topics": rows,
    }


@router.post("/mastery/topics/{topic_id}/override")
def set_topic_override(
    topic_id: int,
    body: OverrideIn,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict:
    """Declare an objective mastered (``override``) or postpone it (``defer``)."""
    topic = _topic_or_404(db, current_user.id, topic_id)
    gate = mastery_service.set_override(db, current_user.id, topic, body.action)
    db.commit()
    return _gate_body(topic, gate)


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
    return _gate_body(topic, gate)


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
    return _gate_body(topic, gate)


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
