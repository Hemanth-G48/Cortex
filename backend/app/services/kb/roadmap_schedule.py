"""Roadmap → Study Schedule service.

Turns a generated personalised roadmap (``LearningPlan`` + ``LearningTask``
rows) into a day-by-day study plan honouring HOW the learner wants to study.
The user picks one of these modes when they create the plan:

* ``daily_hours``     — pack tasks into days up to N focused hours/day.
* ``modules_per_day`` — pack up to N tasks/modules per day (times still shown).
* ``time_slots``      — pack tasks into fixed daily time slots
                        (e.g. ``07:00-08:00, 20:00-21:00``).
* ``hybrid``          — both an hours budget AND a per-day module cap.
* ``ai_instruction``  — the learner describes their routine in free text
                        (\"1 hour daily at 7am, 2 hours on weekends…\") and the
                        AI assigns tasks to days. Deterministic fallback when
                        AI is unavailable.

Rules that keep it honest and instant:

* **Scheduling is an EXPLICIT user action** — building it calls the AI only
  in ``ai_instruction`` mode. Reading a stored schedule is read-only and
  NEVER calls the LLM (page loads stay instant).
* **Only real roadmap tasks are scheduled** (by ``task_id``) — nothing is
  invented, and completed tasks are skipped (they show up in the stats).
* A ``fingerprint`` of ``(task id, done)`` is stored so the UI can cheaply
  flag the schedule as **stale** when progress changed — without
  regenerating. Regeneration is always manual.
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
from datetime import date, timedelta

from sqlalchemy.orm import Session

from app.services.kb.day_window import local_today
from app.models import LearningPlan, LearningTask
from app.services.ai_client import ai_available, generate_json
from app.services.kb.budget import budget_allows, record_generation
from app.services.kb import study_priority, utcnow

logger = logging.getLogger(__name__)

MODES = ("daily_hours", "modules_per_day", "time_slots", "hybrid", "ai_instruction")

DEFAULT_DAILY_HOURS = 1.0
DEFAULT_MODULES_PER_DAY = 5
# Safety cap: never cram more than this many tasks into a single day (a day
# with 200 tiny review items is not a plan).
MAX_TASKS_PER_DAY = 12
MINUTES_CAP = 12 * 60  # absolute upper bound for one day's budget
# D24 (default applied by the orchestrator, owner not yet decided): with no explicit availability, plan a
# conservative 60 minutes a day and say so (``availability_assumed``) instead of inventing a timetable.
ASSUMED_DAILY_MINUTES = 60
HORIZON_DAYS = 366  # a schedule looks at most this far ahead for a day with free time

# Fallback minutes when the task has no usable est_time, by resource type.
_DEFAULT_MINUTES = {
    "lab": 60,
    "challenge": 45,
    "module": 40,
    "project": 60,
    "course": 30,
    "reading": 30,
}
_FALLBACK_MINUTES = 30


# ---------------------------------------------------------------------------
# Time helpers
# ---------------------------------------------------------------------------


def parse_est_minutes(est_time: str | None, resource_type: str | None = None) -> int:
    """Parse a task's ``est_time`` string (\"1h\", \"90m\", \"1.5h\", \"2h 30m\")
    into minutes. Falls back to a type-based default when unparseable."""
    text = (est_time or "").strip().lower()
    if text:
        total = 0.0
        for amount, unit in re.findall(r"(\d+(?:\.\d+)?)\s*(h|hr|hrs|hours|m|min|mins|minutes)", text):
            value = float(amount)
            if unit.startswith("h"):
                total += value * 60
            else:
                total += value
        if total > 0:
            return max(5, min(MINUTES_CAP, int(round(total))))
    return _default_minutes(resource_type)


def _default_minutes(resource_type: str | None) -> int:
    key = (resource_type or "").lower()
    return _DEFAULT_MINUTES.get(key, _FALLBACK_MINUTES)


def _parse_slot(slot: str) -> int | None:
    """Parse \"07:00-08:00\" → minutes of focused time (60). None when invalid."""
    m = re.match(r"^\s*(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})\s*$", slot or "")
    if not m:
        return None
    start = int(m.group(1)) * 60 + int(m.group(2))
    end = int(m.group(3)) * 60 + int(m.group(4))
    return max(10, end - start) if end > start else None


