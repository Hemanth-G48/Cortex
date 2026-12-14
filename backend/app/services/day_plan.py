"""Phase 0 daily loop — plan a day and review it.

Morning: ``plan_day`` gathers candidates (open tasks, assignments due soon,
exams coming up, due reviews), optionally lets the configured LLM pick and
order them through ``ai_client.generate_json``, then plain code places them
into free time around the weekly timetable, one-off events, and blocks the
owner already made. The AI may only pick from the gathered list — it can
never invent work or clashing times.

Evening: ``review_day`` summarises the day's schedule rows plus completed
pomodoro minutes and stores one ``DayReview`` row whose ``next_focus``
carries into tomorrow's plan.

Two ideas only (no code copied): DeepTutor's learning-journal pattern
(summary + next_focus between sessions) and its structured-retry idea
(ask once more when the model's JSON is unusable).
"""

from __future__ import annotations

import json
from datetime import date, datetime, time, timedelta

from sqlalchemy.orm import Session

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
from app.services import ai_client
from app.services.deeptutor.calendar.recurrence import parse_instant, zone
from app.services.deeptutor.calendar.store import get_calendar_store
from app.services.kb.budget import budget_allows, record_generation
from app.services.kb.revision import due_reviews
from app.services.schedule_catalog import parse_time_range

# shortcut: fixed day window 08:00-22:00 (90% of days fit; make configurable later)
_DAY_START = 8 * 60
_DAY_END = 22 * 60
_GAP_MINUTES = 10
_MAX_ITEMS = 8

_DEFAULT_MINUTES = {"task": 45, "assignment": 60, "exam": 60, "review": 30}
_PRIORITY_RANK = {"High": 0, "Medium": 1, "Low": 2}


def _fmt(minutes: int) -> str:
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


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
                    "minutes": a.time_estimate or _DEFAULT_MINUTES["assignment"],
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


# ---------------------------------------------------------------------------
# Placement (plain code — the AI never sets times)
# ---------------------------------------------------------------------------


def _busy_intervals(db: Session, user_id: int, day: date) -> list[tuple[int, int]]:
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
    for item in (
        db.query(DailyScheduleItem)
        .filter(DailyScheduleItem.user_id == user_id, DailyScheduleItem.date == day)
        .all()
    ):
        parsed = parse_time_range(item.time_range)
        if parsed is not None:
            busy.append(parsed)
    return busy


def _place(
    ordered: list[dict], busy: list[tuple[int, int]], day: date
) -> tuple[list[tuple[dict, str]], list[dict]]:
    """Place ordered items into free gaps. Returns (placed, unscheduled)."""
    cursor = _DAY_START
    if day == date.today():
        now = datetime.now()
        rounded = now.hour * 60 + ((now.minute + 14) // 15) * 15
        cursor = max(cursor, rounded)

    placed: list[tuple[dict, str]] = []
    unscheduled: list[dict] = []
    spans = sorted(busy)
    for candidate in ordered:
        minutes = candidate["minutes"]
        start = cursor
        while True:
            end = start + minutes
            if end > _DAY_END:
                break
            conflict = next(
                (b for b in spans if start < b[1] and b[0] < end), None
            )
            if conflict is None:
                break
            start = conflict[1] + _GAP_MINUTES
        end = start + minutes
        if end > _DAY_END:
            unscheduled.append(candidate)
            continue
        placed.append((candidate, f"{_fmt(start)}-{_fmt(end)}"))
        spans.append((start, end))
        spans.sort()
        cursor = end + _GAP_MINUTES
    return placed, unscheduled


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


def plan_day(db: Session, user_id: int, day: date | None = None) -> dict:
    """Build (or rebuild) the planner blocks for ``day``.

    Re-planning deletes only that day's undone planner rows; the owner's
    rows and done rows are never touched, and a key already present on a
    done row is not added again.
    """
    day = day or date.today()

    # Clear stale undone planner rows first so busy-time sees only kept rows.
    stale = (
        db.query(DailyScheduleItem)
        .filter(
            DailyScheduleItem.user_id == user_id,
            DailyScheduleItem.date == day,
            DailyScheduleItem.source_type.isnot(None),
            DailyScheduleItem.done.is_(False),
        )
        .all()
    )
    for row in stale:
        db.delete(row)
    db.flush()

    done_keys = {
        f"{r.source_type}:{r.source_id}"
        for r in db.query(DailyScheduleItem)
        .filter(
            DailyScheduleItem.user_id == user_id,
            DailyScheduleItem.date == day,
            DailyScheduleItem.done.is_(True),
            DailyScheduleItem.source_type.isnot(None),
        )
        .all()
    }

    candidates = _gather_candidates(db, user_id, day)
    next_focus = _latest_next_focus(db, user_id, day)

    ordered = None
    ai_used = False
    if ai_client.ai_available() and budget_allows(db, user_id):
        ordered = _ai_order(db, user_id, candidates, next_focus)
        ai_used = ordered is not None
    if ordered is None:
        ordered = candidates

    # Never add a key twice: drop anything already done today.
    ordered = [c for c in ordered if c["key"] not in done_keys]

    busy = _busy_intervals(db, user_id, day)
    placed, unscheduled = _place(ordered, busy, day)

    created: list[DailyScheduleItem] = []
    for candidate, time_range in placed:
        row = DailyScheduleItem(
            user_id=user_id,
            date=day,
            time_range=time_range,
            activity=candidate["title"],
            category="Study Time",
            source_type=candidate["source_type"],
            source_id=candidate["source_id"],
            done=False,
        )
        db.add(row)
        created.append(row)
    db.commit()
    for row in created:
        db.refresh(row)

    return {
        "date": day.isoformat(),
        "ai_used": ai_used,
        "scheduled": [_row_payload(r) for r in created],
        "unscheduled": [
            {
                "key": c["key"],
                "source_type": c["source_type"],
                "source_id": c["source_id"],
                "title": c["title"],
                "minutes": c["minutes"],
            }
            for c in unscheduled
        ],
    }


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
    day = day or date.today()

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
