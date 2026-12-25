"""P6-19: availability and realism in ``roadmap_schedule.build_schedule``.

Explicit availability is used as given. With none, the conservative default applies (D24: 60 minutes a day,
flagged ``availability_assumed``). A day's free time excludes the learner's existing commitments, and a per-day cap
stops a backlog landing on one day. Synthetic users and tasks only; the AI path is off.
"""
from __future__ import annotations

from datetime import date, time, timedelta

import pytest

from app.models import LearningPlan, LearningTask, ScheduleEvent, User
from app.services.kb import roadmap_schedule as rs


@pytest.fixture(autouse=True)
def _no_ai(monkeypatch):
    monkeypatch.setattr(rs, "ai_available", lambda: False)


def _plan(db, n_tasks: int, est: str = "30m", tag: str = "av") -> LearningPlan:
    user = User(name=tag, username=tag, email=f"{tag}@example.test", password_hash="x", role="student")
    db.add(user)
    db.commit()
    plan = LearningPlan(user_id=user.id, goal="Synthetic goal", status="generated")
    db.add(plan)
    db.flush()
    for i in range(n_tasks):
        db.add(LearningTask(plan_id=plan.id, user_id=user.id, phase=1, phase_title="P1", sort_order=i,
                            title=f"Task {i}", est_time=est))
    db.commit()
    return plan


_N = iter(range(10_000))


def _built(db, n_tasks: int = 10, est: str = "30m", **kwargs) -> dict:
    """A first build on a fresh plan: P6-21 makes a rebuild a proposal, and these tests read the schedule itself."""
    return rs.build_schedule(db, _plan(db, n_tasks, est, tag=f"av{next(_N)}"), **kwargs)


def _mins(t: str) -> int:
    h, m = t.split(":")
    return int(h) * 60 + int(m)


def _span(slot: str) -> tuple[int, int]:
    a, b = slot.split("-")
    return _mins(a), _mins(b)


def test_p6_no_explicit_slots_flags_assumed(db_session):
    db = db_session
    s = _built(db)  # nothing explicit
    assert s["availability_assumed"] is True
    assert s["params"]["budget_minutes"] == 60
    assert all(d["total_minutes"] <= 60 for d in s["days"])
    # Modules per day with no number given is also an assumption, and it is capped by the same 60 minutes.
    s = _built(db, mode="modules_per_day")
    assert s["availability_assumed"] is True and all(d["total_minutes"] <= 60 for d in s["days"])
    # Anything explicit is used as given and is not flagged.
    for kwargs in (
        {"daily_hours": 2},
        {"mode": "modules_per_day", "modules_per_day": 3},
        {"mode": "time_slots", "time_slots": ["07:00-08:00"]},
    ):
        assert _built(db, **kwargs)["availability_assumed"] is False, kwargs
    assert _built(db, daily_hours=2)["params"]["budget_minutes"] == 120


def test_p6_overdue_spread_across_days(db_session):
    """A backlog (every task undone, none scheduled yet) never lands on one day."""
    db = db_session
    plan = _plan(db, 30, est="30m")
    s = rs.build_schedule(db, plan)
    assert len(s["days"]) >= 15 and all(len(d["tasks"]) <= 2 for d in s["days"])
    # Even a large budget is bounded by the per-day task cap.
    s2 = _built(db, 40, est="5m", daily_hours=12)
    assert max(len(d["tasks"]) for d in s2["days"]) <= rs.MAX_TASKS_PER_DAY and len(s2["days"]) >= 4
    assert sum(len(d["tasks"]) for d in s2["days"]) == 40  # nothing dropped


def test_p6_limited_availability_fewer_tasks(db_session):
    db = db_session
    short = _built(db, 12, daily_hours=0.5)
    long_ = _built(db, 12, daily_hours=3)
    assert len(short["days"][0]["tasks"]) < len(long_["days"][0]["tasks"])
    assert len(short["days"]) > len(long_["days"])


def test_p6_no_overlap_across_commitments(db_session):
    db = db_session
    plan = _plan(db, 12, est="30m")
    today = date.today()
    # A weekly class 09:00-10:00 on today's weekday cuts into the 08:00-10:00 slot.
    db.add(ScheduleEvent(user_id=plan.user_id, title="Class", day_of_week=today.weekday(),
                         start_time=time(9, 0), end_time=time(10, 0), event_type="class"))
    db.commit()
    s = rs.build_schedule(db, plan, mode="time_slots", time_slots=["08:00-10:00", "20:00-21:00"])
    first = s["days"][0]
    assert first["date"] == today.isoformat()
    spans = [_span(x) for x in first["slots"]]
    assert spans == [(8 * 60, 9 * 60), (20 * 60, 21 * 60)]  # the class time is not offered
    assert first["total_minutes"] <= sum(b - a for a, b in spans)
    # Another weekday keeps both full slots.
    other = next(d for d in s["days"] if date.fromisoformat(d["date"]).weekday() != today.weekday())
    assert [_span(x) for x in other["slots"]] == [(8 * 60, 10 * 60), (20 * 60, 21 * 60)]


def test_p6_commitment_covering_every_slot_skips_that_day(db_session):
    db = db_session
    plan = _plan(db, 20, est="30m", tag="av3")
    today = date.today()
    db.add(ScheduleEvent(user_id=plan.user_id, title="Work", day_of_week=today.weekday(),
                         start_time=time(6, 0), end_time=time(23, 0), event_type="work"))
    db.commit()
    s = rs.build_schedule(db, plan, mode="time_slots", time_slots=["07:00-08:00"])
    assert all(date.fromisoformat(d["date"]).weekday() != today.weekday() for d in s["days"])
    assert sum(len(d["tasks"]) for d in s["days"]) == 20
    # The daily-hours modes also lose that day's free time.
    plan2 = _plan(db, 20, est="30m", tag="av4")
    db.add(ScheduleEvent(user_id=plan2.user_id, title="Work", day_of_week=today.weekday(),
                         start_time=time(6, 0), end_time=time(23, 0), event_type="work"))
    db.commit()
    s = rs.build_schedule(db, plan2, daily_hours=1)
    assert all(date.fromisoformat(d["date"]).weekday() != today.weekday() for d in s["days"])
    assert date.fromisoformat(s["days"][-1]["date"]) <= today + timedelta(days=60)