def _parse_slots(raw: list[str] | None) -> list[str]:
    out: list[str] = []
    for slot in raw or []:
        if _parse_slot(slot) is not None:
            out.append(slot.strip())
        if len(out) >= 6:
            break
    return out


# ---------------------------------------------------------------------------
# Task loading + fingerprinting
# ---------------------------------------------------------------------------


def _ordered_tasks(db: Session, plan: LearningPlan, *, ranked: bool = False) -> list[LearningTask]:
    """Roadmap order. ``ranked`` reorders inside each phase by the learner-state priority (P6-18).

    Only ``build_schedule`` asks for it: reads and the fingerprint keep the stable roadmap order, so a change in
    learner state never makes a stored schedule look stale.
    """
    tasks = (
        db.query(LearningTask)
        .filter(LearningTask.plan_id == plan.id)
        .order_by(LearningTask.phase.asc(), LearningTask.sort_order.asc(), LearningTask.id.asc())
        .all()
    )
    return _rank(db, plan, tasks)[0] if ranked and tasks else tasks


def _rank(db: Session, plan: LearningPlan, tasks: list[LearningTask]) -> tuple[list[LearningTask], dict[int, dict]]:
    """The tasks in priority order inside each phase, and each task's ``{"score", "reason"}`` (P6-18, P6-22)."""
    priorities = study_priority.task_priorities(db, plan.user_id, tasks)
    return study_priority.order_tasks(tasks, priorities), priorities


def _fingerprint(tasks: list[LearningTask]) -> str:
    """Hash of (id, done) so any progress change makes the schedule stale."""
    body = "|".join(f"{t.id}:{int(bool(t.done))}" for t in tasks)
    return hashlib.sha1(body.encode("utf-8")).hexdigest()[:12]


def _task_minutes(task: LearningTask) -> int:
    return parse_est_minutes(task.est_time, task.resource_type)


# ---------------------------------------------------------------------------
# Deterministic bucketing
# ---------------------------------------------------------------------------


def _day_task_dict(task: LearningTask, marks: dict | None = None) -> dict:
    return {
        **(marks or {}),
        "task_id": task.id,
        "phase": task.phase,
        "phase_title": task.phase_title,
        "title": task.title,
        "est_time": task.est_time or "",
        "minutes": _task_minutes(task),
        "resource_title": task.resource_title,
        "resource_url": task.resource_url,
        "resource_type": task.resource_type,
        "done": bool(task.done),
    }


def _bucket(
    tasks: list[LearningTask],
    *,
    budget_minutes: int | None = None,
    max_per_day: int | None = None,
    capacity=None,
    pinned: dict[int, list[LearningTask]] | None = None,
) -> list[tuple[int, list[LearningTask]]]:
    """Pack ordered tasks into days: ``[(day_offset, tasks)]``, offset 0 being today.

    ``pinned`` (P6-20) maps a day offset to tasks that must stay on that day (the learner edited them); they use
    that day's minutes first and the rest are packed around them.

    ``capacity(offset)`` (P6-19) is that day's free minutes after the learner's commitments; a day with none is
    skipped. Without it every day has ``budget_minutes``. A task longer than a whole day still gets a day to itself.
    """
    days: list[tuple[int, list[LearningTask]]] = []
    pinned = pinned or {}
    last_pin = max(pinned, default=-1)
    offset, i = 0, 0
    while i < len(tasks) or offset <= last_pin:
        if offset > HORIZON_DAYS:
            raise ValueError("No free study time found in the next year — check your commitments")
        cap = budget_minutes if capacity is None else capacity(offset)
        if cap is not None and cap <= 0 and offset not in pinned:
            offset += 1
            continue
        current: list[LearningTask] = list(pinned.get(offset, []))
        minutes = sum(_task_minutes(t) for t in current)
        while i < len(tasks):
            m = _task_minutes(tasks[i])
            if current and ((cap is not None and minutes + m > cap) or (max_per_day is not None and len(current) >= max_per_day)):
                break
            current.append(tasks[i])
            minutes += m
            i += 1
        if current:
            days.append((offset, current))
        offset += 1
    return days


