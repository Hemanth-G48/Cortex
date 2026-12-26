"""Phase 7 adaptive question difficulty (Idea 67, phrases 61–70).

Mastery (Phase 6 Group 8) gates the next question's difficulty tier; an
IRT-lite accuracy-threshold rule adjusts the tier after each answer
(phrase 63); state persists per (user, topic) in ``practice_adaptive_state``
(phrase 66). Tiers clamp to the difficulty of available approved questions
(phrase 67).
"""

from __future__ import annotations

from sqlalchemy.orm import Session

from app.config import settings
from app.models import AdaptiveState, KbConcept, PracticeInteraction, PracticeQuestion, Topic, TopicConceptLink
from app.services.kb import KbService
from app.services.kb.mastery import log_event

TIERS = ("E", "M", "H")
_ORDER = {"E": 0, "M": 1, "H": 2}
# P6-11: starting tier by six-state label (default applied by the orchestrator, owner not yet decided).
_START_TIER_BY_STATE = {"strong": "H", "learning": "E"}
# P6-25: a repeated miss is at least this many wrong answers on at least this many days
# (default applied by the orchestrator, owner not yet decided).
MISS_COUNT = 3
MISS_DAYS = 2


def _state(db: Session, user_id: int, topic_id: int) -> AdaptiveState:
    row = (
        db.query(AdaptiveState)
        .filter(AdaptiveState.user_id == user_id, AdaptiveState.topic_id == topic_id)
        .first()
    )
    if row is None:
        row = AdaptiveState(user_id=user_id, topic_id=topic_id, tier="M")
        db.add(row)
        db.flush()
    return row


def _attempts(row: AdaptiveState) -> dict:
    return KbService.json_loads(row.attempts_json) or {}


def _save_attempts(row: AdaptiveState, attempts: dict) -> None:
    row.attempts_json = KbService.json_dumps(attempts)


def _last_result(row: AdaptiveState) -> dict:
    return KbService.json_loads(row.last_result) or {}


def _save_last_result(row: AdaptiveState, payload: dict) -> None:
    # Preserve rotation bookkeeping (``last_question_id``) alongside the
    # answer outcome — the column already exists, no schema change needed.
    merged = _last_result(row)
    merged.update(payload)
    row.last_result = KbService.json_dumps(merged)


def _available_tiers(db: Session, user_id: int, topic_id: int) -> list[str]:
    """Distinct difficulty tiers among approved questions (phrase 67)."""
    rows = (
        db.query(PracticeQuestion.difficulty)
        .filter(
            PracticeQuestion.user_id == user_id,
            PracticeQuestion.topic_id == topic_id,
            PracticeQuestion.status == "approved",
        )
        .distinct()
        .all()
    )
    tiers = [r[0] for r in rows if r[0] in TIERS]
    return tiers or list(TIERS)


def _clamp(tier: str, available: list[str]) -> str:
    if tier not in available:
        # Nearest available tier; default to M when nothing fits.
        if "M" in available:
            return "M"
        return min(available, key=lambda t: abs(_ORDER[t] - _ORDER[tier]))
    return tier


def select_tier(db: Session, user_id: int, topic_id: int) -> dict:
    """Pick the next difficulty tier from mastery + state (phrases 61, 67)."""
    topic = db.get(Topic, topic_id)
    if topic is None or topic.user_id != user_id:
        from fastapi import HTTPException

        raise HTTPException(404, "Topic not found")

    state = _state(db, user_id, topic_id)
    available = _available_tiers(db, user_id, topic_id)

    if not _attempts(state):
        # Mastery gates the starting tier (phrase 61). P6-11: read the learner state computed from
        # the evidence, not the stored classification, which is stale until the next event (W4 R3).
        # Strong starts hard, learning starts easy; every other state, including
        # insufficient evidence, makes no tier claim and starts at M.
        from app.services.kb import learner_state

        mastery_state = learner_state.topic_state(db, user_id, topic_id)["state"]
        base = _START_TIER_BY_STATE.get(mastery_state, "M")
        reason = f"started from mastery state '{mastery_state}'"
    else:
        base = state.tier
        reason = "continuing at the last difficulty tier"
        answered = int(_attempts(state).get(base, {}).get("total", 0))
        needed = settings.KB_ADAPTIVE_MIN_TIER_ANSWERS
        if answered < needed:
            reason += f" ({answered} of {needed} answers at this tier before it can move)"

    tier = _clamp(base, available)
    return {
        "topic_id": topic_id,
        "tier": tier,
        "reason": reason,
        "available_tiers": available,
        "streak": state.streak,
    }


