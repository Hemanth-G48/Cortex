"""Phase 0 daily loop — plan a day and review it.

Morning: ``plan_day`` gathers candidates (open tasks, assignments due soon,
exams coming up, due reviews), optionally lets the configured LLM pick and
order them through ``ai_client.generate_json``, then plain code places them
into free time around the weekly timetable, one-off events, and blocks the
owner already made. The AI may only pick from the gathered list — it can
never invent work or clashing times.

Phase 8 (P8-03): ``plan_day(mode="propose")`` stores the plan as a proposal
in ``intel_states`` and writes no schedule row. ``accept_plan`` applies that
proposal only when its input fingerprint still matches (otherwise 409 at the
route). ``reject_plan`` writes nothing to ``daily_schedule_items``. Rows the
owner edited or locked, and done rows, are never replaced by any path.

Evening: ``review_day`` summarises the day's schedule rows plus completed
pomodoro minutes and stores one ``DayReview`` row whose ``next_focus``
carries into tomorrow's plan.

Two ideas only (no code copied): DeepTutor's learning-journal pattern
(summary + next_focus between sessions) and its structured-retry idea
(ask once more when the model's JSON is unusable).
"""

from __future__ import annotations

import json
from datetime import date, datetime, time, timedelta, timezone

from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.services.kb.day_window import local_today, owner_zone
from app.models import (
    Assignment,
    Course,
    DailyScheduleItem,
    DayReview,
    Exam,
    PomodoroSession,
    ScheduleEvent,
    Task,
)
from app.schemas.intel import DayPlanProposal
from app.services import ai_client
from app.services.deeptutor.calendar.recurrence import parse_instant, zone
from app.services.deeptutor.calendar.store import get_calendar_store
from app.services.kb import intel_state
from app.services.kb.budget import budget_allows, record_generation
from app.services.kb.plan_feasibility import assess, fmt
from app.services.kb.preferences import get_preferences
from app.services.kb.revision import due_reviews
from app.services.schedule_catalog import parse_time_range

# Fixed 08:00-22:00 window used by the risk and roadmap helpers. The planner itself uses
# the owner's work_start..work_end preference (P8 fix plan, D3).
DAY_START = 8 * 60
DAY_END = 22 * 60
# Workload tolerance: percent of max_daily_study_minutes the planner may fill. The rest is slack.
WORKLOAD_PERCENT = {"low": 60, "medium": 80, "high": 100}
_GAP_MINUTES = 10
_MAX_ITEMS = 8
# shortcut: one planner block is 15-120 minutes; longer work is not split across days yet
_MIN_BLOCK_MINUTES = 15
_MAX_BLOCK_MINUTES = 120

_DEFAULT_MINUTES = {"task": 45, "assignment": 60, "exam": 60, "review": 30}
_PRIORITY_RANK = {"High": 0, "Medium": 1, "Low": 2}

PROPOSAL_KIND = "plan_proposal"  # intel_states kind; item_key is day:YYYY-MM-DD


def _owner_tzid() -> str:
    """The owner's IANA zone from settings (``CALENDAR_TIMEZONE``), else UTC.

    The legacy ``Event`` rows carried local wall times; the calendar store
    carries instants + ``tzid``. Day-plan busy time is wall-clock minutes on
    ``day``, so occurrences are converted into the owner's zone.
    """
    from app.config import settings

    tzid = getattr(settings, "CALENDAR_TIMEZONE", None)
    return str(tzid) if tzid else "UTC"


def _time_to_minutes(t: time) -> int:
    return t.hour * 60 + t.minute


def _parse_key(key: str) -> tuple[str, int] | None:
    if not isinstance(key, str) or ":" not in key:
        return None
    prefix, _, raw = key.partition(":")
    try:
        return prefix, int(raw)
    except ValueError:
        return None


def _block_minutes(raw: object) -> int:
    """A planner block's length: the estimate, clamped to 15-120 minutes."""
    try:
        minutes = int(raw)  # type: ignore[call-overload]
    except (TypeError, ValueError):
        minutes = _DEFAULT_MINUTES["assignment"]
    return max(_MIN_BLOCK_MINUTES, min(_MAX_BLOCK_MINUTES, minutes))