def _buckets_for_mode(
    tasks: list[LearningTask], mode: str, params: dict, capacity=None, pinned=None
) -> list[tuple[int, list[LearningTask]]]:
    if mode == "modules_per_day":
        # Assumed availability (D24) also bounds the minutes; an explicit module count does not.
        budget = params["budget_minutes"] if params["availability_assumed"] else None
        return _bucket(tasks, budget_minutes=budget, max_per_day=params["modules_per_day"], capacity=capacity, pinned=pinned)
    if mode == "hybrid":
        return _bucket(
            tasks,
            budget_minutes=params["budget_minutes"],
            max_per_day=params["modules_per_day"],
            capacity=capacity,
            pinned=pinned,
        )
    # daily_hours + time_slots both pack by time budget.
    return _bucket(tasks, budget_minutes=params["budget_minutes"], max_per_day=MAX_TASKS_PER_DAY, capacity=capacity, pinned=pinned)


def _free_windows(slots: list[str], busy: list[tuple[int, int]]) -> list[tuple[int, int]]:
    """The explicit slots minus the minutes that overlap a commitment (windows under 10 minutes dropped)."""
    out: list[tuple[int, int]] = []
    for slot in slots:
        m = re.match(r"^\s*(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})\s*$", slot)
        pieces = [(int(m.group(1)) * 60 + int(m.group(2)), int(m.group(3)) * 60 + int(m.group(4)))]
        for lo, hi in busy:
            cut: list[tuple[int, int]] = []
            for a, b in pieces:
                if hi <= a or lo >= b:
                    cut.append((a, b))
                    continue
                if lo > a:
                    cut.append((a, lo))
                if hi < b:
                    cut.append((hi, b))
            pieces = cut
        out.extend(p for p in pieces if p[1] - p[0] >= 10)
    return out


def _fmt_window(a: int, b: int) -> str:
    return f"{a // 60:02d}:{a % 60:02d}-{b // 60:02d}:{b % 60:02d}"


def _day_free(db: Session, user_id: int, offset: int, mode: str, params: dict) -> tuple[int, list[str]]:
    """(free minutes, free slot strings) for the day ``offset`` days from today, after existing commitments (P6-19).

    Commitments come from ``day_plan.busy_intervals``: the weekly timetable, calendar events and blocks already on
    that day. In ``time_slots`` mode the day offers the explicit slots minus those commitments; in the other modes
    the budget is capped by the free time of the waking day (08:00-22:00).
    """
    from app.services.day_plan import DAY_END, DAY_START, busy_intervals

    busy = busy_intervals(db, user_id, local_today() + timedelta(days=offset))
    if mode == "time_slots":
        windows = _free_windows(params["time_slots"], busy)
        return sum(b - a for a, b in windows), [_fmt_window(a, b) for a, b in windows]
    free = _free_windows([_fmt_window(DAY_START, DAY_END)], busy)
    return min(params["budget_minutes"] if params["budget_minutes"] else MINUTES_CAP, sum(b - a for a, b in free)), []


