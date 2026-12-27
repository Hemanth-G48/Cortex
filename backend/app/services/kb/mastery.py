"""Phase 6 mastery + learning-event spine (Ideas 57–58).

``log_event`` is the single write path every study surface calls (reviews,
labs, sessions, outcomes, Phase 7 quizzes). Each event recomputes the owning
topic's ``mastery_score``/``mastery_classification`` immediately (recompute-on-
write, phrase 79) so reads stay cheap. Aggregation for the per-subject progress
dashboard (Idea 57) lives in ``progress_payload``.
"""

from __future__ import annotations

import json
from datetime import date, datetime, timedelta

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import CurriculumSubject, LearningEvent, MasteryOverride, Topic
from app.models.kb.practice_interaction import PracticeInteraction
from app.models.kb.practice_question import PracticeQuestion
from app.services.kb import utcnow
from app.services.kb.mastery_policy import (
    DEFAULT_KNOWLEDGE_TYPE,
    GRADE_WEIGHT,
    OBSERVED_EVENT_TYPES,
    OVERRIDE_ACTIONS,
    evaluate_gate,
    observed_outcomes,
)

# Classification thresholds (phrase 73).
WEAK_MAX = 0.4
STRONG_MIN = 0.75
# A topic needs at least this many observed results to leave ``unknown``.
MIN_EVIDENCE = 2
# XP-F2: gate states a weak-topic list shows. The learning band, plus topics without enough evidence to judge
# (listed, and labelled with their own state, never as weak).
WEAK_LIST_STATES = frozenset({"learning", "insufficient_evidence", "not_assessed"})


def _existing_by_key(db: Session, user_id: int, event_key: str) -> LearningEvent | None:
    return (
        db.query(LearningEvent)
        .filter(LearningEvent.user_id == user_id, LearningEvent.event_key == event_key)
        .first()
    )


_APPROVED = "approved"  # same value as questions.APPROVED; literal here to avoid an import cycle


def approved_question_ids(db: Session, user_id: int, question_ids) -> set[int]:
    """Which of ``question_ids`` are this user's approved questions (one query)."""
    ids = [int(q) for q in question_ids if q is not None]
    if not ids:
        return set()
    return {
        row[0]
        for row in db.query(PracticeQuestion.id).filter(
            PracticeQuestion.user_id == user_id,
            PracticeQuestion.id.in_(ids),
            PracticeQuestion.status == _APPROVED,
        )
    }


def log_event(
    db: Session,
    user_id: int,
    *,
    event_type: str,
    topic_id: int | None = None,
    value: float = 1.0,
    source_type: str | None = None,
    source_id: int | None = None,
    evidence_kind: str | None = None,
    event_key: str | None = None,
    question_id: int | None = None,
) -> LearningEvent | None:
    """Append a learning event and recompute the topic's mastery (phrase 72).

    With ``event_key``, a replay returns the original row and writes nothing (P6-02).
    The insert runs in a savepoint so a racing writer's unique-index violation is
    caught here, not raised to the caller.

    F1: an observed result on a question that is not approved (pending, rejected or unknown)
    is not evidence. Nothing is written and ``None`` is returned, for every caller. The learner's
    own score for the attempt is computed by the caller and is unaffected.
    """
    if event_key is not None:
        existing = _existing_by_key(db, user_id, event_key)
        if existing is not None:
            return existing
    if (
        evidence_kind == "observed"
        and question_id is not None
        and int(question_id) not in approved_question_ids(db, user_id, [question_id])
    ):
        return None
    event = LearningEvent(
        user_id=user_id,
        topic_id=topic_id,
        event_type=event_type,
        value=max(0.0, float(value)),
        source_type=source_type,
        source_id=source_id,
        evidence_kind=evidence_kind,
        event_key=event_key,
    )
    try:
        # Savepoint, so a failed keyed insert never rolls back the caller's pending work.
        with db.begin_nested():
            db.add(event)
            db.flush()
    except IntegrityError:
        if event_key is None:
            raise
        # Another writer committed this key between our check and the insert.
        existing = _existing_by_key(db, user_id, event_key)
        if existing is None:
            raise
        return existing
    if topic_id is not None:
        recompute_mastery(db, user_id, topic_id)
    db.flush()
    return event


