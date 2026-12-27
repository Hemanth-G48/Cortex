"""One priority order for study tasks (Phase 6, P6-18, P6-22).

``rank_topics`` is pure: it scores topics from the learner-state label (with its confidence), the number of later
topics a weak topic blocks, the unmet prerequisites a topic waits on, exam proximity and the review priority from
P6-15. Study minutes, session counts and self-ratings are not inputs, so time spent never changes the order.

``topic_priorities`` and ``task_priorities`` read those inputs from the learner-state facade (read-only). A roadmap
task is linked to a topic only when a name in ``topics_json`` equals a topic name; a task with no linked topic gets the
neutral score and keeps its roadmap position.

Weights and the 30 day exam window are assumptions, not validated: default applied by the orchestrator, owner not yet
decided.
"""

from __future__ import annotations

import json
import re

from sqlalchemy.orm import Session

from app.models import LearningTask, Topic, TopicDependency
from app.services.kb.next_action import STATE_WEAKNESS, UNCERTAIN_WEAKNESS

WEIGHTS = {"state": 0.40, "blocks": 0.25, "exam": 0.25, "review": 0.10, "waiting": 0.30}
EXAM_WINDOW_DAYS = 30  # same proximity window as forecast._readiness and revision_priority
NO_LINK_REASON = "roadmap order, no linked topic"


def need(state: str | None, confidence: float) -> float:
    """0..1 need to study, as in ``next_action._weakness``: an unassessed topic is uncertain, not weak."""
    base = STATE_WEAKNESS.get(state or "")
    if base is None:
        return UNCERTAIN_WEAKNESS
    return confidence * base + (1.0 - confidence) * UNCERTAIN_WEAKNESS


def _plural(n: int, word: str) -> str:
    return f"{n} {word}{'' if n == 1 else 's'}"


def score_topic(item: dict) -> dict:
    """``{"score": float, "reason": str}`` for one input dict (see ``rank_topics``)."""
    state = item.get("state")
    blocks, unmet = max(0, int(item.get("blocks") or 0)), max(0, int(item.get("unmet") or 0))
    exam_days, review = item.get("exam_days"), max(0.0, min(1.0, float(item.get("review_priority") or 0.0)))
    parts: list[tuple[float, str]] = [
        (WEIGHTS["state"] * need(state, float(item.get("confidence") or 0.0)),
         f"state {state.replace('_', ' ')}" if state else ""),
        (WEIGHTS["blocks"] * min(blocks, 3) / 3, f"blocks {_plural(blocks, 'later topic')}" if blocks else ""),
        (-WEIGHTS["waiting"] * min(unmet, 3) / 3, f"waiting on {_plural(unmet, 'prerequisite')}" if unmet else ""),
        (WEIGHTS["review"] * review, "review due" if review > 0 else ""),
    ]
    if exam_days is not None and 0 <= exam_days < EXAM_WINDOW_DAYS:
        parts.append((WEIGHTS["exam"] * (1.0 - exam_days / EXAM_WINDOW_DAYS), f"exam in {_plural(exam_days, 'day')}"))
    return {"score": round(sum(s for s, _ in parts), 4), "reason": ", ".join(r for _, r in parts if r) or "no evidence yet"}


def rank_topics(items: list[dict]) -> list[dict]:
    """Highest priority first, ties keep the input order.

    Each item: ``key``, ``state`` (learner-state label or None), ``confidence`` (0..1), ``blocks`` (later topics this
    topic holds back), ``unmet`` (own prerequisites still open), ``exam_days`` (None: no exam), ``review_priority``
    (0..1, from ``revision_priority``). Returns copies with ``score`` and ``reason`` added.
    """
    scored = [{**item, **score_topic(item)} for item in items]
    return sorted(scored, key=lambda r: -r["score"])  # sorted() is stable


NEUTRAL = score_topic({"state": None})