def _days_payload(
    buckets: list[tuple[int, list[LearningTask]]],
    slots: list[str],
    day_slots: dict[int, list[str]] | None = None,
    marks: dict[int, dict] | None = None,
) -> list[dict]:
    start = local_today()
    out: list[dict] = []
    for index, (offset, tasks) in enumerate(buckets, start=1):
        d = start + timedelta(days=offset)
        day_tasks = [_day_task_dict(t, (marks or {}).get(t.id)) for t in tasks]
        total = sum(t["minutes"] for t in day_tasks)
        out.append(
            {
                "day": index,
                "date": d.isoformat(),
                "label": d.strftime("%a, %b %-d"),
                "total_minutes": total,
                "slots": (day_slots or {}).get(offset, slots),
                "tasks": day_tasks,
            }
        )
    return out


# ---------------------------------------------------------------------------
# AI instruction mode
# ---------------------------------------------------------------------------


def _ai_days_payload(
    db: Session, plan: LearningPlan, tasks: list[LearningTask], instruction: str, marks: dict[int, dict] | None = None
) -> list[dict]:
    """Ask the AI to assign task ids to days from the learner's routine.

    Strict validation: the AI may only reference existing task ids, each task
    is scheduled exactly once, and phase order is preserved (a later-phase
    task never lands on an earlier day than an earlier-phase one). Any
    violation degrades gracefully to the deterministic fallback.
    """
    lines = [
        f"[{t.id}] P{t.phase} {t.phase_title or ''} — {t.title} ({t.est_time or '~30m'})"
        for t in tasks
    ]
    prompt = f"""You are a study-schedule builder. Assign the learner's roadmap tasks to days
based on their stated study routine. Only re-arrange the given tasks — never invent tasks.

LEARNER'S ROUTINE: {instruction}

ROADMAP TASKS (id, phase, title, est time):
{chr(10).join(lines)}

Return ONLY JSON: {{"days": [{{"day": 1, "note": "optional", "task_ids": [1, 2]}}]}}

RULES:
- task_ids must reference ids from the list above.
- Every task must appear in exactly one day.
- Keep phase order: no task may be scheduled on an earlier day than a task from a lower phase.
- Respect the routine's time/module constraints as best you can.
"""
    raw = generate_json(prompt, max_tokens=3000, temperature=0.3)
    if raw is not None:
        record_generation(db, plan.user_id, "plan")
    days_spec = raw.get("days") if isinstance(raw, dict) else None
    if not isinstance(days_spec, list) or not days_spec:
        raise ValueError("AI schedule did not return usable days")

    allowed = {t.id for t in tasks}
    seen: set[int] = set()
    buckets: list[list[LearningTask]] = []
    bucket_notes: list[str] = []  # index-aligned with ``buckets``
    by_id = {t.id: t for t in tasks}
    for spec in days_spec:
        if not isinstance(spec, dict):
            continue
        ids = spec.get("task_ids")
        if not isinstance(ids, list):
            continue
        bucket: list[LearningTask] = []
        for rid in ids:
            tid = int(rid) if isinstance(rid, int) or (isinstance(rid, str) and rid.isdigit()) else None
            if tid is None or tid not in allowed or tid in seen:
                continue
            seen.add(tid)
            bucket.append(by_id[tid])
        if bucket:
            buckets.append(bucket)
            bucket_notes.append(str(spec.get("note") or "").strip()[:200])

    # Any task the AI dropped lands at the end (never silently lost).
    remaining = [t for t in tasks if t.id not in seen]
    if remaining:
        buckets.append(remaining)
        bucket_notes.append("")

    # Phase-order guard: flatten, sort by phase, then re-chunk preserving the
    # day sizes the AI chose (a later-phase task never lands on an earlier day
    # than an earlier-phase one). Notes ride along on the same day indices.
    flat: list[LearningTask] = []
    for bucket in buckets:
        flat.extend(bucket)
    flat.sort(key=lambda t: (t.phase, t.sort_order, t.id))
    sizes = [len(b) for b in buckets]
    re_chunked: list[list[LearningTask]] = []
    cursor = 0
    for size in sizes:
        re_chunked.append(flat[cursor : cursor + size])
        cursor += size
    buckets = [b for b in re_chunked if b]
    days = _days_payload(list(enumerate(buckets)), [], None, marks)
    for day, note in zip(days, bucket_notes):
        if note:
            day["note"] = note
    return days