def topic_events(db: Session, user_id: int, topic_id: int) -> list[LearningEvent]:
    """Every event for the topic, oldest first (the gate needs the full history)."""
    return (
        db.query(LearningEvent)
        .filter(LearningEvent.user_id == user_id, LearningEvent.topic_id == topic_id)
        .order_by(LearningEvent.created_at.asc(), LearningEvent.id.asc())  # id breaks ties, as observation_rows does
        .all()
    )


def recompute_mastery(db: Session, user_id: int, topic_id: int) -> float:
    """Recalculate a topic's mastery score and gate from its events (phrase 71, GAP-01)."""
    events = topic_events(db, user_id, topic_id)
    score = _mastery_from_events(events)
    classification = classify(score, _observed_count(events))
    topic = db.get(Topic, topic_id)
    if topic is not None and topic.user_id == user_id:
        topic.mastery_score = round(score, 4)
        topic.mastery_classification = classification
        refresh_gate(db, user_id, topic)
    return score


# ---------------------------------------------------------------------------
# Mastery gate (GAP-01). The policy is pure (services/kb/mastery_policy.py);
# this section supplies observed evidence and stores the result on the topic.
# ---------------------------------------------------------------------------


def _practice_question_map(db: Session, user_id: int) -> dict[int, int]:
    """Practice interaction id -> question id, so a question asked again counts as one item."""
    return {
        row.id: row.question_id
        for row in db.query(PracticeInteraction.id, PracticeInteraction.question_id).filter(
            PracticeInteraction.user_id == user_id
        )
    }


def _item_key(event: LearningEvent, question_of: dict[int, int]) -> str:
    return _item_key_of(event.id, event.event_key, event.source_type, event.source_id, question_of)


def _item_key_of(event_id: int, event_key: str | None, source_type: str | None, source_id: int | None,
                 question_of: dict[int, int]) -> str:
    """Identity of the item behind an observed event (P6-07, D15).

    A question asked again (a mock question, or a practice question) is one item, so repeats
    cannot satisfy the distinct-item rule. Events without a usable key fall back to the event id.
    """
    key = event_key or ""
    if key.startswith("mock_item:"):
        return f"mock_q:{key.rsplit(':', 1)[1]}"
    if source_type == "practice_interaction" and source_id in question_of:
        return f"practice_q:{question_of[source_id]}"
    return f"event:{event_id}"


def gate_observations(db: Session, user_id: int, topic_id: int) -> list[tuple]:
    """Chronological observed results for one topic: ``(day, value, weight, item_key)``.

    Self-ratings and activity are excluded (``observed_outcomes``).
    """
    question_of = _practice_question_map(db, user_id)
    rows = [
        (e.event_type, float(e.value or 0.0), (e.created_at or utcnow()).date(), _item_key(e, question_of))
        for e in topic_events(db, user_id, topic_id)
    ]
    return observed_outcomes(rows)


def overrides_for_topics(db: Session, user_id: int, topic_ids: list[int]) -> dict[int, MasteryOverride]:
    """The learner's override rows for the given topics, one query."""
    if not topic_ids:
        return {}
    return {
        o.topic_id: o
        for o in db.query(MasteryOverride)
        .filter(MasteryOverride.user_id == user_id, MasteryOverride.topic_id.in_(topic_ids))
        .all()
    }


def override_payload(row: MasteryOverride | None) -> dict | None:
    """The override as the API returns it (``defer_until`` as an ISO date)."""
    if row is None:
        return None
    return {
        "action": row.action,
        "reason": row.reason,
        "defer_until": row.defer_until.isoformat() if row.defer_until else None,
    }


def _override_args(row: MasteryOverride | None) -> dict:
    if row is None:
        return {"override": None, "defer_until": None}
    return {"override": row.action, "defer_until": row.defer_until}