# ---------------------------------------------------------------------------
# Candidates + ranking
# ---------------------------------------------------------------------------


def _gather_candidates(db: Session, user_id: int, day: date) -> list[dict]:
    """Ranked candidate list, each item carrying a stable ``key``.

    Rank groups: (0) overdue / due today / exam within 3 days, (1) due
    within 7 days, (2) the rest. Inside a group: High priority first, then
    date, then id. At most 8 items survive.
    """
    course_ids = {
        c.id for c in db.query(Course).filter(Course.user_id == user_id).all()
    }
    candidates: list[dict] = []

    def _group(due: date | None, *, is_exam: bool = False) -> int:
        if due is None:
            return 2
        if due < day:
            return 0  # overdue (exams are never past, but harmless)
        if due == day:
            return 0
        delta = (due - day).days
        if is_exam and delta <= 3:
            return 0
        if delta <= 7:
            return 1
        return 2

    tasks = (
        db.query(Task)
        .filter(Task.user_id == user_id, Task.status != "Completed")
        .all()
    )
    for t in tasks:
        candidates.append(
            {
                "key": f"task:{t.id}",
                "source_type": "task",
                "source_id": t.id,
                "title": t.title,
                "due_date": t.due_date,
                "priority": t.priority_tag,
                "minutes": _DEFAULT_MINUTES["task"],
                "_group": _group(t.due_date),
            }
        )

    if course_ids:
        assignments = (
            db.query(Assignment)
            .filter(
                Assignment.course_id.in_(course_ids),
                Assignment.status != "Completed",
                Assignment.due_date <= day + timedelta(days=7),
            )
            .all()
        )
        # Of the overdue ones keep only the 2 most recently due.
        overdue = sorted(
            (a for a in assignments if a.due_date and a.due_date < day),
            key=lambda a: (a.due_date, a.id),
            reverse=True,
        )
        keep_ids = {a.id for a in overdue[:2]}
        for a in assignments:
            if a.due_date and a.due_date < day and a.id not in keep_ids:
                continue
            candidates.append(
                {
                    "key": f"assignment:{a.id}",
                    "source_type": "assignment",
                    "source_id": a.id,
                    "title": a.title,
                    "due_date": a.due_date,
                    "priority": None,
                    "minutes": _block_minutes(a.time_estimate or _DEFAULT_MINUTES["assignment"]),
                    "_group": _group(a.due_date),
                }
            )

        exams = (
            db.query(Exam)
            .filter(
                Exam.course_id.in_(course_ids),
                Exam.date >= day,
                Exam.date <= day + timedelta(days=14),
            )
            .all()
        )
        for e in exams:
            candidates.append(
                {
                    "key": f"exam:{e.id}",
                    "source_type": "exam",
                    "source_id": e.id,
                    "title": e.title,
                    "due_date": e.date,
                    "priority": None,
                    "minutes": _DEFAULT_MINUTES["exam"],
                    "_group": _group(e.date, is_exam=True),
                }
            )

    reviews = due_reviews(db, user_id, on=day)
    if reviews:
        candidates.append(
            {
                "key": "review:0",
                "source_type": "review",
                "source_id": 0,
                "title": f"Review {len(reviews)} due topics",
                "due_date": day,
                "priority": None,
                "minutes": _DEFAULT_MINUTES["review"],
                "_group": 1,
            }
        )

    def _sort_key(c: dict):
        return (
            c["_group"],
            _PRIORITY_RANK.get(c["priority"] or "", 3),
            c["due_date"] or date.max,
            c["source_id"],
        )

    candidates.sort(key=_sort_key)
    return candidates[:_MAX_ITEMS]


def _latest_next_focus(db: Session, user_id: int, day: date) -> str | None:
    row = (
        db.query(DayReview)
        .filter(DayReview.user_id == user_id, DayReview.date < day)
        .order_by(DayReview.date.desc())
        .first()
    )
    if row is None:
        return None
    return row.next_focus or None


# ---------------------------------------------------------------------------
# AI pick (validated, one retry on unusable JSON)
# ---------------------------------------------------------------------------