# ---------------------------------------------------------------------------
# Orchestration
# ---------------------------------------------------------------------------


def _load(plan: LearningPlan) -> dict | None:
    """The stored schedule dict, or None when there is none or it is unreadable."""
    try:
        stored = json.loads(plan.schedule_json or "")
    except (ValueError, TypeError):
        return None
    return stored if isinstance(stored, dict) and isinstance(stored.get("days"), list) else None


def _layout(schedule: dict) -> dict[int, str]:
    return {st["task_id"]: day["date"] for day in schedule.get("days") or [] for st in day.get("tasks") or []}


def _diff(current: dict, new: dict) -> dict:
    """What accepting ``new`` would change in ``current``, by task id."""
    a, b = _layout(current), _layout(new)
    both = sorted(a.keys() & b.keys())
    return {
        "added": sorted(b.keys() - a.keys()),
        "removed": sorted(a.keys() - b.keys()),
        "moved": [{"task_id": t, "from": a[t], "to": b[t]} for t in both if a[t] != b[t]],
        "unchanged": sum(1 for t in both if a[t] == b[t]),
    }


def _store(db: Session, plan: LearningPlan, schedule: dict, missed_ids: list[int]) -> dict:
    """First build: it is the schedule. Later builds: a proposal beside the untouched schedule (P6-21)."""
    current = _load(plan)
    if current is None:
        plan.schedule_json = json.dumps(schedule)
        db.flush()
        return schedule
    diff = _diff(current, schedule)
    current.pop("proposed", None)  # one proposal at a time; asking again replaces it
    if diff["added"] or diff["removed"] or diff["moved"]:
        current["proposed"] = {**schedule, "diff": diff, "missed": missed_ids}
    plan.schedule_json = json.dumps(current)
    db.flush()
    return current


_MARK_KEYS = ("pinned", "rescheduled_from", "missed_count", "reason", "due")


def accept_proposal(db: Session, plan: LearningPlan) -> dict:
    """Apply the proposed schedule (explicit user action). Raises ``ValueError`` when there is none.

    Done tasks stay done. Task details (title, estimate, done) are re-read from the task rows, so edits made after
    the proposal show; a task edited after the proposal keeps the day it has in the schedule being replaced. The
    counters of tasks the proposal rescheduled as missed go up once. One savepoint: a failure changes nothing.
    """
    stored = _load(plan)
    proposal = (stored or {}).get("proposed")
    if not proposal:
        raise ValueError("There is no proposed schedule to accept")
    with db.begin_nested():
        tasks = {t.id: t for t in _ordered_tasks(db, plan)}
        current = _layout(stored)
        made = proposal.get("generated_at") or ""
        today = local_today()
        days = [{**{k: v for k, v in day.items() if k != "tasks"}, "tasks": [
            _day_task_dict(tasks[st["task_id"]], {k: st[k] for k in _MARK_KEYS if k in st})
            for st in day.get("tasks") or [] if st["task_id"] in tasks
        ]} for day in proposal["days"]]
        for t in tasks.values():
            if not (t.user_edited_at and t.user_edited_at.isoformat() > made and not t.done and t.id in current):
                continue
            if date.fromisoformat(current[t.id]) < today:
                continue
            moved = None
            for day in days:
                for st in day["tasks"]:
                    if st["task_id"] == t.id:
                        moved = st
                day["tasks"] = [st for st in day["tasks"] if st["task_id"] != t.id]
            target = next((d for d in days if d["date"] == current[t.id]), None)
            if target is None:
                d = date.fromisoformat(current[t.id])
                target = {"day": 0, "date": d.isoformat(), "label": d.strftime("%a, %b %-d"), "slots": [], "tasks": []}
                days.append(target)
            target["tasks"].append(moved or _day_task_dict(t, {"pinned": True, "reason": "you edited it, so it keeps its day"}))
        days = sorted((d for d in days if d["tasks"]), key=lambda d: d["date"])
        for index, day in enumerate(days, start=1):
            day["day"] = index
            day["total_minutes"] = sum(st["minutes"] for st in day["tasks"])
        for tid in proposal.get("missed") or []:
            if tid in tasks and not tasks[tid].done:
                tasks[tid].missed_count = (tasks[tid].missed_count or 0) + 1
        accepted = _assemble(db, plan, proposal["mode"], proposal["params"], proposal["engine"], days)
        plan.schedule_json = json.dumps(accepted)
        db.flush()
    return accepted