def topic_gate(db: Session, user_id: int, topic: Topic) -> dict:
    """Gate for ``topic`` from its stored evidence and override. Reads only."""
    row = overrides_for_topics(db, user_id, [topic.id]).get(topic.id)
    return evaluate_gate(
        topic.knowledge_type or DEFAULT_KNOWLEDGE_TYPE,
        gate_observations(db, user_id, topic.id),
        **_override_args(row),
    )


def refresh_gate(db: Session, user_id: int, topic: Topic) -> dict:
    """Recompute the gate and store stage, gate JSON and timestamp on ``topic``."""
    gate = topic_gate(db, user_id, topic)
    topic.mastery_stage = gate["stage"]
    # P6-09 (D4, D12): display state and method only; confidence and counts are computed on read.
    topic.mastery_state = gate["state"]
    topic.mastery_method = gate["method"]
    topic.mastery_gate_json = json.dumps(gate, sort_keys=True)
    topic.mastery_updated_at = utcnow()
    return gate


def observation_rows(db: Session, user_id: int, topic_ids: list[int]) -> dict[int, list[tuple]]:
    """Chronological observed results per topic as ``(event_type, value, day, item_key)``, one events query.

    Loads only the observed event types (``observed_outcomes`` drops the others anyway) as column tuples, not ORM
    rows. Ties on ``created_at`` keep insertion order (``id``), so the order is deterministic.
    """
    rows: dict[int, list[tuple]] = {tid: [] for tid in topic_ids}
    if not topic_ids:
        return rows
    question_of = _practice_question_map(db, user_id)
    found = (
        db.query(
            LearningEvent.id, LearningEvent.topic_id, LearningEvent.event_type, LearningEvent.value,
            LearningEvent.created_at, LearningEvent.event_key, LearningEvent.source_type, LearningEvent.source_id,
        )
        .filter(
            LearningEvent.user_id == user_id,
            LearningEvent.topic_id.in_(topic_ids),
            LearningEvent.event_type.in_(OBSERVED_EVENT_TYPES),
        )
        .order_by(LearningEvent.created_at.asc(), LearningEvent.id.asc())
    )
    for eid, tid, etype, value, created, event_key, source_type, source_id in found:
        item = _item_key_of(eid, event_key, source_type, source_id, question_of)
        rows[tid].append((etype, float(value or 0.0), (created or utcnow()).date(), item))
    return rows


def gates_for_topics(
    db: Session, user_id: int, topics: list[Topic], *, rows: dict[int, list[tuple]] | None = None,
) -> dict[int, dict]:
    """Gate per topic with three queries in total (observed results, practice question map, overrides).

    ``rows`` takes an ``observation_rows`` result that covers these topics, so a caller that already read it skips that query.
    """
    if not topics:
        return {}
    ids = [t.id for t in topics]
    rows = observation_rows(db, user_id, ids) if rows is None else rows
    overrides = overrides_for_topics(db, user_id, ids)
    return {
        t.id: evaluate_gate(
            t.knowledge_type or DEFAULT_KNOWLEDGE_TYPE,
            observed_outcomes(rows[t.id]),
            **_override_args(overrides.get(t.id)),
        )
        for t in topics
    }


def set_override(
    db: Session,
    user_id: int,
    topic: Topic,
    action: str,
    *,
    reason: str,
    defer_until: date | None = None,
) -> dict:
    """Store a ``master`` or ``defer`` override on ``topic`` and refresh its gate."""
    if action not in OVERRIDE_ACTIONS:
        raise ValueError(f"unknown override action: {action!r}")
    row = overrides_for_topics(db, user_id, [topic.id]).get(topic.id)
    if row is None:
        row = MasteryOverride(user_id=user_id, topic_id=topic.id)
        db.add(row)
    row.action = action
    row.reason = reason
    row.defer_until = defer_until if action == "defer" else None
    db.flush()
    return refresh_gate(db, user_id, topic)


def clear_override(db: Session, user_id: int, topic: Topic) -> dict:
    """Remove any override or deferral on ``topic`` and refresh its gate."""
    db.query(MasteryOverride).filter(
        MasteryOverride.user_id == user_id, MasteryOverride.topic_id == topic.id
    ).delete(synchronize_session=False)
    db.flush()
    return refresh_gate(db, user_id, topic)


