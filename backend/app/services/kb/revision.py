"""Phase 6 revision scheduling — FSRS (Idea 52).

``apply_review`` runs the Free Spaced Repetition Scheduler (py-fsrs, vendored
under ``app/services/fsrs`` — MIT) instead of the classic SM-2 update. FSRS
models per-item memory with stability + difficulty and schedules intervals
toward a target retention, which is measurably more accurate than SM-2 (the
algorithm Anki adopted in 2023).

Grade mapping: 0–1 → ``Again``, 2 → ``Hard``, 3 → ``Good``, 4–5 → ``Easy``
(see ``app/services/srs.py``). Each review also logs a ``revision``
LearningEvent so mastery and progress still move exactly as before. Due
reviews materialize into the daily schedule (phrase 16).

API compatibility: the endpoints and the response fields (``interval_days``,
``ease``, ``repetitions``, ``due_date``) are unchanged — ``interval_days`` is
now derived from the FSRS due date, ``ease`` is a legacy display indicator,
and ``repetitions`` is the successful-review counter.
"""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone

from sqlalchemy.orm import Session

from app.config import settings
from app.models import DailyScheduleItem, RevisionSchedule, Topic
from app.services.kb import review_strategies, utcnow
from app.services.kb.day_window import day_bounds_utc, local_day, local_today
from app.services.kb.mastery import log_event
from app.services.srs import (
    card_from_state,
    grade_to_rating,
    interval_days,
    make_scheduler,
    update_legacy_ease,
)


def _scheduler(strategy: dict | None = None) -> object:
    """FSRS scheduler bounded by the max interval, scaled and retargeted by a strategy.

    With no strategy (or the default preset) this is the pre-GAP-02 scheduler.
    """
    if strategy is None:
        return make_scheduler(settings.revision_max_interval)
    return make_scheduler(
        review_strategies.max_interval_days(settings.revision_max_interval, strategy["interval_scale"]),
        desired_retention=strategy["desired_retention"],
    )


def apply_review(
    db: Session,
    user_id: int,
    topic: Topic,
    grade: int,
    *,
    reviewed_at=None,
) -> RevisionSchedule:
    """FSRS update for a topic review (phrases 13–14). Grade is 0–5."""
    grade = max(0, min(5, int(grade)))
    reviewed_at = reviewed_at or utcnow()
    # The app stores naive UTC, but FSRS demands timezone-aware UTC.
    reviewed_at_utc = (
        reviewed_at.replace(tzinfo=timezone.utc)
        if reviewed_at.tzinfo is None
        else reviewed_at.astimezone(timezone.utc)
    )

    schedule = (
        db.query(RevisionSchedule)
        .filter(
            RevisionSchedule.user_id == user_id,
            RevisionSchedule.topic_id == topic.id,
        )
        .first()
    )
    if schedule is None:
        schedule = RevisionSchedule(
            user_id=user_id,
            topic_id=topic.id,
            interval_days=0,
            ease=2.5,
            repetitions=0,
            due_date=reviewed_at,
        )
        db.add(schedule)

    card = card_from_state(
        card_id=topic.id,
        state=schedule.state,
        step=schedule.step,
        stability=schedule.stability,
        difficulty=schedule.difficulty,
        due=schedule.due_date,
        last_review=schedule.last_reviewed_at,
    )
    strategy = review_strategies.resolve_strategy(db, user_id, topic)
    rating = grade_to_rating(grade)
    card, _ = _scheduler(strategy).review_card(card, rating, review_datetime=reviewed_at_utc)

    # Persist FSRS state (naive UTC to match the app's storage convention).
    schedule.stability = card.stability
    schedule.difficulty = card.difficulty
    schedule.state = card.state.value
    schedule.step = card.step
    # Legacy/display columns (API compatibility).
    schedule.interval_days = interval_days(card, reviewed_at_utc)
    schedule.ease = update_legacy_ease(schedule.ease, grade, settings.revision_min_ease)
    schedule.repetitions = schedule.repetitions + 1 if grade >= 3 else 0
    schedule.due_date = card.due.replace(tzinfo=None)
    schedule.last_reviewed_at = reviewed_at
    # GAP-02: snapshot the strategy used for this review (later bindings apply from the next review).
    schedule.desired_retention = strategy["desired_retention"]
    schedule.strategy_preset = strategy["preset"]
    schedule.interval_scale = strategy["interval_scale"]

    # Mastery event: value = grade/5 so it feeds the score (phrase 72).
    log_event(db, user_id, event_type="revision", topic_id=topic.id, value=grade / 5.0)
    db.flush()
    return schedule


