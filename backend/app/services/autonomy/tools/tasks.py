"""Tool adapters: overdue tasks, reschedule proposal and reschedule execution (PHASE9 §2.7 workflow 2).

No task-reschedule service existed in the audit (PHASE9 §2.7 "missing pieces
to build"), so these three are built here. They reuse ``day_plan.busy_intervals``
for free time and order tasks by the priority field and deadline.
"""

from __future__ import annotations

from datetime import date, timedelta

from app.models import Assignment, Course, Exam, Task
from app.services import day_plan
from app.services.autonomy.tools.common import iso, local_today, verify_result
from app.services.kb.preferences import get_preferences

#: Task rows are done in these statuses (matches services/quest_centre.py).
DONE_STATUSES = ("Completed", "Done")

#: One reschedule slot is a 30 minute chunk of free time (documented default; no
#: estimate column exists on ``tasks``).
TASK_SLOT_MINUTES = 30

_PRIORITY_RANK = {"High": 0, "Medium": 1, "Low": 2}


def _priority(task: Task) -> str:
    return (task.priority_tag or "Medium").strip().capitalize()


def _overdue_tasks(db, user_id: int, today: date) -> list[Task]:
    rows = (
        db.query(Task)
        .filter(
            Task.user_id == user_id,
            Task.due_date.isnot(None),
            Task.due_date < today,
            ~Task.status.in_(DONE_STATUSES),
        )
        .order_by(Task.due_date.asc(), Task.id.asc())
        .all()
    )
    return rows


def _hhmm(value: str | None, fallback: int) -> int:
    try:
        hh, mm = str(value).split(":", 1)
        return max(0, min(24 * 60, int(hh) * 60 + int(mm)))
    except (ValueError, TypeError, AttributeError):
        return fallback


def _free_minutes(busy: list[tuple[int, int]], start: int, end: int) -> int:
    merged: list[tuple[int, int]] = []
    for s, e in sorted((max(start, s), min(end, e)) for s, e in busy if e > start and s < end):
        if merged and s <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], e))
        else:
            merged.append((s, e))
    return max(0, (end - start) - sum(e - s for s, e in merged))


def handle_tasks_overdue(db, ctx, payload) -> dict:
    """``tasks.overdue`` (L0) — tasks past due and not done, oldest first."""
    today = local_today()
    rows = _overdue_tasks(db, ctx.user_id, today)
    items = [
        {
            "task_id": t.id,
            "title": t.title,
            "priority_tag": t.priority_tag,
            "priority_quadrant": t.priority_quadrant,
            "due_date": iso(t.due_date),
            "overdue_days": (today - t.due_date).days if t.due_date else None,
            "status": t.status,
        }
        for t in rows[: payload.limit]
    ]
    return {"date": today.isoformat(), "total": len(rows), "items": items}


def verify_tasks_overdue(db, ctx, payload, result) -> dict:
    today = local_today()
    rows = _overdue_tasks(db, ctx.user_id, today)
    expected_items = min(len(rows), payload.limit)
    expected = {"date": today.isoformat(), "overdue_total": len(rows), "items": expected_items}
    observed = {
        "date": (result or {}).get("date"),
        "overdue_total": (result or {}).get("total"),
        "items": len((result or {}).get("items") or []),
    }
    ok = observed == expected
    return verify_result(expected, observed, ok=ok)


def _deadline_conflict_days(db, user_id: int, days: list[date]) -> dict[str, bool]:
    """True for a day that carries an assignment or exam deadline (never changed)."""
    if not days:
        return {}
    course_ids = {c.id for c in db.query(Course.id).filter(Course.user_id == user_id).all()}
    out = {d.isoformat(): False for d in days}
    if not course_ids:
        return out
    assignments = (
        db.query(Assignment.due_date)
        .filter(
            Assignment.course_id.in_(course_ids),
            Assignment.status != "Completed",
            Assignment.due_date.in_(days),
        )
        .all()
    )
    exams = db.query(Exam.date).filter(Exam.course_id.in_(course_ids), Exam.date.in_(days)).all()
    for (d,) in list(assignments) + list(exams):
        if d is not None:
            out[d.isoformat()] = True
    return out