def reject_proposal(db: Session, plan: LearningPlan) -> dict:
    """Drop the proposed schedule and keep the stored one. Raises ``ValueError`` when there is none."""
    stored = _load(plan)
    if not stored or not stored.get("proposed"):
        raise ValueError("There is no proposed schedule to reject")
    stored.pop("proposed")
    plan.schedule_json = json.dumps(stored)
    db.flush()
    return stored


def _stored_dates(plan: LearningPlan) -> dict[int, date]:
    """task_id -> the day it sits on in the stored schedule (empty when there is none). Read-only."""
    try:
        stored = json.loads(plan.schedule_json or "{}")
        return {
            st["task_id"]: date.fromisoformat(day["date"])
            for day in stored.get("days") or []
            for st in day.get("tasks") or []
        }
    except (ValueError, TypeError, KeyError, AttributeError):
        return {}


def build_schedule(db: Session, plan: LearningPlan, **kwargs) -> dict:
    """Build (and store) the day-by-day study schedule for a roadmap.

    Explicit user action — never runs automatically. Keyword arguments: ``mode``, ``daily_hours``,
    ``modules_per_day``, ``time_slots``, ``instruction``. Raises ``ValueError`` when the plan has no roadmap tasks.

    The first build is the schedule. Once a schedule is stored, a rebuild is only a proposal (P6-21): it is kept under
    ``schedule_json["proposed"]`` with a diff, and the stored schedule changes only on ``accept_proposal``. The write
    runs in one savepoint, so a failure leaves the stored schedule exactly as it was. Returns the stored schedule
    (with ``proposed`` when there is one).
    """
    with db.begin_nested():
        return _build_schedule(db, plan, **kwargs)