def first_review(db: Session, user_id: int, topic: Topic) -> RevisionSchedule:
    """Enter a topic into the schedule when first studied (phrase 17)."""
    existing = (
        db.query(RevisionSchedule)
        .filter(
            RevisionSchedule.user_id == user_id,
            RevisionSchedule.topic_id == topic.id,
        )
        .first()
    )
    if existing is not None:
        return existing
    now = utcnow()
    schedule = RevisionSchedule(
        user_id=user_id,
        topic_id=topic.id,
        interval_days=0,
        ease=2.5,
        repetitions=0,
        due_date=now,
    )
    db.add(schedule)
    db.flush()
    return schedule


def enter_from_evidence(db: Session, user_id: int, topic_id: int | None) -> RevisionSchedule | None:
    """Put a topic into the schedule once it has an observed result (P6-13).

    Called explicitly by the observed writers (mock item, practice answer, graded answer), never from
    ``log_event``. It only creates a missing row: no FSRS review, no grade and no ``revision`` event, and an
    existing schedule is left untouched. A missing topic or another user's topic is ignored.
    """
    if topic_id is None:
        return None
    topic = db.query(Topic).filter(Topic.id == int(topic_id), Topic.user_id == user_id).first()
    return first_review(db, user_id, topic) if topic is not None else None


# P6-15 priority weights. Fixed, additive, explainable; unvalidated assumptions (default applied by the
# orchestrator, owner not yet decided). Study minutes and self-ratings are deliberately not inputs.
PRIORITY_WEIGHTS = {"overdue": 0.30, "state": 0.25, "prereq": 0.20, "exam": 0.25}
EXAM_WINDOW_DAYS = 30  # same proximity window as forecast._readiness
_STATE_NEED = {  # how much a review is needed, by learner-state label (None: unknown, adds nothing)
    "learning": 1.0, "developing": 0.7, "insufficient_evidence": 0.5,
    "not_assessed": 0.4, "proficient": 0.3, "strong": 0.1,
}


def revision_priority(schedule: dict, state: str | None, prereq_gaps: int, exam_days: int | None) -> dict:
    """Pure review priority (P6-15): ``{"priority": float, "reason": str}``. Higher goes first.

    Inputs: how long the review is overdue (``schedule["overdue_days"]``, capped at the overdue cutoff), the
    learner-state label, the number of unmet prerequisites and the days to the nearest exam (None: no exam).
    It orders the due list only; FSRS intervals and stored dates are not touched.
    """
    cutoff = max(1, int(settings.REVISION_OVERDUE_CUTOFF_DAYS))
    overdue = max(0, int(schedule.get("overdue_days") or 0))
    gaps = max(0, int(prereq_gaps or 0))
    parts: list[tuple[float, str]] = [
        (PRIORITY_WEIGHTS["overdue"] * min(overdue, cutoff) / cutoff, f"overdue {overdue} days" if overdue else ""),
        (PRIORITY_WEIGHTS["state"] * _STATE_NEED.get(state or "", 0.0),
         f"state {state.replace('_', ' ')}" if state in _STATE_NEED else ""),
        (PRIORITY_WEIGHTS["prereq"] * min(gaps, 3) / 3,
         f"{gaps} unmet prerequisite{'s' if gaps != 1 else ''}" if gaps else ""),
    ]
    if exam_days is not None and exam_days >= 0:
        parts.append((PRIORITY_WEIGHTS["exam"] * max(0.0, 1.0 - exam_days / EXAM_WINDOW_DAYS),
                      f"exam in {exam_days} days" if exam_days < EXAM_WINDOW_DAYS else ""))
    return {
        "priority": round(sum(w for w, _ in parts), 4),
        "reason": ", ".join(r for _, r in parts if r) or "due for review",
    }


def _priority_inputs(
    db: Session, user_id: int, topics: list[Topic], states: dict[int, list[dict]] | None = None,
) -> dict[int, tuple[str | None, int, int | None]]:
    """topic_id -> (state, unmet prerequisite count, days to exam), batched per subject (read-only).

    State and gates come from the learner-state facade; unmet prerequisites reuse the ``next_action`` helpers
    and exam proximity reuses ``forecast._exam_days``. Imported here because those modules import this one.
    ``states`` is a ``learner_state.user_states`` result; when omitted it is read once here, not once per subject.
    """
    from app.services.kb import learner_state
    from app.services.kb.forecast import _exam_days
    from app.services.kb.next_action import _prereqs

    states = learner_state.user_states(db, user_id) if states is None else states
    by_subject: dict[int, dict[int, dict]] = {}
    exam: dict[int, int | None] = {}
    for sid in {t.subject_id for t in topics}:
        by_subject[sid] = {p["topic_id"]: p for p in states.get(sid, [])}
        exam[sid] = _exam_days(db, user_id, sid)
    out = {}
    for t in topics:
        states = by_subject[t.subject_id]
        own = states.get(t.id, {})
        # Prerequisites stay inside one subject (D9); an unknown prerequisite counts as cleared, as in next_action.
        unmet = sum(1 for pid in _prereqs(db, user_id, t.id) if not states.get(pid, {"cleared": True})["cleared"])
        out[t.id] = (own.get("state"), unmet, exam[t.subject_id])
    return out