def _clean_ai_items(raw: object, by_key: dict[str, dict]) -> list[dict] | None:
    """Validate the model's reply down to ordered candidates, or None.

    Keeps only known keys, drops repeats, clamps minutes to 15..120.
    Returns None when nothing usable remains so the caller can retry once.
    """
    if not isinstance(raw, dict):
        return None
    items = raw.get("items")
    if not isinstance(items, list):
        return None
    seen: set[str] = set()
    cleaned: list[dict] = []
    for entry in items:
        if not isinstance(entry, dict):
            continue
        key = entry.get("key")
        if key not in by_key or key in seen:
            continue
        seen.add(key)
        candidate = dict(by_key[key])
        try:
            minutes = int(entry.get("minutes", candidate["minutes"]))
        except (TypeError, ValueError):
            minutes = candidate["minutes"]
        candidate["minutes"] = max(15, min(120, minutes))
        cleaned.append(candidate)
    return cleaned or None


def _ai_order(
    db: Session, user_id: int, candidates: list[dict], next_focus: str | None
) -> list[dict] | None:
    """Ask the model to pick/order candidates. None → caller uses rule order."""
    if not candidates:
        return None
    by_key = {c["key"]: c for c in candidates}
    listing = "\n".join(
        f'- {c["key"]}: {c["title"]} (due {c["due_date"] or "no date"}, '
        f'priority {c["priority"] or "normal"}, default {c["minutes"]} min)'
        for c in candidates
    )
    carry = f"\nYesterday's next focus: {next_focus}\n" if next_focus else ""
    prompt = (
        "You are planning one student's day. Pick and order items from this "
        "list only; never invent items. Reply with JSON only.\n"
        f"{carry}"
        f"Candidates:\n{listing}\n"
        'Reply format: {"items":[{"key":"task:3","minutes":45}]}\n'
        "Use only the keys above. Set minutes between 15 and 120."
    )
    for _attempt in range(2):  # one retry when the JSON is unusable
        raw = ai_client.generate_json(prompt)
        cleaned = _clean_ai_items(raw, by_key)
        if cleaned is not None:
            record_generation(db, user_id, "plan")
            db.commit()
            return cleaned
    return None


def _order(
    db: Session, user_id: int, day: date, candidates: list[dict]
) -> tuple[list[dict], bool]:
    """AI order when the provider and the plan budget allow it, else rule order."""
    if ai_client.ai_available() and budget_allows(db, user_id):
        ordered = _ai_order(db, user_id, candidates, _latest_next_focus(db, user_id, day))
        if ordered is not None:
            return ordered, True
    return candidates, False


# ---------------------------------------------------------------------------
# Busy time, planner rows, inputs
# ---------------------------------------------------------------------------


def busy_intervals(
    db: Session, user_id: int, day: date, exclude_ids: list[int] | tuple = ()
) -> list[tuple[int, int]]:
    """Minutes the day is not free: timetable, calendar events, owner blocks.

    ``exclude_ids`` drops planner rows that a proposal would replace, so the
    proposal sees the time they would free.
    """
    busy: list[tuple[int, int]] = []
    weekday = day.weekday()
    for ev in (
        db.query(ScheduleEvent)
        .filter(
            ScheduleEvent.user_id == user_id,
            ScheduleEvent.day_of_week == weekday,
            ScheduleEvent.start_time.isnot(None),
            ScheduleEvent.end_time.isnot(None),
        )
        .all()
    ):
        busy.append((_time_to_minutes(ev.start_time), _time_to_minutes(ev.end_time)))
    # One-off calendar events (now in the DeepTutor calendar store; the
    # calendar branch retired the legacy events table). Single-owner app:
    # every timed occurrence on ``day`` counts, converted into the owner's
    # zone. The window spans the day so multi-day spans clip in below.
    # ``occurrences`` returns the wire shape: timed start/end are UTC
    # strings (``Instance.start``), so parse them back to instants.
    tzid = _owner_tzid()
    local_tz = zone(tzid)
    window_start = datetime.combine(day, time.min, tzinfo=local_tz)
    window_end = window_start + timedelta(days=1)
    try:
        occurrences = get_calendar_store().occurrences(
            window_start, window_end, tzid
        )["occurrences"]
    except Exception:
        occurrences = []
    for occ in occurrences:
        if occ.all_day:
            continue
        start_dt = parse_instant(occ.start).astimezone(local_tz)
        end_dt = parse_instant(occ.end).astimezone(local_tz)
        start_day = datetime.combine(day, time.min)
        end_bound = start_day + timedelta(days=1)
        lo = max(start_dt.replace(tzinfo=None), start_day)
        hi = min(end_dt.replace(tzinfo=None), end_bound)
        if hi > lo:
            busy.append((lo.hour * 60 + lo.minute, hi.hour * 60 + hi.minute))
    owner_rows = db.query(DailyScheduleItem).filter(
        DailyScheduleItem.user_id == user_id, DailyScheduleItem.date == day
    )
    if exclude_ids:
        owner_rows = owner_rows.filter(DailyScheduleItem.id.notin_(list(exclude_ids)))
    for item in owner_rows.all():
        parsed = parse_time_range(item.time_range)
        if parsed is not None:
            busy.append(parsed)
    return busy