def topic_priorities(db: Session, user_id: int, topics: list[Topic], *, states: dict | None = None) -> dict[int, dict]:
    """topic_id -> ``{"score", "reason"}`` from the learner state (read-only; prerequisites stay inside a subject).

    ``states`` is a ``learner_state.user_states`` result; when omitted it is read once here, not once per subject.
    """
    from app.services.kb import learner_state, revision
    from app.services.kb.day_window import local_today
    from app.services.kb.forecast import next_exam

    states = learner_state.user_states(db, user_id) if states is None else states
    review = {i["topic_id"]: i["priority"] for i in revision.revision_queue(db, user_id, states=states)["due"]}
    out: dict[int, dict] = {}
    for sid in {t.subject_id for t in topics}:
        own_states = {s["topic_id"]: s for s in states.get(sid, [])}
        deps = db.query(TopicDependency).filter(TopicDependency.user_id == user_id, TopicDependency.subject_id == sid).all()
        # Same resolver and owner day as forecast._exam_days. The exam date is kept for the session due dates (F4).
        exam = next_exam(db, user_id, sid)
        exam_days = max(0, (exam.date - local_today()).days) if exam else None
        for topic in (t for t in topics if t.subject_id == sid):
            own = own_states.get(topic.id, {})
            # An unknown prerequisite counts as cleared, as in next_action.
            unmet = sum(1 for d in deps if d.postreq_topic_id == topic.id and not own_states.get(d.prereq_topic_id, {"cleared": True})["cleared"])
            blocks = sum(1 for d in deps if d.prereq_topic_id == topic.id) if not own.get("cleared", True) else 0
            out[topic.id] = {
                **score_topic({
                    "state": own.get("state"), "confidence": own.get("confidence") or 0.0, "blocks": blocks,
                    "unmet": unmet, "exam_days": exam_days, "review_priority": review.get(topic.id, 0.0),
                }),
                "exam_days": exam_days, "exam_date": exam.date.isoformat() if exam else None,
            }
    return out


def _key(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", (name or "").lower()).strip()


def task_priorities(db: Session, user_id: int, tasks: list[LearningTask]) -> dict[int, dict]:
    """task_id -> ``{"score", "reason"}``: the best-scored linked topic, else the neutral score (roadmap order)."""
    topics = db.query(Topic).filter(Topic.user_id == user_id, Topic.status.in_(("pending", "confirmed"))).all()
    by_name = {}
    for t in topics:
        by_name.setdefault(_key(t.name), t)
    wanted: dict[int, list[Topic]] = {}
    for task in tasks:
        try:
            names = json.loads(task.topics_json or "[]")
        except (ValueError, TypeError):
            names = []
        wanted[task.id] = [by_name[k] for k in {_key(n) for n in names if isinstance(n, str)} if k in by_name]
    scores = topic_priorities(db, user_id, list({t.id: t for ts in wanted.values() for t in ts}.values())) if any(wanted.values()) else {}
    out = {}
    for task in tasks:
        linked = [scores[t.id] for t in wanted[task.id]]
        out[task.id] = max(linked, key=lambda s: s["score"]) if linked else {**NEUTRAL, "reason": NO_LINK_REASON}
    return out


def in_exam_window(priority: dict) -> bool:
    """True when the topic's subject has an exam inside ``EXAM_WINDOW_DAYS`` (the plan horizon for exam pulls)."""
    days = priority.get("exam_days")
    return days is not None and 0 <= days < EXAM_WINDOW_DAYS


def order_tasks(tasks: list[LearningTask], priorities: dict[int, dict]) -> list[LearningTask]:
    """Within each roadmap phase: tasks with an exam in the window first (F4), then highest priority; ties keep
    ``sort_order``. Phase order is never changed. With no exam in the window this is the plain priority order."""
    return sorted(
        tasks,
        key=lambda t: (t.phase, not in_exam_window(priorities[t.id]), -priorities[t.id]["score"], t.sort_order, t.id),
    )