def _item(rs: RevisionSchedule, t: Topic) -> dict:
    return {
        "schedule_id": rs.id,
        "topic_id": t.id,
        "topic_name": t.name,
        "subject_id": t.subject_id,
        "interval_days": rs.interval_days,
        "ease": rs.ease,
        "repetitions": rs.repetitions,
        "due_date": local_day(rs.due_date).isoformat() if rs.due_date else None,  # the owner's day, as the queue shows
        # GAP-02 strategy snapshot (additive).
        "desired_retention": rs.desired_retention,
        "strategy_preset": rs.strategy_preset,
        "interval_scale": rs.interval_scale,
    }


def revision_queue(db: Session, user_id: int, on: date | None = None, *, states: dict | None = None) -> dict:
    """The capped revision queue (P6-14): ``due`` today, ``upcoming`` re-spaced overflow, ``cap``, ``cutoff_days``.

    Reviews due on or before ``on`` are placed on days with room: at most ``REVISION_DAILY_CAP`` per day, counting
    reviews already scheduled for later days. Within the cutoff the highest priority goes first; reviews overdue by
    more than ``REVISION_OVERDUE_CUTOFF_DAYS`` are re-spaced after them. Reviews are ordered by
    ``revision_priority`` (P6-15). Each item gains ``overdue_days``, ``effective_due_date``, ``priority``,
    ``priority_reason`` and ``reschedule_reason`` (None when nothing moved). Read-only: no schedule row is
    changed, so FSRS state and the stored due date are preserved.
    Cap and cutoff are defaults applied by the orchestrator, owner not yet decided (D23).
    """
    now = on or local_today()
    if isinstance(now, datetime):
        bound, today = now, local_day(now)
    else:
        today = now
        bound = day_bounds_utc(now)[1] - timedelta(microseconds=1)  # last instant of the owner's local day, naive UTC
    cap, cutoff = max(1, int(settings.REVISION_DAILY_CAP)), max(0, int(settings.REVISION_OVERDUE_CUTOFF_DAYS))
    rows = (
        db.query(RevisionSchedule, Topic)
        .join(Topic, Topic.id == RevisionSchedule.topic_id)
        .filter(RevisionSchedule.user_id == user_id)
        .order_by(RevisionSchedule.due_date.asc(), RevisionSchedule.id.asc())
        .all()
    )
    load: dict[date, int] = {}  # reviews already placed per day; later days start with their own due reviews
    backlog: list[tuple[RevisionSchedule, Topic]] = []
    for rs, t in rows:
        if rs.due_date is not None and rs.due_date <= bound:
            backlog.append((rs, t))
        elif rs.due_date is not None:
            load[local_day(rs.due_date)] = load.get(local_day(rs.due_date), 0) + 1

    def overdue(rs: RevisionSchedule) -> int:
        return max(0, (today - local_day(rs.due_date)).days)

    inputs = _priority_inputs(db, user_id, [t for _, t in backlog], states) if backlog else {}
    scored = {}
    for rs, t in backlog:
        scored[rs.id] = revision_priority({"overdue_days": overdue(rs)}, *inputs[t.id])
    # Highest priority first; ties keep the oldest due date. Re-spaced (stale) reviews follow the rest.
    backlog.sort(key=lambda r: (-scored[r[0].id]["priority"], r[0].due_date, r[0].id))
    ordered = [r for r in backlog if overdue(r[0]) <= cutoff] + [r for r in backlog if overdue(r[0]) > cutoff]
    due, upcoming = [], []
    for rs, t in ordered:
        day = today
        while load.get(day, 0) >= cap:
            day += timedelta(days=1)
        load[day] = load.get(day, 0) + 1
        item = _item(rs, t)
        item["overdue_days"] = overdue(rs)
        item["effective_due_date"] = day.isoformat()
        item["priority"], item["priority_reason"] = scored[rs.id]["priority"], scored[rs.id]["reason"]
        reasons = []
        if item["overdue_days"] > cutoff:
            reasons.append(f"overdue {item['overdue_days']} days, past the {cutoff} day cutoff: re-spaced")
        if day > today:
            reasons.append(f"more than {cap} reviews due: moved to {day.isoformat()}")
        item["reschedule_reason"] = "; ".join(reasons) or None
        (due if day == today else upcoming).append(item)
    upcoming.sort(key=lambda i: (i["effective_due_date"], i["schedule_id"]))
    return {"due": due, "upcoming": upcoming, "cap": cap, "cutoff_days": cutoff}