def _replaceable(db: Session, user_id: int, day: date) -> list[DailyScheduleItem]:
    """Planner rows a new plan may replace: undone and not locked by an edit."""
    return (
        db.query(DailyScheduleItem)
        .filter(
            DailyScheduleItem.user_id == user_id,
            DailyScheduleItem.date == day,
            DailyScheduleItem.source_type.isnot(None),
            DailyScheduleItem.done.is_(False),
            DailyScheduleItem.locked.isnot(True),
        )
        .all()
    )


def _kept_rows(db: Session, user_id: int, day: date) -> list[DailyScheduleItem]:
    """Planner rows a new plan keeps: done, or locked by an edit."""
    return (
        db.query(DailyScheduleItem)
        .filter(
            DailyScheduleItem.user_id == user_id,
            DailyScheduleItem.date == day,
            DailyScheduleItem.source_type.isnot(None),
            or_(DailyScheduleItem.done.is_(True), DailyScheduleItem.locked.is_(True)),
        )
        .all()
    )


def _inputs(db: Session, user_id: int, day: date) -> dict:
    """Everything a plan depends on. No model call, no write."""
    replace = _replaceable(db, user_id, day)
    kept = _kept_rows(db, user_id, day)
    busy = busy_intervals(db, user_id, day, exclude_ids=[r.id for r in replace])
    replaced = [(*parsed, r.activity) for r in replace if (parsed := parse_time_range(r.time_range)) is not None]
    prefs = get_preferences(db, user_id)
    kept_minutes = sum(
        parsed[1] - parsed[0]
        for r in kept
        if (parsed := parse_time_range(r.time_range)) is not None
    )
    return {
        "candidates": _gather_candidates(db, user_id, day),
        "busy": busy,
        # Every row on the day: the planner rows a plan replaces still overlap each other.
        "stored": [(s, e, "Fixed time") for s, e in busy] + replaced,
        "replace_ids": [r.id for r in replace],
        "replace": [(r.id, r.activity, r.source_type, r.source_id, r.time_range) for r in replace],
        "kept": [(r.id, r.source_type, r.source_id, r.time_range, bool(r.locked)) for r in kept],
        "kept_keys": {f"{r.source_type}:{r.source_id}" for r in kept},
        # Planned study already on the day counts against the same cap.
        "kept_minutes": kept_minutes,
        "prefs": {
            field: prefs[field]
            for field in ("work_start", "work_end", "max_daily_study_minutes", "workload_tolerance")
        },
    }


def _fingerprint(day: date, inputs: dict) -> str:
    """Changes when a deadline, a finished task, an edit, a busy block or a planning preference changes."""
    return intel_state.fingerprint(
        {
            "day": day.isoformat(),
            "candidates": [
                [c["key"], c["minutes"], c["due_date"].isoformat() if c["due_date"] else None,
                 c["priority"], c["title"]]
                for c in inputs["candidates"]
            ],
            "busy": sorted(inputs["busy"]),
            "replace": inputs["replace"],
            "kept": inputs["kept"],
            "prefs": inputs["prefs"],
        }
    )