def _observed_count(events: list[LearningEvent]) -> int:
    return sum(1 for e in events if e.event_type in OBSERVED_EVENT_TYPES)


def _mastery_from_events(events: list[LearningEvent]) -> float:
    """0-1 score from observed results only (P6-10, D13: default applied by the orchestrator,
    owner not yet decided).

    - ``quiz`` and ``practice`` events carry correctness (0-1): posterior = prior + (value - prior) * 0.45.
    - ``grade`` events (AI-graded, ``score / 100``) update at ``GRADE_WEIGHT`` (0.6) of that step (D16).
    - Self-ratings (``revision``), study minutes (``session``/``study``), labs and outcomes never move it.
    - No idle decay: inactivity changes nothing (ground rule 3).
    The result is 0.0 with no observed result, the same value an empty topic has always had.
    """
    return _mastery_from_pairs((e.event_type, e.value) for e in events)


def _mastery_from_pairs(pairs) -> float:
    """``_mastery_from_events`` over ``(event_type, value)`` pairs, so batch readers need no ORM objects."""
    prior = 0.3
    score = prior
    seen = False
    for event_type, raw in pairs:
        if event_type not in OBSERVED_EVENT_TYPES:
            continue
        value = max(0.0, min(1.0, float(raw or 0.0)))
        step = 0.45 * (GRADE_WEIGHT if event_type == "grade" else 1.0)
        score = score + (value - score) * step
        seen = True
    return max(0.0, min(1.0, score)) if seen else 0.0


def classify(score: float, evidence: int) -> str:
    """Weak / strong / unknown with a minimum observed-evidence guard (phrase 73)."""
    if evidence < MIN_EVIDENCE:
        return "unknown"
    if score < WEAK_MAX:
        return "weak"
    if score >= STRONG_MIN:
        return "strong"
    return "medium"


def mastery_by_topic(
    db: Session, user_id: int, topic_ids: list[int], *, rows: dict[int, list[tuple]] | None = None,
) -> dict[int, dict]:
    """``{topic_id: {score, classification, state, evidence}}`` for many topics.

    ``state`` is the gate state (``mastery_policy.state_for``, with the topic's override), the one label users see.
    ``classification`` carries the same value (kept for existing readers); the legacy weak/medium/strong label is no
    longer returned. ``score`` and ``evidence`` are unchanged.

    One observed-results read for all of them, not every event as ORM rows: the score and the evidence count use
    observed types only, in the same (created_at, id) order. The gate reads the same ``rows``. ``rows`` takes an
    ``observation_rows`` result for these topics.
    """
    rows = observation_rows(db, user_id, topic_ids) if rows is None else rows
    topics = db.query(Topic).filter(Topic.id.in_(topic_ids)).all() if topic_ids else []
    gates = gates_for_topics(db, user_id, topics, rows=rows)
    out: dict[int, dict] = {}
    for tid in topic_ids:
        pairs = [(etype, value) for etype, value, _day, _item in rows[tid]]
        score = _mastery_from_pairs(pairs)
        evidence = len(pairs)
        state = gates[tid]["state"] if tid in gates else "not_assessed"
        out[tid] = {
            "score": round(score, 4),
            "classification": state,
            "state": state,
            "evidence": evidence,
        }
    return out


# ---------------------------------------------------------------------------
# Aggregation for the progress dashboard (Idea 57)
# ---------------------------------------------------------------------------


def subject_events(db: Session, user_id: int, topic_ids: list[int], since: datetime | None = None) -> list[LearningEvent]:
    if not topic_ids:
        return []
    q = db.query(LearningEvent).filter(
        LearningEvent.user_id == user_id,
        LearningEvent.topic_id.in_(topic_ids),
    )
    if since is not None:
        q = q.filter(LearningEvent.created_at >= since)
    return q.order_by(LearningEvent.created_at.asc()).all()


def hours_logged(db: Session, user_id: int, topic_ids: list[int]) -> float:
    """Sum of ``session``/``study`` minutes ÷ 60 (Idea 57: hours logged)."""
    total = 0.0
    for e in subject_events(db, user_id, topic_ids):
        if e.event_type in ("session", "study"):
            total += float(e.value or 0.0)
    return round(total / 60.0, 2)