def _practice_topics(db: Session, user_id: int, topic_id: int) -> list[int]:
    """Topic ids to draw a question from, best first (P6-23).

    Open prerequisites come first, the weakest by learner state and confidence first (the same
    weakness as ``next_action``: an unassessed prerequisite is uncertain, not weak). A prerequisite
    the learner deferred is skipped (D18, default applied by the orchestrator, owner not yet decided).
    The topic itself is always the last candidate.
    """
    from app.services.kb.mastery import gates_for_topics
    from app.services.kb.next_action import _prereqs, _unmet, _weakness

    prereq_ids = _prereqs(db, user_id, topic_id)
    topics = db.query(Topic).filter(Topic.user_id == user_id, Topic.id.in_(prereq_ids)).all() if prereq_ids else []
    gates = gates_for_topics(db, user_id, topics)
    open_ids = [pid for pid in _unmet(gates, [t.id for t in topics]) if not gates[pid]["deferred"]]
    open_ids.sort(key=lambda pid: (-_weakness(gates[pid]), pid))
    return [*open_ids, topic_id]


def _pick_for_topic(db: Session, user_id: int, topic_id: int, tier: str) -> PracticeQuestion | None:
    """Rotate through the topic's approved pool, skipping questions answered recently (P6-23)."""
    from app.services.kb import practice_review as review_service
    from app.services.kb import questions as questions_service

    window = settings.KB_ADAPTIVE_RECENT_WINDOW
    # The mistake queue may ask for a recently answered question again.
    due = {q.id for _, q in review_service.due_items(db, user_id, topic_id=topic_id, limit=50)}
    skip = questions_service.recent_question_ids(db, user_id, topic_id, window) - due
    ordered = questions_service.ordered_approved_for_topic
    # Fall back to repeats only when nothing unseen is left, so a short pool never starves.
    pool = (
        ordered(db, user_id, topic_id, difficulty=tier, exclude_ids=skip)
        or ordered(db, user_id, topic_id, exclude_ids=skip)
        or ordered(db, user_id, topic_id, difficulty=tier)
        or ordered(db, user_id, topic_id)
    )
    if not pool:
        return None

    state = _state(db, user_id, topic_id)
    last = _last_result(state)
    cursor = last.get("last_question_id")
    try:
        last_id = int(cursor) if cursor is not None else None
    except (TypeError, ValueError):
        last_id = None
    question = questions_service.next_in_rotation(pool, last_id)
    if question is None:
        return None
    last["last_question_id"] = question.id
    state.last_result = KbService.json_dumps(last)
    db.flush()
    return question


def select_question(
    db: Session,
    user_id: int,
    topic_id: int,
    tier: str,
) -> PracticeQuestion | None:
    """Return the next approved question for the topic at ``tier`` (H2, P6-23).

    When a prerequisite is still open the question comes from the weakest open prerequisite that
    has an approved question; otherwise from the topic. Within a topic, selection rotates through
    the approved pool in stable id order and persists the rotation cursor in the existing
    ``last_result`` JSON, so consecutive calls advance instead of repeating ``pool[0]``. Questions
    answered in the last ``KB_ADAPTIVE_RECENT_WINDOW`` answers are skipped unless the mistake queue
    asks for them. The cursor is scoped per (user, topic) by AdaptiveState.
    """
    for candidate in _practice_topics(db, user_id, topic_id):
        question = _pick_for_topic(db, user_id, candidate, tier)
        if question is not None:
            return question
    return None