# ---------------------------------------------------------------------------
# Placement (plain code — the AI never sets times)
# ---------------------------------------------------------------------------


def _hhmm(text: str) -> int:
    """'HH:MM' to minutes from midnight. Preference values are validated before they reach here."""
    hours, minutes = text.split(":")
    return int(hours) * 60 + int(minutes)


def _window(day: date, prefs: dict) -> tuple[int, int]:
    """The owner's work hours (work_start..work_end); for today, no earlier than now."""
    start = _hhmm(prefs["work_start"])
    end = _hhmm(prefs["work_end"])
    if day == local_today():
        now = datetime.now(owner_zone())
        rounded = now.hour * 60 + ((now.minute + 14) // 15) * 15
        start = max(start, rounded)
    return start, end


def _budget_minutes(prefs: dict, kept_minutes: int) -> int:
    """Planned study minutes still allowed today: the cap times the workload percent, less kept rows."""
    allowed = prefs["max_daily_study_minutes"] * WORKLOAD_PERCENT[prefs["workload_tolerance"]] // 100
    return max(0, allowed - kept_minutes)


def _place(
    ordered: list[dict],
    busy: list[tuple[int, int]],
    window: tuple[int, int],
    budget: int | None = None,
) -> tuple[list[tuple[dict, int, int]], list[dict]]:
    """Place ordered items into free gaps inside ``window``, using at most ``budget`` planned minutes.

    Returns (placed as (candidate, start, end), unscheduled). Each unscheduled
    item carries ``blocked_by``: ``"budget"`` (with ``left``, the minutes still
    allowed) or ``"window"``.
    """
    window_start, window_end = window
    cursor = window_start
    placed: list[tuple[dict, int, int]] = []
    unscheduled: list[dict] = []
    spans = sorted(busy)
    used = 0
    for candidate in ordered:
        minutes = candidate["minutes"]
        if budget is not None and used + minutes > budget:
            unscheduled.append({**candidate, "blocked_by": "budget", "left": budget - used})
            continue
        start = cursor
        while True:
            end = start + minutes
            if end > window_end:
                break
            conflict = next(
                (b for b in spans if start < b[1] and b[0] < end), None
            )
            if conflict is None:
                break
            start = conflict[1] + _GAP_MINUTES
        end = start + minutes
        if end > window_end:
            unscheduled.append({**candidate, "blocked_by": "window"})
            continue
        placed.append((candidate, start, end))
        spans.append((start, end))
        spans.sort()
        used += minutes
        cursor = end + _GAP_MINUTES
    return placed, unscheduled


def _reason(candidate: dict, day: date) -> str:
    """Why this block is in the plan, in words the owner can check."""
    if candidate["source_type"] == "review":
        return "Topics due for review"
    due = candidate["due_date"]
    if candidate["source_type"] == "exam":
        return f"Exam on {due.isoformat()}, {(due - day).days} days away"
    if due is None:
        base = "No deadline"
    elif due < day:
        base = f"Overdue since {due.isoformat()}"
    elif due == day:
        base = "Due today"
    else:
        base = f"Due {due.isoformat()}, {(due - day).days} days away"
    if candidate["priority"]:
        base += f"; {candidate['priority']} priority"
    return base


def _blocked_reason(candidate: dict, prefs: dict) -> str:
    """Why an item is unscheduled, naming the preference that blocked it."""
    if candidate["blocked_by"] == "budget":
        tolerance = prefs["workload_tolerance"]
        return (
            f"Daily study limit: {candidate['left']} more planned minutes allowed today "
            f"(max_daily_study_minutes {prefs['max_daily_study_minutes']}; "
            f"workload_tolerance {tolerance} plans up to {WORKLOAD_PERCENT[tolerance]}% of it)"
        )
    return (
        f"No free {candidate['minutes']}-minute gap in your work hours "
        f"{prefs['work_start']}-{prefs['work_end']} (work_start, work_end) "
        "after timetable, events and kept blocks"
    )


def _outcome(day: date, inputs: dict, ordered: list[dict]) -> dict:
    """Place the ordered items around the busy time and assess the result, under the owner's limits."""
    prefs = inputs["prefs"]
    window = _window(day, prefs)
    budget = _budget_minutes(prefs, inputs["kept_minutes"])
    todo = [c for c in ordered if c["key"] not in inputs["kept_keys"]]
    placed, unscheduled = _place(todo, inputs["busy"], window, budget)
    feasibility = assess(
        window=window,
        fixed=[(s, e, "Fixed time") for s, e in inputs["busy"]],
        placed=[(s, e, c["title"]) for c, s, e in placed],
        unscheduled=[(c["title"], c["minutes"]) for c in unscheduled],
        stored=inputs["stored"],
        budget=budget,
    )
    for candidate in unscheduled:
        candidate["reason"] = _blocked_reason(candidate, prefs)
    return {"placed": placed, "unscheduled": unscheduled, "feasibility": feasibility}


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------


def _row_payload(item: DailyScheduleItem) -> dict:
    return {
        "id": item.id,
        "time_range": item.time_range,
        "activity": item.activity,
        "category": item.category,
        "done": bool(item.done),
        "source_type": item.source_type,
        "source_id": item.source_id,
    }


def _result(day: date, ai_used: bool, scheduled: list[dict], unscheduled: list[dict], feasibility: dict) -> dict:
    return {
        "date": day.isoformat(),
        "ai_used": ai_used,
        "scheduled": scheduled,
        "unscheduled": unscheduled,
        "feasibility": feasibility,
    }


def _proposal_key(day: date) -> str:
    return f"day:{day.isoformat()}"


def _public(payload: dict) -> dict:
    """The proposal as the API shows it (``ai_used`` stays internal)."""
    return {k: v for k, v in payload.items() if k != "ai_used"}


def _delete_planner_rows(db: Session, user_id: int, ids: list[int]) -> None:
    """Delete planner rows by id, re-checking that they are still undone and unlocked."""
    if not ids:
        return
    rows = (
        db.query(DailyScheduleItem)
        .filter(
            DailyScheduleItem.user_id == user_id,
            DailyScheduleItem.id.in_(ids),
            DailyScheduleItem.done.is_(False),
            DailyScheduleItem.locked.isnot(True),
        )
        .all()
    )
    for row in rows:
        db.delete(row)
    db.flush()


def _proposal_payload(day: date, inputs: dict, out: dict, ai_used: bool, fingerprint: str) -> dict:
    blocks = [
        {
            "activity": c["title"],
            "time_range": f"{fmt(s)}-{fmt(e)}",
            "source_type": c["source_type"],
            "source_id": c["source_id"],
            "minutes": e - s,
            "reason": _reason(c, day),
            "locked": False,
        }
        for c, s, e in out["placed"]
    ]
    removed = []
    for _id, activity, source_type, source_id, time_range in inputs["replace"]:
        parsed = parse_time_range(time_range)
        removed.append(
            {
                "activity": activity,
                "time_range": time_range,
                "source_type": source_type,
                "source_id": source_id,
                "minutes": parsed[1] - parsed[0] if parsed else 0,
                "reason": "Replaced by the new plan",
                "locked": False,
            }
        )
    model = DayPlanProposal(
        date=day,
        status="proposed",
        blocks=blocks,
        unscheduled=[
            {"label": c["title"], "minutes": c["minutes"], "reason": c["reason"]}
            for c in out["unscheduled"]
        ],
        feasibility=out["feasibility"],
        diff={
            "added": blocks,
            "removed": removed,
            "kept_locked": sum(1 for kept in inputs["kept"] if kept[4]),
        },
        input_fingerprint=fingerprint,
        created_at=datetime.now(timezone.utc).replace(tzinfo=None),
    )
    return {**model.model_dump(mode="json"), "ai_used": ai_used}


def plan_day(db: Session, user_id: int, day: date | None = None, mode: str = "apply") -> dict:
    """Build the planner blocks for ``day``.

    ``mode="apply"`` replaces the undone, unlocked planner rows of ``day``.
    ``mode="propose"`` stores the same plan as a proposal and writes no schedule row.
    Done rows, locked rows, and owner-created rows are never replaced.
    """
    if mode not in ("apply", "propose"):
        raise ValueError(f"unknown plan mode: {mode}")
    day = day or local_today()
    inputs = _inputs(db, user_id, day)
    ordered, ai_used = _order(db, user_id, day, inputs["candidates"])
    out = _outcome(day, inputs, ordered)

    if mode == "propose":
        payload = _proposal_payload(day, inputs, out, ai_used, _fingerprint(day, inputs))
        intel_state.put_state(
            db,
            user_id,
            PROPOSAL_KIND,
            _proposal_key(day),
            status="proposed",
            fingerprint=payload["input_fingerprint"],
            payload=payload,
        )
        db.commit()
        return _public(payload)

    _delete_planner_rows(db, user_id, inputs["replace_ids"])
    created: list[tuple[DailyScheduleItem, dict]] = []
    for candidate, start, end in out["placed"]:
        row = DailyScheduleItem(
            user_id=user_id,
            date=day,
            time_range=f"{fmt(start)}-{fmt(end)}",
            activity=candidate["title"],
            category="Study Time",
            source_type=candidate["source_type"],
            source_id=candidate["source_id"],
            done=False,
            locked=False,
        )
        db.add(row)
        created.append((row, candidate))
    intel_state.delete_state(db, user_id, PROPOSAL_KIND, _proposal_key(day))  # a newer plan supersedes it
    db.commit()
    for row, _candidate in created:
        db.refresh(row)
    return _result(
        day,
        ai_used,
        [{**_row_payload(row), "reason": _reason(candidate, day)} for row, candidate in created],
        [
            {
                "key": c["key"],
                "source_type": c["source_type"],
                "source_id": c["source_id"],
                "title": c["title"],
                "minutes": c["minutes"],
                "label": c["title"],
                "reason": c["reason"],
            }
            for c in out["unscheduled"]
        ],
        out["feasibility"],
    )


def get_proposal(db: Session, user_id: int, day: date | None = None) -> dict | None:
    """The stored proposal for ``day`` (any status), or None.

    ``is_current`` is true while the stored input fingerprint still matches the current inputs.
    """
    day = day or local_today()
    row = intel_state.get_state(db, user_id, PROPOSAL_KIND, _proposal_key(day))
    payload = intel_state.payload_of(row) if row is not None else None
    if payload is None:
        return None
    current = _fingerprint(day, _inputs(db, user_id, day))
    return {**_public(payload), "is_current": payload["input_fingerprint"] == current}


def accept_plan(db: Session, user_id: int, day: date | None = None) -> dict:
    """Apply the pending proposal for ``day``.

    Raises ``ValueError`` when no proposal is pending, or when the inputs
    changed since it was proposed (the route turns both into 409).
    """
    day = day or local_today()
    row = intel_state.get_state(db, user_id, PROPOSAL_KIND, _proposal_key(day))
    payload = intel_state.payload_of(row) if row is not None else None
    if row is None or payload is None or row.status != "proposed":
        raise ValueError("There is no proposed plan for this day")
    inputs = _inputs(db, user_id, day)
    if _fingerprint(day, inputs) != row.fingerprint:
        raise ValueError("Inputs changed since this plan was proposed; propose again")

    _delete_planner_rows(db, user_id, inputs["replace_ids"])
    created: list[tuple[DailyScheduleItem, str]] = []
    for block in payload["blocks"]:
        item = DailyScheduleItem(
            user_id=user_id,
            date=day,
            time_range=block["time_range"],
            activity=block["activity"],
            category="Study Time",
            source_type=block["source_type"],
            source_id=block["source_id"],
            done=False,
            locked=False,
        )
        db.add(item)
        created.append((item, block["reason"]))
    payload["status"] = "applied"
    intel_state.put_state(
        db,
        user_id,
        PROPOSAL_KIND,
        _proposal_key(day),
        status="applied",
        fingerprint=row.fingerprint,
        payload=payload,
    )
    db.commit()
    for item, _reason_text in created:
        db.refresh(item)
    return _result(
        day,
        bool(payload.get("ai_used")),
        [{**_row_payload(item), "reason": why} for item, why in created],
        payload["unscheduled"],
        payload["feasibility"],
    )


def reject_plan(db: Session, user_id: int, day: date | None = None) -> dict:
    """Drop the pending proposal for ``day``. Writes no schedule row.

    Raises ``ValueError`` when no proposal is pending.
    """
    day = day or local_today()
    row = intel_state.get_state(db, user_id, PROPOSAL_KIND, _proposal_key(day))
    payload = intel_state.payload_of(row) if row is not None else None
    if row is None or payload is None or row.status != "proposed":
        raise ValueError("There is no proposed plan for this day")
    payload["status"] = "rejected"
    intel_state.put_state(
        db,
        user_id,
        PROPOSAL_KIND,
        _proposal_key(day),
        status="rejected",
        fingerprint=row.fingerprint,
        payload=payload,
    )
    db.commit()
    return _public(payload)


def _review_payload(row: DayReview) -> dict:
    return {
        "date": row.date.isoformat(),
        "summary": row.summary or "",
        "next_focus": row.next_focus or "",
        # Learning journal: legacy rows may carry NULLs.
        "learned": (
            row.learned if isinstance(row.learned, str) else ""
        ),
        "edited": row.edited is True,
        "ai_used": bool(row.ai_used),
    }


def review_day(db: Session, user_id: int, day: date | None = None) -> dict:
    """Write (or overwrite) today's review row from schedule + pomodoros.

    Learning journal rule: a row the owner edited (``edited=True``) is
    returned unchanged — the model is never called and the owner's summary,
    next focus, and learned note are never overwritten. ``learned`` is
    owner-written only, so the automatic path never touches it either.
    """
    day = day or local_today()

    existing = (
        db.query(DayReview)
        .filter(DayReview.user_id == user_id, DayReview.date == day)
        .first()
    )
    if existing is not None and bool(existing.edited):
        return _review_payload(existing)

    rows = (
        db.query(DailyScheduleItem)
        .filter(DailyScheduleItem.user_id == user_id, DailyScheduleItem.date == day)
        .order_by(DailyScheduleItem.time_range.asc(), DailyScheduleItem.id.asc())
        .all()
    )
    done_count = sum(1 for r in rows if r.done)
    first_unfinished = next((r.activity for r in rows if not r.done), "")

    start = datetime.combine(day, time.min)
    end = start + timedelta(days=1)
    focus_minutes = sum(
        p.duration_minutes or 0
        for p in db.query(PomodoroSession)
        .filter(
            PomodoroSession.user_id == user_id,
            PomodoroSession.start_time >= start,
            PomodoroSession.start_time < end,
            PomodoroSession.completed.is_(True),
        )
        .all()
    )

    summary = f"Done {done_count} of {len(rows)}."
    if focus_minutes:
        summary += f" Focused {focus_minutes} minutes."
    next_focus = first_unfinished or ""
    ai_used = False

    if ai_client.ai_available() and budget_allows(db, user_id):
        listing = "\n".join(
            f'- {"done" if r.done else "not done"}: {r.activity} ({r.time_range})'
            for r in rows
        ) or "- (nothing scheduled)"
        prompt = (
            "You are closing one student's day. Reply with JSON only.\n"
            f"Schedule:\n{listing}\n"
            f"Completed pomodoro minutes: {focus_minutes}\n"
            'Reply format: {"summary":"...","next_focus":"..."}\n'
            "summary: one or two sentences on what got done. "
            "next_focus: the single most important unfinished item for "
            "tomorrow, or an empty string if everything is done."
        )
        raw = ai_client.generate_json(prompt)
        if isinstance(raw, dict) and isinstance(raw.get("summary"), str) and raw["summary"].strip():
            summary = raw["summary"].strip()
            nf = raw.get("next_focus")
            next_focus = nf.strip() if isinstance(nf, str) else next_focus
            ai_used = True
            record_generation(db, user_id, "plan")

    # Reuse the row fetched above (unedited at most); `learned` is
    # owner-written only and is deliberately left untouched here.
    if existing is None:
        existing = DayReview(user_id=user_id, date=day)
        db.add(existing)
    existing.summary = summary
    existing.next_focus = next_focus
    existing.ai_used = ai_used
    db.commit()
    db.refresh(existing)

    return _review_payload(existing)