def _build_schedule(
    db: Session,
    plan: LearningPlan,
    *,
    mode: str = "daily_hours",
    daily_hours: float | None = None,
    modules_per_day: int | None = None,
    time_slots: list[str] | None = None,
    instruction: str | None = None,
) -> dict:
    if mode not in MODES:
        mode = "daily_hours"

    tasks = _ordered_tasks(db, plan)
    if not tasks:
        # No roadmap at all — a discovered-only plan cannot be scheduled.
        raise ValueError("Build the roadmap first — there are no tasks to schedule yet")
    tasks, priorities = _rank(db, plan, tasks)
    todo = [t for t in tasks if not t.done]
    params = _params_for(mode, daily_hours, modules_per_day, time_slots, instruction)
    if not todo:
        # Nothing left to schedule — still store a valid (empty) schedule so
        # the UI shows the finished state instead of an error.
        schedule = {
            "plan_id": plan.id,
            "goal": plan.goal,
            "mode": mode,
            "params": params,
            "generated_at": utcnow().isoformat(),
            "engine": "deterministic",
            "availability_assumed": params["availability_assumed"],
            "fingerprint": _fingerprint(tasks),
            "stale": False,
            "note": "All roadmap tasks are already complete — nothing to schedule.",
            "stats": {
                "days": 0,
                "total_minutes": 0,
                "total_hours": 0,
                "tasks_scheduled": 0,
                "done_tasks": len([t for t in tasks if t.done]),
                "remaining_tasks": 0,
                "estimated_end_date": None,
            },
            "days": [],
        }
        return _store(db, plan, schedule, [])

    # P6-20. A task whose day passed undone is missed and placed again; its counter goes up once, when the proposal
    # is accepted (P6-21), so building a proposal twice counts nothing. A task the learner edited keeps the day it has
    # in the stored schedule. Done tasks are never scheduled and never counted.
    today = local_today()
    placed = _stored_dates(plan)
    missed = [t for t in todo if placed.get(t.id, today) < today]
    pinned: dict[int, list[LearningTask]] = {}
    for t in todo:
        if t.user_edited_at and placed.get(t.id, date.min) >= today:
            pinned.setdefault((placed[t.id] - today).days, []).append(t)
    pinned_ids = {t.id for ts in pinned.values() for t in ts}
    # P6-22: every task says why it sits where it does (fixed templates, ahead of its priority factors).
    marks = {}
    for t in todo:
        why = [priorities[t.id]["reason"]]
        if t.id in pinned_ids:
            why.insert(0, "you edited it, so it keeps its day")
            marks[t.id] = {"pinned": True}
        marks.setdefault(t.id, {})["reason"] = "; ".join(why)
    for t in missed:
        marks[t.id].update(
            rescheduled_from=placed[t.id].isoformat(), missed_count=(t.missed_count or 0) + 1,
            reason=f"missed on {placed[t.id].isoformat()}, placed again; {marks[t.id]['reason']}",
        )
    # F4: a session for a topic whose exam is inside the window is due on that exam's date.
    for t in todo:
        if study_priority.in_exam_window(priorities[t.id]):
            marks[t.id]["due"] = priorities[t.id]["exam_date"]

    engine = "deterministic"
    slots: list[str] = []

    # X-meter: a spent interactive cap takes the deterministic schedule, like AI being off.
    if mode == "ai_instruction" and instruction and ai_available() and budget_allows(db, plan.user_id):
        try:
            days = _ai_days_payload(db, plan, todo, instruction, marks)
            engine = "ai"
        except Exception as exc:  # noqa: BLE001 — AI failure → deterministic fallback
            logger.info("AI schedule fallback (deterministic) — %s", exc)
            days = None
        if days:
            return _store(db, plan, _assemble(db, plan, mode, params, engine, days), [t.id for t in missed])

    # Deterministic bucketing for every mode.
    if mode == "time_slots":
        slots = _parse_slots(time_slots)
        if not slots:
            raise ValueError("Enter at least one valid time slot (e.g. 07:00-08:00)")
        params["time_slots"] = slots
        params["budget_minutes"] = min(MINUTES_CAP, sum(_parse_slot(s) or 0 for s in slots))
    day_slots: dict[int, list[str]] = {}

    def capacity(offset: int) -> int:
        free, windows = _day_free(db, plan.user_id, offset, mode, params)
        day_slots[offset] = windows
        return free

    buckets = _buckets_for_mode([t for t in todo if t.id not in pinned_ids], mode, params, capacity, pinned)
    days = _days_payload(buckets, slots, day_slots if mode == "time_slots" else None, marks)
    return _store(db, plan, _assemble(db, plan, mode, params, engine, days), [t.id for t in missed])


