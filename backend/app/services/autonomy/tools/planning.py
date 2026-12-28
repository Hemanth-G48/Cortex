"""Tool adapters: daily planner proposals/execution and the L3 regenerate candidate (PHASE9 §2.7, §5.1 dec 2)."""

from __future__ import annotations

from datetime import date

from app.models import DailyScheduleItem
from app.services import day_plan
from app.services.autonomy.tools.common import date_or_today, verify_result
from app.services.kb import intel_state


def _replaceable_snapshot(db, user_id: int, day: date) -> list[dict]:
    """Pre-state of the planner rows ``plan_day(mode='apply')`` is allowed to replace.

    Same filters as ``day_plan._replaceable``: sourced, undone, not locked by an
    owner edit. Done, locked and owner-created rows are never touched.
    """
    rows = (
        db.query(DailyScheduleItem)
        .filter(
            DailyScheduleItem.user_id == user_id,
            DailyScheduleItem.date == day,
            DailyScheduleItem.source_type.isnot(None),
            DailyScheduleItem.done.is_(False),
            DailyScheduleItem.locked.isnot(True),
        )
        .order_by(DailyScheduleItem.id.asc())
        .all()
    )
    return [
        {
            "date": r.date.isoformat(),
            "time_range": r.time_range,
            "activity": r.activity,
            "category": r.category,
            "source_type": r.source_type,
            "source_id": r.source_id,
            "done": bool(r.done),
            "locked": bool(r.locked),
        }
        for r in rows
    ]


def _row_tuples(result: dict) -> list[tuple]:
    return sorted(
        (
            str(r.get("time_range")),
            str(r.get("activity")),
            r.get("source_type"),
            r.get("source_id"),
        )
        for r in (result.get("scheduled") or [])
        if isinstance(r, dict)
    )


def _verify_applied_rows(db, ctx, result) -> dict:
    day = date.fromisoformat(str(result.get("date")))
    expected_tuples = _row_tuples(result)
    rows = (
        db.query(DailyScheduleItem)
        .filter(
            DailyScheduleItem.user_id == ctx.user_id,
            DailyScheduleItem.date == day,
            DailyScheduleItem.source_type.isnot(None),
            DailyScheduleItem.done.is_(False),
            DailyScheduleItem.locked.isnot(True),
        )
        .all()
    )
    observed_tuples = sorted((r.time_range, r.activity, r.source_type, r.source_id) for r in rows)
    expected = {"date": day.isoformat(), "planner_rows": [list(t) for t in expected_tuples]}
    observed = {"date": day.isoformat(), "planner_rows": [list(t) for t in observed_tuples]}
    return verify_result(expected, observed)


def _compensate_applied_rows(db, ctx, result) -> dict:
    """Restore the pre-state snapshot kept in the step result."""
    snap = (result or {}).get("_snapshot") or {}
    created_ids = [
        int(r["id"])
        for r in (result.get("scheduled") or [])
        if isinstance(r, dict) and r.get("id") is not None
    ]
    removed = 0
    if created_ids:
        for row in (
            db.query(DailyScheduleItem)
            .filter(
                DailyScheduleItem.user_id == ctx.user_id,
                DailyScheduleItem.id.in_(created_ids),
            )
            .all()
        ):
            db.delete(row)
            removed += 1
        db.flush()
    restored = 0
    for s in snap.get("replaceable") or []:
        db.add(
            DailyScheduleItem(
                user_id=ctx.user_id,
                date=date.fromisoformat(str(s["date"])),
                time_range=s.get("time_range"),
                activity=s.get("activity"),
                category=s.get("category"),
                source_type=s.get("source_type"),
                source_id=s.get("source_id"),
                done=bool(s.get("done")),
                locked=bool(s.get("locked")),
            )
        )
        restored += 1
    db.flush()
    return {"removed_created": removed, "restored_rows": restored}


def handle_plan_propose_day(db, ctx, payload) -> dict:
    """``plan.propose_day`` (L1) — ``plan_day(mode='propose')``; writes no schedule row."""
    day = date_or_today(payload.date)
    return day_plan.plan_day(db, ctx.user_id, day=day, mode="propose")


def verify_plan_propose_day(db, ctx, payload, result) -> dict:
    day = date_or_today(payload.date)
    result = result or {}
    row = intel_state.get_state(db, ctx.user_id, day_plan.PROPOSAL_KIND, day_plan._proposal_key(day))
    payload_row = intel_state.payload_of(row) if row is not None else None
    blocks = len((payload_row or {}).get("blocks") or [])
    expected = {"date": day.isoformat(), "status": "proposed", "blocks": len(result.get("blocks") or [])}
    observed = {
        "date": day.isoformat(),
        "status": row.status if row is not None else None,
        "blocks": blocks,
    }
    ok = row is not None and row.status == "proposed" and blocks == expected["blocks"]
    return verify_result(expected, observed, ok=ok)


def handle_plan_apply_day(db, ctx, payload) -> dict:
    """``plan.apply_day`` (L2) — ``plan_day(mode='apply')`` with its pre-state snapshot."""
    day = date_or_today(payload.date)
    snapshot = _replaceable_snapshot(db, ctx.user_id, day)
    result = day_plan.plan_day(db, ctx.user_id, day=day, mode="apply")
    result["_snapshot"] = {"date": day.isoformat(), "replaceable": snapshot}
    return result


def verify_plan_apply_day(db, ctx, payload, result) -> dict:
    return _verify_applied_rows(db, ctx, result)


def compensate_plan_apply_day(db, ctx, payload, result) -> dict:
    return _compensate_applied_rows(db, ctx, result)


def handle_plan_regenerate_day(db, ctx, payload) -> dict:
    """``plan.regenerate_day`` (L3 candidate a, decision 2) — today's unlocked undone rows only."""
    from app.services.kb.day_window import local_today

    day = local_today()
    snapshot = _replaceable_snapshot(db, ctx.user_id, day)
    result = day_plan.plan_day(db, ctx.user_id, day=day, mode="apply")
    result["_snapshot"] = {"date": day.isoformat(), "replaceable": snapshot}
    return result


def verify_plan_regenerate_day(db, ctx, payload, result) -> dict:
    return _verify_applied_rows(db, ctx, result)


def compensate_plan_regenerate_day(db, ctx, payload, result) -> dict:
    return _compensate_applied_rows(db, ctx, result)