def quiz_trend(db: Session, user_id: int, topic_ids: list[int]) -> list[dict]:
    """Per-day average quiz accuracy for the sparkline (Idea 57)."""
    acc: dict[str, list[float]] = {}
    for e in subject_events(db, user_id, topic_ids):
        if e.event_type == "quiz":
            day = (e.created_at or utcnow()).date().isoformat()
            acc.setdefault(day, []).append(max(0.0, min(1.0, float(e.value or 0.0))))
    return [
        {"date": day, "accuracy": round(sum(v) / len(v), 3)}
        for day, v in sorted(acc.items())
    ]


# ---------------------------------------------------------------------------
# Mastery read model (audit defects #40, #71, #76, #82, #96)
# ---------------------------------------------------------------------------

#: Default window for the mastery sparkline.
TREND_DAYS = 90


def _topic_query(db: Session, user_id: int):
    """Confirmed/merged topics only — rejected rows are not study surface."""
    return db.query(Topic).filter(
        Topic.user_id == user_id,
        Topic.status != "rejected",
    )


def resolve_subject_id(
    db: Session, user_id: int, subject: int | None, subject_name: str | None
) -> int | None:
    """Resolve the optional subject filter to a curriculum subject id.

    ``subject`` is a ``curriculum_subjects.id``. ``subject_name`` matches the
    subject's name (case-insensitive) so callers that only know a course title
    (e.g. a gap-analysis domain or a book's topic) can still aggregate.
    """
    if subject is not None:
        return subject
    name = (subject_name or "").strip()
    if not name:
        return None
    row = (
        db.query(CurriculumSubject)
        .filter(CurriculumSubject.name.ilike(name))
        .first()
    )
    return row.id if row is not None else None


def mastery_trend(db: Session, user_id: int, topic_ids: list[int], days: int = TREND_DAYS) -> list[dict]:
    """Daily running mastery score for a sparkline (defect #40).

    Replays each topic's learning events up to the end of every day in the
    window, so the trend reflects how the vault's practice actually moved the
    score — no synthetic series.
    """
    if not topic_ids:
        return []
    events = subject_events(db, user_id, topic_ids)
    if not events:
        return []
    start = utcnow().date() - timedelta(days=max(1, days))
    by_topic: dict[int, list[LearningEvent]] = {}
    for e in events:
        if e.topic_id is not None:
            by_topic.setdefault(e.topic_id, []).append(e)

    # One point per *active* day (a day with at least one practice event),
    # oldest → newest. Idle days add no information to a running score and
    # would just pad the payload with repeated values.
    active_days = sorted({
        (e.created_at or utcnow()).date()
        for e in events
        if (e.created_at or utcnow()).date() >= start
    })
    trend: list[dict] = []
    for day in active_days:
        cutoff = datetime.combine(day, datetime.max.time())
        scores = []
        for topic_events_all in by_topic.values():
            upto = [e for e in topic_events_all if (e.created_at or utcnow()) <= cutoff]
            if upto:
                scores.append(_mastery_from_events(upto))
        if scores:
            avg = sum(scores) / len(scores)
            trend.append({
                "date": day.isoformat(),
                "score": round(avg, 4),
                "score_pct": round(avg * 100, 1),
            })
    return trend


def _state_counts(per_topic: dict[int, dict]) -> dict[str, int]:
    """Gate-state counts for a set of topics: strong, learning (weak), and the two states without enough evidence."""
    states = [m["state"] for m in per_topic.values()]
    return {
        "strong": sum(1 for s in states if s == "strong"),
        "learning": sum(1 for s in states if s == "learning"),
        "unknown": sum(1 for s in states if s in ("insufficient_evidence", "not_assessed")),
    }