def due_reviews(db: Session, user_id: int, on: date | None = None, *, states: dict | None = None) -> list[dict]:
    """The user's revision queue (phrase 15): due today or earlier, at most the daily cap (P6-14).

    When ``on`` is a ``date`` the bound is the *end* of that day, so a topic
    scheduled later today (e.g. ``utcnow()``) still counts as due today.
    Overflow past the cap is in ``revision_queue(...)["upcoming"]``.
    """
    return revision_queue(db, user_id, on=on, states=states)["due"]


def materialize_due(db: Session, user_id: int, on: date | None = None) -> int:
    """Materialize today's due reviews into the daily schedule (phrase 16).

    Idempotent: a schedule block for the same day + topic is skipped. At most the daily cap of review
    blocks exist for the day (P6-14), however often this runs.
    """
    on = on or local_today()
    room = max(1, int(settings.REVISION_DAILY_CAP)) - (
        db.query(DailyScheduleItem)
        .filter(
            DailyScheduleItem.user_id == user_id,
            DailyScheduleItem.date == on,
            DailyScheduleItem.activity.like("Review: %"),
        )
        .count()
    )
    due = due_reviews(db, user_id, on=on)
    created = 0
    for item in due:
        if created >= room:
            break
        existing = (
            db.query(DailyScheduleItem)
            .filter(
                DailyScheduleItem.user_id == user_id,
                DailyScheduleItem.date == on,
                DailyScheduleItem.activity == f"Review: {item['topic_name']}",
            )
            .first()
        )
        if existing is not None:
            continue
        db.add(
            DailyScheduleItem(
                user_id=user_id,
                date=on,
                time_range="17:00-17:30",
                activity=f"Review: {item['topic_name']}",
                category="Study Time",
                energy="Medium",
            )
        )
        created += 1
    db.flush()
    return created


def retention_now(rs: RevisionSchedule, now: datetime | None = None) -> float | None:
    """FSRS retrievability of the stored card (P6-16, D7): the chance of recall now, or None without a review.

    Display only. It is read on demand, stored nowhere, and never feeds mastery: no time-based decay.
    """
    if rs.last_reviewed_at is None or rs.stability is None:
        return None  # entered into the schedule but never reviewed: no review history
    at = now or utcnow()
    at = at.replace(tzinfo=timezone.utc) if at.tzinfo is None else at  # the app stores naive UTC
    card = card_from_state(
        card_id=rs.topic_id, state=rs.state, step=rs.step, stability=rs.stability,
        difficulty=rs.difficulty, due=rs.due_date, last_review=rs.last_reviewed_at,
    )
    return round(float(make_scheduler(settings.revision_max_interval).get_card_retrievability(card, at)), 4)


def revision_state(db: Session, user_id: int, topic_id: int, *, now: datetime | None = None) -> dict | None:
    rs = (
        db.query(RevisionSchedule)
        .filter(
            RevisionSchedule.user_id == user_id,
            RevisionSchedule.topic_id == topic_id,
        )
        .first()
    )
    return None if rs is None else schedule_payload(rs, now)


def schedule_payload(rs: RevisionSchedule, now: datetime | None = None) -> dict:
    """The API dict for one schedule row (``revision_state``), so batch readers build the same shape."""
    topic_id = rs.topic_id
    return {
        "topic_id": topic_id,
        "interval_days": rs.interval_days,
        "ease": rs.ease,
        "repetitions": rs.repetitions,
        "due_date": local_day(rs.due_date).isoformat() if rs.due_date else None,
        "last_reviewed_at": rs.last_reviewed_at.isoformat() if rs.last_reviewed_at else None,
        # FSRS state (new, additive — old clients ignore it).
        "stability": round(rs.stability, 4) if rs.stability is not None else None,
        "difficulty": round(rs.difficulty, 4) if rs.difficulty is not None else None,
        "state": rs.state,
        # GAP-02 strategy snapshot (additive).
        "desired_retention": rs.desired_retention,
        "strategy_preset": rs.strategy_preset,
        "interval_scale": rs.interval_scale,
        # P6-16: display only, never an input to mastery (None until the topic has been reviewed).
        "retention": retention_now(rs, now),
    }