def _params_for(
    mode: str,
    daily_hours: float | None,
    modules_per_day: int | None,
    time_slots: list[str] | None,
    instruction: str | None,
) -> dict:
    # D24: the mode's own constraint is the explicit availability; without it the default is assumed.
    explicit = {
        "daily_hours": daily_hours, "hybrid": daily_hours, "modules_per_day": modules_per_day,
        "time_slots": _parse_slots(time_slots) or None, "ai_instruction": (instruction or "").strip() or None,
    }.get(mode)
    assumed = not explicit
    hours = float(daily_hours or DEFAULT_DAILY_HOURS)
    hours = max(0.25, min(12.0, hours))
    modules = int(modules_per_day or DEFAULT_MODULES_PER_DAY)
    modules = max(1, min(30, modules))
    return {
        "availability_assumed": assumed,
        "daily_hours": round(hours, 2),
        "modules_per_day": modules,
        "budget_minutes": ASSUMED_DAILY_MINUTES if assumed else min(MINUTES_CAP, int(round(hours * 60))),
        "time_slots": _parse_slots(time_slots),
        "instruction": (instruction or "").strip()[:2000] or None,
    }


def _assemble(
    db: Session,
    plan: LearningPlan,
    mode: str,
    params: dict,
    engine: str,
    days: list[dict],
) -> dict:
    total_minutes = sum(d["total_minutes"] for d in days)
    tasks_scheduled = sum(len(d["tasks"]) for d in days)
    tasks = _ordered_tasks(db, plan)
    done = sum(1 for t in tasks if t.done)
    return {
        "plan_id": plan.id,
        "goal": plan.goal,
        "mode": mode,
        "params": params,
        "generated_at": utcnow().isoformat(),
        "engine": engine,
        "availability_assumed": params["availability_assumed"],
        "fingerprint": _fingerprint(tasks),
        "stale": False,
        "note": None,
        "stats": {
            "days": len(days),
            "total_minutes": total_minutes,
            "total_hours": round(total_minutes / 60, 1),
            "tasks_scheduled": tasks_scheduled,
            "done_tasks": done,
            # Only incomplete tasks are bucketed, so every scheduled task is
            # still to do at build time (done tasks are skipped, not counted).
            "remaining_tasks": tasks_scheduled,
            "estimated_end_date": days[-1]["date"] if days else None,
        },
        "days": days,
    }


def schedule_dict(db: Session, plan: LearningPlan) -> dict | None:
    """Read-only: the stored schedule with live done/stale state.

    Never calls the LLM and never mutates rows — safe on every page load.
    ``done`` flags are re-rolled from the current task rows and ``stale`` is
    recomputed from the fingerprint, so progress made since generation is
    reflected without regenerating.
    """
    if not plan.schedule_json:
        return None
    try:
        schedule = json.loads(plan.schedule_json)
    except (ValueError, TypeError):
        return None
    if not isinstance(schedule, dict):
        return None

    tasks = _ordered_tasks(db, plan)
    done_by_id = {t.id: bool(t.done) for t in tasks}
    for day in schedule.get("days") or []:
        for st in day.get("tasks") or []:
            tid = st.get("task_id")
            st["done"] = bool(done_by_id.get(tid, st.get("done", False)))

    proposed = schedule.get("proposed")
    for day in (proposed.get("days") if isinstance(proposed, dict) else None) or []:
        for st in day.get("tasks") or []:
            st["done"] = bool(done_by_id.get(st.get("task_id"), st.get("done", False)))

    stats = schedule.get("stats") or {}
    days = schedule.get("days") or []
    tasks_scheduled = sum(len(d.get("tasks") or []) for d in days)
    done = sum(1 for t in tasks if t.done)
    # Remaining = scheduled tasks still undone (done tasks from other sources
    # are never subtracted — they were never part of the schedule).
    remaining = sum(1 for d in days for st in d.get("tasks") or [] if not st.get("done"))
    stats["tasks_scheduled"] = tasks_scheduled
    stats["done_tasks"] = done
    stats["remaining_tasks"] = remaining
    schedule["stats"] = stats
    schedule["stale"] = schedule.get("fingerprint") != _fingerprint(tasks)
    return schedule


def clear_schedule(plan: LearningPlan) -> None:
    """Drop the stored schedule (explicit user action)."""
    plan.schedule_json = None