def mastery_payload(
    db: Session,
    user_id: int,
    *,
    subject: int | None = None,
    subject_name: str | None = None,
    days: int = TREND_DAYS,
) -> dict:
    """Vault-derived competency for one subject (or the whole vault).

    Scores come from ``LearningEvent`` rows written by every study surface
    (reviews, sessions, labs, quizzes), so this is the practice-log view of
    mastery rather than a configured number. Consumed by the Life Planner goal
    sparkline, the GPA/analytics panels and the RPG stat radar.
    """
    resolved = resolve_subject_id(db, user_id, subject, subject_name)
    query = _topic_query(db, user_id)
    if subject is not None or (subject_name or "").strip():
        if resolved is None:
            # A named subject that does not exist has no vault coverage yet.
            return {
                "subject_id": None,
                "subject_name": subject_name,
                "topics_total": 0,
                "topics_mastered": 0,
                "topics_weak": 0,
                "topics_unknown": 0,
                "avg_score": 0.0,
                "score_pct": 0.0,
                "classification": "not_assessed",
                "coverage_pct": 0.0,
                "hours_logged": 0.0,
                "evidence_events": 0,
                "events": {},
                "trend": [],
                "topics": [],
            }
        query = query.filter(Topic.subject_id == resolved)

    topics = query.order_by(Topic.id).all()
    topic_ids = [t.id for t in topics]
    rows = observation_rows(db, user_id, topic_ids)
    per_topic = mastery_by_topic(db, user_id, topic_ids, rows=rows)
    events = subject_events(db, user_id, topic_ids)
    evidence = len(events)
    scores = [per_topic[t.id]["score"] for t in topics]
    avg = round(sum(scores) / len(scores), 4) if scores else 0.0
    by_type: dict[str, int] = {}
    for e in events:
        by_type[e.event_type] = by_type.get(e.event_type, 0) + 1
    # Subject label: the gate run over every observed result in the subject (the same gate, one pooled stream).
    pooled = [r for tid in topic_ids for r in rows[tid]]
    subject_state = evaluate_gate(DEFAULT_KNOWLEDGE_TYPE, observed_outcomes(pooled))["state"]
    counts = _state_counts(per_topic)

    subject_row = db.get(CurriculumSubject, resolved) if resolved is not None else None

    return {
        "subject_id": resolved,
        "subject_name": subject_row.name if subject_row is not None else subject_name,
        "topics_total": len(topics),
        "topics_mastered": counts["strong"],
        "topics_weak": counts["learning"],
        "topics_unknown": counts["unknown"],
        "avg_score": avg,
        "score_pct": round(avg * 100, 1),
        "classification": subject_state,
        "coverage_pct": (
            round(sum(1 for s in scores if s >= 0.5) / len(scores) * 100, 1) if scores else 0.0
        ),
        "hours_logged": hours_logged(db, user_id, topic_ids),
        "evidence_events": evidence,
        "events": by_type,
        "trend": mastery_trend(db, user_id, topic_ids, days=days),
        "topics": [
            {
                "topic_id": t.id,
                "name": t.name,
                "score": per_topic[t.id]["score"],
                "score_pct": round(per_topic[t.id]["score"] * 100, 1),
                "classification": per_topic[t.id]["state"],
                "state": per_topic[t.id]["state"],
                "evidence": per_topic[t.id]["evidence"],
            }
            for t in topics
        ],
    }


def progress_payload(db: Session, user_id: int, topic_ids: list[int]) -> dict:
    """Per-subject dashboard payload (Idea 57, phrase 65)."""
    mastery = mastery_by_topic(db, user_id, topic_ids)
    counts = _state_counts(mastery)
    hours = hours_logged(db, user_id, topic_ids)
    events = subject_events(db, user_id, topic_ids)
    by_type: dict[str, int] = {}
    for e in events:
        by_type[e.event_type] = by_type.get(e.event_type, 0) + 1
    covered = sum(1 for m in mastery.values() if m["score"] >= 0.5)
    return {
        "topics_total": len(topic_ids),
        "topics_mastered": counts["strong"],
        "topics_weak": counts["learning"],
        "topics_unknown": counts["unknown"],
        "coverage_pct": round(covered / len(topic_ids) * 100, 1) if topic_ids else 0.0,
        "hours_logged": hours,
        "events": by_type,
        "quiz_trend": quiz_trend(db, user_id, topic_ids),
        "mastery": mastery,
    }