def record_answer(
    db: Session,
    user_id: int,
    topic_id: int,
    tier: str,
    correct: bool,
    *,
    source_type: str | None = None,
    source_id: int | None = None,
    event_key: str | None = None,
    evidence_kind: str | None = None,
    question_id: int | None = None,
) -> dict:
    """Record one answer and apply the IRT-lite tier update (phrases 63–65).

    The provenance kwargs (P6-06) are passed through to ``log_event``; a repeated
    ``event_key`` writes no second event.
    """
    topic = db.get(Topic, topic_id)
    if topic is None or topic.user_id != user_id:
        from fastapi import HTTPException

        raise HTTPException(404, "Topic not found")
    tier = tier if tier in TIERS else "M"

    state = _state(db, user_id, topic_id)
    attempts = _attempts(state)
    bucket = attempts.setdefault(tier, {"correct": 0, "total": 0})
    bucket["total"] = int(bucket.get("total", 0)) + 1
    if correct:
        bucket["correct"] = int(bucket.get("correct", 0)) + 1
    _save_attempts(state, attempts)

    # Streak + tier movement (phrase 63).
    state.streak = state.streak + 1 if correct else 0
    acc = bucket["correct"] / bucket["total"]
    moved = False
    new_tier = tier
    # P6-24: one or two answers are not evidence, so the tier holds until enough answers sit at it.
    enough = bucket["total"] >= settings.KB_ADAPTIVE_MIN_TIER_ANSWERS
    if enough and acc >= settings.KB_ADAPTIVE_RAISE_ACC and _ORDER[tier] < 2:
        new_tier = TIERS[_ORDER[tier] + 1]
        moved = True
    elif enough and acc <= settings.KB_ADAPTIVE_LOWER_ACC and _ORDER[tier] > 0:
        new_tier = TIERS[_ORDER[tier] - 1]
        moved = True
    state.tier = _clamp(new_tier, _available_tiers(db, user_id, topic_id))
    _save_last_result(
        state,
        {
            "last_correct": bool(correct),
            "last_tier": tier,
            "accuracy": round(acc, 3),
            "tier_moved": moved,
        },
    )

    # Learning event (phrase 65): value = accuracy-ish correctness signal.
    # FIX_G R4-1: an answer with no bank question id is not observed evidence; the tier still moves.
    counted = False
    if question_id is not None:
        counted = log_event(
            db, user_id, event_type="practice", topic_id=topic_id, value=1.0 if correct else 0.0,
            source_type=source_type, source_id=source_id, evidence_kind=evidence_kind, event_key=event_key,
            question_id=question_id,
        ) is not None
    db.flush()
    return {
        "topic_id": topic_id,
        "tier": state.tier,
        "streak": state.streak,
        "tier_moved": moved,
        "accuracy_at_tier": round(acc, 3),
        "counts_toward_mastery": counted,
    }


def repeated_miss_suggestion(db: Session, user_id: int, topic_id: int) -> dict | None:
    """Suggest a prerequisite exercise after repeated misses on one concept (P6-25).

    A concept counts when it has at least ``MISS_COUNT`` wrong server-graded practice answers on at
    least ``MISS_DAYS`` days, across the topics the user linked to it (name-match suggestions do not
    count). The suggestion is the weakest open prerequisite of ``topic_id`` that has an approved
    question, so there is none when no such prerequisite exists. Read only. No label for the cause
    of the errors is stored or returned (D22, default applied by the orchestrator, owner not yet decided).
    """
    from app.services.kb import questions as questions_service
    from app.services.kb.gaps import CONFIRMED_LINK_PROVENANCE

    links = (
        db.query(TopicConceptLink.concept_id)
        .filter(
            TopicConceptLink.user_id == user_id,
            TopicConceptLink.topic_id == topic_id,
            TopicConceptLink.provenance.in_(CONFIRMED_LINK_PROVENANCE),
        )
        .all()
    )
    prereq_id = next(
        (t for t in _practice_topics(db, user_id, topic_id)[:-1] if questions_service.approved_for_topic(db, user_id, t)),
        None,
    )
    if not links or prereq_id is None:
        return None

    best = None
    for (concept_id,) in links:
        topic_ids = [
            r[0]
            for r in db.query(TopicConceptLink.topic_id).filter(
                TopicConceptLink.user_id == user_id,
                TopicConceptLink.concept_id == concept_id,
                TopicConceptLink.provenance.in_(CONFIRMED_LINK_PROVENANCE),
            )
        ]
        misses = (
            db.query(PracticeInteraction)
            .filter(
                PracticeInteraction.user_id == user_id,
                PracticeInteraction.topic_id.in_(topic_ids),
                PracticeInteraction.status == "answered",
                PracticeInteraction.is_correct.is_(False),
            )
            .all()
        )
        days = {(m.answered_at or m.created_at).date() for m in misses if (m.answered_at or m.created_at)}
        if len(misses) >= MISS_COUNT and len(days) >= MISS_DAYS and (best is None or len(misses) > best[1]):
            best = (concept_id, len(misses), len(days))
    if best is None:
        return None

    concept = db.get(KbConcept, best[0])
    prereq = db.get(Topic, prereq_id)
    name = concept.canonical_name if concept else "this concept"
    return {
        "concept_id": best[0],
        "concept_name": name,
        "wrong_count": best[1],
        "days": best[2],
        "prerequisite_topic_id": prereq_id,
        "reason": f"{best[1]} wrong answers on {best[2]} days about {name}. Practise the prerequisite {prereq.name} first.",
    }


__all__ = ["select_tier", "select_question", "record_answer", "repeated_miss_suggestion"]
