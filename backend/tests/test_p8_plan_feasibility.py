"""P8-03 plan feasibility: scheduled <= available, seeded overlaps, reasons.

Deterministic: seeded RNG fixtures, no DB for the fixture days, no network,
no model call. The last test goes through the propose route on a fresh user.
"""

from __future__ import annotations

import random
from datetime import date

from app.services import ai_client, day_plan
from app.services.kb.plan_feasibility import assess, find_conflicts, free_minutes

PLAN_DAY = date(2027, 3, 15)  # a Monday, safely in the future
WINDOW = (day_plan.DAY_START, day_plan.DAY_END)
AUTH = "Authorization"


def _cand(i: int, minutes: int, due: date | None = None, priority: str | None = None, source: str = "task") -> dict:
    return {
        "key": f"{source}:{i}",
        "source_type": source,
        "source_id": i,
        "title": f"Item {i}",
        "due_date": due,
        "priority": priority,
        "minutes": minutes,
    }


def _fixture_days(count: int = 60):
    """(busy spans, candidates) for ``count`` deterministic days.

    Covers zero availability, fully booked days, overlapping busy blocks,
    and random days.
    """
    rng = random.Random(8003)
    days = []
    for index in range(count):
        kind = index % 4
        if kind == 0:  # zero availability: the whole window is busy
            busy = [WINDOW]
        elif kind == 1:  # fully booked: gaps shorter than any block
            busy = [(start, start + 110) for start in range(480, 1320, 120)]
        elif kind == 2:  # overlapping blocks
            busy = [(600, 700), (650, 760), (900, 960), (930, 1000)]
        else:  # random day
            busy = []
            for _ in range(rng.randint(0, 6)):
                start = rng.randint(480, 1260)
                busy.append((start, start + rng.randint(15, 180)))
        candidates = [
            _cand(i, rng.choice([15, 30, 45, 60, 90, 120]), priority=rng.choice([None, "High", "Low"]))
            for i in range(rng.randint(0, 8))
        ]
        days.append((busy, candidates))
    return days


def _assess_day(busy, candidates):
    ordered = sorted(candidates, key=lambda c: c["minutes"])
    placed, unscheduled = day_plan._place(ordered, busy, WINDOW)
    result = assess(
        window=WINDOW,
        fixed=[(s, e, "Fixed time") for s, e in busy],
        placed=[(s, e, c["title"]) for c, s, e in placed],
        unscheduled=[(c["title"], c["minutes"]) for c in unscheduled],
    )
    return placed, unscheduled, result


def test_scheduled_minutes_fit_available_on_fixture_days():
    days = _fixture_days(60)
    assert len(days) >= 50
    for busy, candidates in days:
        placed, unscheduled, result = _assess_day(busy, candidates)
        assert result["scheduled_minutes"] <= result["available_minutes"]
        assert result["feasible"] is True
        # Placed blocks never clash with fixed time or with each other.
        assert not [m for m in result["conflicts"] if "Item" in m]
        assert len(placed) + len(unscheduled) == len(candidates)


def test_zero_availability_schedules_nothing_and_adjusts_each_item():
    busy = [WINDOW]
    candidates = [_cand(1, 30), _cand(2, 60)]
    placed, unscheduled, result = _assess_day(busy, candidates)
    assert placed == []
    assert result["scheduled_minutes"] == 0 and result["available_minutes"] == 0
    assert result["feasible"] is True
    assert len(result["adjustments"]) == len(unscheduled) == 2
    assert "Item 1" in result["adjustments"][0] and "Item 2" in result["adjustments"][1]


def test_fully_booked_day_reports_each_unscheduled_item_with_adjustment():
    busy = [(480, 600), (720, 840), (960, 1080), (1200, 1320)]
    candidates = [_cand(1, 120), _cand(2, 120), _cand(3, 120)]
    placed, unscheduled, result = _assess_day(busy, candidates)
    assert result["scheduled_minutes"] <= result["available_minutes"]
    assert len(unscheduled) == len(result["adjustments"])
    for item in unscheduled:
        assert any(item["title"] in adj for adj in result["adjustments"])


def test_seeded_overlaps_are_flagged_every_time():
    seeded = 0
    for offset in range(10):
        start = 600 + offset * 30
        fixed = [(start, start + 60, "Fixed time"), (start + 30, start + 90, "Fixed time")]
        conflicts = find_conflicts(fixed)
        assert len(conflicts) == 1
        assert "overlaps" in conflicts[0]
        seeded += 1
    assert seeded == 10