def handle_tasks_propose_reschedule(db, ctx, payload) -> dict:
    """``tasks.propose_reschedule`` (L1) — draft revision dates in free time."""
    today = local_today()
    if payload.task_ids is not None:
        wanted = list(dict.fromkeys(payload.task_ids))
        rows = (
            db.query(Task)
            .filter(Task.user_id == ctx.user_id, Task.id.in_(wanted))
            .all()
        )
        by_id = {t.id: t for t in rows}
        missing = [tid for tid in wanted if tid not in by_id]
        if missing:
            raise LookupError(f"task not found: {missing[0]}")
        tasks = [t for t in (by_id[tid] for tid in wanted) if (t.status or "").strip() not in DONE_STATUSES]
    else:
        tasks = _overdue_tasks(db, ctx.user_id, today)
    tasks.sort(key=lambda t: (_PRIORITY_RANK.get(_priority(t), 1), t.due_date or today, t.id))

    prefs = get_preferences(db, ctx.user_id)
    start_min, end_min = _hhmm(prefs.get("work_start"), 9 * 60), _hhmm(prefs.get("work_end"), 21 * 60)
    daily_cap = int(prefs.get("max_daily_study_minutes") or 240)

    days: list[date] = [today + timedelta(days=offset) for offset in range(payload.horizon_days)]
    capacities: list[dict] = []
    slots_by_day: list[int] = []
    for d in days:
        busy = day_plan.busy_intervals(db, ctx.user_id, d)
        free = min(_free_minutes(busy, start_min, end_min), daily_cap)
        slots = free // TASK_SLOT_MINUTES
        slots_by_day.append(slots)
        capacities.append({"date": d.isoformat(), "free_minutes": free, "slots": slots})

    conflicts = _deadline_conflict_days(db, ctx.user_id, days)
    proposals: list[dict] = []
    unscheduled: list[dict] = []
    cursor = 0
    for task in tasks:
        while cursor < len(days) and slots_by_day[cursor] <= 0:
            cursor += 1
        if cursor >= len(days):
            unscheduled.append(
                {
                    "task_id": task.id,
                    "title": task.title,
                    "priority_tag": task.priority_tag,
                    "due_date": iso(task.due_date),
                    "reason": f"no free {TASK_SLOT_MINUTES} minute slot within {payload.horizon_days} days",
                }
            )
            continue
        slots_by_day[cursor] -= 1
        proposed = days[cursor]
        proposals.append(
            {
                "task_id": task.id,
                "title": task.title,
                "priority_tag": task.priority_tag,
                "current_due_date": iso(task.due_date),
                "proposed_due_date": proposed.isoformat(),
                "reason": f"{_priority(task)} priority, oldest overdue first; free time from busy_intervals",
                "deadline_conflict": conflicts.get(proposed.isoformat(), False),
            }
        )
    return {
        "today": today.isoformat(),
        "horizon_days": payload.horizon_days,
        "proposals": proposals,
        "unscheduled": unscheduled,
        "daily_capacity": capacities,
        "unchanged_deadlines": ["assignments", "exams"],
    }


def verify_tasks_propose_reschedule(db, ctx, payload, result) -> dict:
    today = local_today()
    last_day = today + timedelta(days=payload.horizon_days - 1)
    proposals = (result or {}).get("proposals") or []
    within = all(
        today <= date.fromisoformat(p["proposed_due_date"]) <= last_day for p in proposals
    )
    expected = {
        "all_within_horizon": True,
        "proposal_count": len(proposals),
        "proposed_ids": sorted(p["task_id"] for p in proposals),
    }
    observed = {
        "all_within_horizon": within,
        "proposal_count": len(proposals),
        "proposed_ids": sorted(p["task_id"] for p in proposals),
    }
    ok = within and all(p.get("task_id") and p.get("proposed_due_date") for p in proposals)
    return verify_result(expected, observed, ok=ok)


def handle_tasks_reschedule(db, ctx, payload) -> dict:
    """``tasks.reschedule`` (L2) — set one user task's due date (after approval)."""
    task = (
        db.query(Task)
        .filter(Task.id == payload.task_id, Task.user_id == ctx.user_id)
        .first()
    )
    if task is None:
        raise LookupError(f"task not found: {payload.task_id}")
    if (task.status or "").strip() in DONE_STATUSES:
        raise ValueError("a completed task is not rescheduled")
    previous = iso(task.due_date)
    task.due_date = payload.due_date
    db.flush()
    return {
        "task_id": task.id,
        "title": task.title,
        "previous_due_date": previous,
        "due_date": payload.due_date.isoformat(),
    }


def verify_tasks_reschedule(db, ctx, payload, result) -> dict:
    task = (
        db.query(Task)
        .filter(Task.id == payload.task_id, Task.user_id == ctx.user_id)
        .first()
    )
    expected = {"task_id": payload.task_id, "due_date": payload.due_date.isoformat()}
    observed = {"task_id": task.id if task is not None else None, "due_date": iso(task.due_date) if task is not None else None}
    return verify_result(expected, observed)


def compensate_tasks_reschedule(db, ctx, payload, result) -> dict:
    """Restore the task's previous due date."""
    task = (
        db.query(Task)
        .filter(Task.id == payload.task_id, Task.user_id == ctx.user_id)
        .first()
    )
    previous = (result or {}).get("previous_due_date")
    if task is None:
        raise LookupError(f"task not found: {payload.task_id}")
    task.due_date = date.fromisoformat(previous) if previous else None
    db.flush()
    return {"task_id": task.id, "restored_due_date": previous}