def test_touching_blocks_do_not_conflict():
    assert find_conflicts([(600, 660, "A"), (660, 700, "B")]) == []


def test_free_minutes_counts_overlapping_busy_once():
    assert free_minutes((480, 1320), [(480, 600), (590, 700)]) == 840 - 220
    assert free_minutes((480, 1320), [(0, 2000)]) == 0


def test_every_block_has_a_reason_from_its_candidate():
    due_today = _cand(1, 30, due=PLAN_DAY, priority="High")
    overdue = _cand(2, 30, due=date(2027, 3, 10))
    exam = _cand(3, 60, due=date(2027, 3, 17), source="exam")
    review = {**_cand(4, 30), "source_type": "review", "title": "Review 3 due topics"}
    reasons = {
        "due_today": day_plan._reason(due_today, PLAN_DAY),
        "overdue": day_plan._reason(overdue, PLAN_DAY),
        "exam": day_plan._reason(exam, PLAN_DAY),
        "review": day_plan._reason(review, PLAN_DAY),
    }
    assert reasons["due_today"] == "Due today; High priority"
    assert reasons["overdue"].startswith("Overdue since 2027-03-10")
    assert reasons["exam"] == "Exam on 2027-03-17, 2 days away"
    assert reasons["review"] == "Topics due for review"
    assert all(reasons.values())


def test_propose_reports_seeded_owner_overlap_in_feasibility(client, db_session, monkeypatch):
    monkeypatch.setattr(ai_client, "ai_available", lambda: False)
    from app.models import DailyScheduleItem, User

    resp = client.post(
        "/api/auth/signup",
        json={"name": "Feas User", "username": "feas-user", "email": "feas@test.com", "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    token = resp.json()["token"]
    uid = db_session.query(User).filter(User.username == "feas-user").one().id
    db_session.add_all(
        [
            DailyScheduleItem(user_id=uid, date=PLAN_DAY, time_range="18:00-19:00", activity="A", category="Study Time"),
            DailyScheduleItem(user_id=uid, date=PLAN_DAY, time_range="18:30-19:30", activity="B", category="Study Time"),
        ]
    )
    db_session.flush()

    body = client.post(
        f"/api/day/plan/propose?date={PLAN_DAY.isoformat()}", headers={AUTH: f"Bearer {token}"}
    ).json()
    feas = body["feasibility"]
    assert feas["feasible"] is True
    assert any("18:00-19:00" in c and "18:30-19:30" in c for c in feas["conflicts"])
    # Default work hours are 09:00-21:00 (preferences.defaults()), so 720 minutes minus the 90 fixed.
    assert feas["available_minutes"] == (21 * 60 - 9 * 60) - 90


def test_assess_reports_stored_overlaps_but_not_new_blocks():
    # Stored planner rows that a new plan replaces still overlap each other: report that.
    # A new block placed over a row it replaces is not a conflict.
    result = assess(
        window=WINDOW,
        fixed=[],
        placed=[(600, 660, "New block")],
        unscheduled=[],
        stored=[(840, 930, "Planner A"), (900, 960, "Planner B"), (600, 660, "Planner C")],
    )
    assert len(result["conflicts"]) == 1
    assert "Planner A" in result["conflicts"][0] and "Planner B" in result["conflicts"][0]


def test_propose_reports_overlapping_planner_rows_it_would_replace(client, db_session, monkeypatch):
    monkeypatch.setattr(ai_client, "ai_available", lambda: False)
    from app.models import DailyScheduleItem, User

    resp = client.post(
        "/api/auth/signup",
        json={"name": "Planner User", "username": "planner-user", "email": "planner@test.com", "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    token = resp.json()["token"]
    uid = db_session.query(User).filter(User.username == "planner-user").one().id
    db_session.add_all(
        [
            DailyScheduleItem(user_id=uid, date=PLAN_DAY, time_range="14:00-15:30", activity="Planner A", category="Study Time", source_type="assignment"),
            DailyScheduleItem(user_id=uid, date=PLAN_DAY, time_range="15:00-16:00", activity="Planner B", category="Study Time", source_type="assignment"),
        ]
    )
    db_session.flush()

    body = client.post(
        f"/api/day/plan/propose?date={PLAN_DAY.isoformat()}", headers={AUTH: f"Bearer {token}"}
    ).json()
    assert any("14:00-15:30" in c and "15:00-16:00" in c for c in body["feasibility"]["conflicts"])
