"""Phase 0 daily-loop tests: exam crash fix, day plan, toggle sync, review.

Every test uses a fresh signed-up user (empty courses/tasks) so seeded demo
data never leaks in, and a future fixed plan date so times never depend on
the clock. AI is never called for real: ``ai_client`` is monkeypatched.
"""

from __future__ import annotations

from datetime import date, datetime, time, timedelta

import pytest

from app.models import (
    Assignment,
    Course,
    DailyScheduleItem,
    Exam,
    PomodoroSession,
    ScheduleEvent,
    Task,
    User,
)
from app.models.day_review import DayReview

AUTH = "Authorization"
PLAN_DATE = date(2027, 3, 15)  # a Monday, safely in the future


def _signup(client, uname="dp-user", email="dp@test.com"):
    resp = client.post(
        "/api/auth/signup",
        json={
            "name": "DP User",
            "username": uname,
            "email": email,
            "password": "pass123",
            "role": "student",
        },
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["token"]


def _auth(token):
    return {AUTH: f"Bearer {token}"}


def _uid(db, uname="dp-user") -> int:
    user = db.query(User).filter(User.username == uname).first()
    assert user is not None
    return user.id


def _course(db, uid, title="DP Course"):
    course = Course(user_id=uid, title=title, status="active", credits=3)
    db.add(course)
    db.flush()
    return course


def _block(item) -> tuple[int, int]:
    start_s, end_s = item.time_range.split("-")
    sh, sm = (int(x) for x in start_s.split(":"))
    eh, em = (int(x) for x in end_s.split(":"))
    return sh * 60 + sm, eh * 60 + em


def _assert_no_overlap(items):
    spans = sorted(_block(i) for i in items)
    for (_, prev_end), (cur_start, _) in zip(spans, spans[1:]):
        assert prev_end <= cur_start, f"overlapping blocks: {spans}"


# ---------------------------------------------------------------------------
# 1. Today crash with an upcoming exam (regression)
# ---------------------------------------------------------------------------


def test_today_ok_with_upcoming_exam(client, db_session):
    token = _signup(client)
    uid = _uid(db_session)
    course = _course(db_session, uid)
    db_session.add(
        Exam(
            course_id=course.id,
            title="DP Final",
            date=PLAN_DATE + timedelta(days=2),
            status="Not started",
        )
    )
    db_session.flush()

    resp = client.get(f"/api/kb/today?date={PLAN_DATE.isoformat()}", headers=_auth(token))
    assert resp.status_code == 200, resp.text
    deadlines = resp.json()["morning"]["deadlines"]
    assert any(d["kind"] == "exam" and d["title"] == "DP Final" for d in deadlines)


# ---------------------------------------------------------------------------
# 2/4. Plan with AI off: blocks avoid timetable + events, no overlap
# ---------------------------------------------------------------------------


def test_plan_avoids_timetable_and_events(client, db_session, monkeypatch):
    from app.services import ai_client

    monkeypatch.setattr(ai_client, "ai_available", lambda: False)
    token = _signup(client)
    uid = _uid(db_session)
    course = _course(db_session, uid)
    db_session.add(
        Task(
            user_id=uid,
            title="DP Task",
            priority_tag="High",
            due_date=PLAN_DATE,
            status="Not started",
        )
    )
    db_session.add(
        Assignment(
            course_id=course.id,
            title="DP Assignment",
            due_date=PLAN_DATE + timedelta(days=1),
            status="Not started",
            time_estimate=90,
        )
    )
    # Weekly timetable block 08:00-09:00 on the plan weekday (Monday = 0).
    assert PLAN_DATE.weekday() == 0
    db_session.add(
        ScheduleEvent(
            user_id=uid,
            title="DP Class",
            day_of_week=0,
            start_time=time(8, 0),
            end_time=time(9, 0),
        )
    )
    # One-off calendar event at 10:00-11:00 local (in the calendar store;
    # the legacy events table is retired — see the merge resolution in
    # day_plan._busy_intervals).
    from app.services.deeptutor.calendar.models import EventInput
    from app.services.deeptutor.calendar.recurrence import zone as _zone
    from app.services.deeptutor.calendar.store import get_calendar_store

    _tz = _zone("Asia/Kolkata")
    _start = datetime.combine(PLAN_DATE, time(10, 0), tzinfo=_tz)
    _end = datetime.combine(PLAN_DATE, time(11, 0), tzinfo=_tz)
    get_calendar_store().create(
        EventInput(
            title="DP Event",
            all_day=False,
            start=_start.astimezone(_tz).isoformat(),
            end=_end.astimezone(_tz).isoformat(),
            tzid="Asia/Kolkata",
        )
    )
    db_session.flush()

    resp = client.post(
        f"/api/day/plan?date={PLAN_DATE.isoformat()}", headers=_auth(token)
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["ai_used"] is False
    assert body["date"] == PLAN_DATE.isoformat()

    scheduled = body["scheduled"]
    assert {s["source_type"] for s in scheduled} == {"task", "assignment"}
    for s in scheduled:
        start, end = _block(type("X", (), {"time_range": s["time_range"]})())
        assert not (start < 9 * 60 and 8 * 60 < end), "overlaps timetable 08:00-09:00"
        assert not (start < 11 * 60 and 10 * 60 < end), "overlaps event 10:00-11:00"
    # Assignment duration comes from time_estimate (90 minutes, not default 60).
    assignment = next(s for s in scheduled if s["source_type"] == "assignment")
    start, end = _block(type("X", (), {"time_range": assignment["time_range"]})())
    assert end - start == 90

    rows = (
        db_session.query(DailyScheduleItem)
        .filter(
            DailyScheduleItem.user_id == uid,
            DailyScheduleItem.date == PLAN_DATE,
        )
        .all()
    )
    assert len(rows) == 2
    _assert_no_overlap(rows)


# ---------------------------------------------------------------------------
# 4. AI reply: unknown keys ignored, minutes clamped, repeats dropped
# ---------------------------------------------------------------------------


def test_plan_ai_ignores_unknown_keys(client, db_session, monkeypatch):
    from app.services import ai_client

    task = Task(
        user_id=0,
        title="DP FakeAI Task",
        priority_tag="High",
        due_date=PLAN_DATE,
        status="Not started",
    )

    def fake_generate_json(prompt, **kwargs):
        return {
            "items": [
                {"key": "bogus:999", "minutes": 30},
                {"key": f"task:{task.id}", "minutes": 500},
                {"key": f"task:{task.id}", "minutes": 30},
            ]
        }

    monkeypatch.setattr(ai_client, "ai_available", lambda: True)
    monkeypatch.setattr(ai_client, "generate_json", fake_generate_json)

    token = _signup(client)
    uid = _uid(db_session)
    task.user_id = uid
    db_session.add(task)
    db_session.flush()

    resp = client.post(
        f"/api/day/plan?date={PLAN_DATE.isoformat()}", headers=_auth(token)
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["ai_used"] is True
    assert len(body["scheduled"]) == 1
    assert body["scheduled"][0]["source_type"] == "task"
    assert body["scheduled"][0]["source_id"] == task.id
    # 500 minutes clamps to the 120-minute ceiling.
    start, end = _block(type("X", (), {"time_range": body["scheduled"][0]["time_range"]})())
    assert end - start == 120


# ---------------------------------------------------------------------------
# 4. Re-planning: no duplicates; owner + done rows kept
# ---------------------------------------------------------------------------


def test_replan_keeps_owner_and_done_rows(client, db_session, monkeypatch):
    from app.services import ai_client

    monkeypatch.setattr(ai_client, "ai_available", lambda: False)
    token = _signup(client)
    uid = _uid(db_session)
    task = Task(
        user_id=uid,
        title="DP Replan Task",
        priority_tag="High",
        due_date=PLAN_DATE,
        status="Not started",
    )
    db_session.add(task)
    owner_row = DailyScheduleItem(
        user_id=uid,
        date=PLAN_DATE,
        time_range="18:00-19:00",
        activity="DP Owner Block",
        category="Study Time",
    )
    db_session.add(owner_row)
    db_session.flush()

    first = client.post(f"/api/day/plan?date={PLAN_DATE.isoformat()}", headers=_auth(token))
    assert first.status_code == 200, first.text
    assert len(first.json()["scheduled"]) == 1

    # Re-planning deletes only undone planner rows, then re-creates them:
    # still exactly one row for this task, and the owner's row survives.
    second = client.post(f"/api/day/plan?date={PLAN_DATE.isoformat()}", headers=_auth(token))
    assert second.status_code == 200, second.text
    assert len(second.json()["scheduled"]) == 1

    rows = (
        db_session.query(DailyScheduleItem)
        .filter(
            DailyScheduleItem.user_id == uid,
            DailyScheduleItem.date == PLAN_DATE,
        )
        .all()
    )
    assert len(rows) == 2  # planner row + owner row, no duplicate planner rows
    assert any(r.activity == "DP Owner Block" for r in rows)
    planner_rows = [r for r in rows if r.source_type == "task"]
    assert len(planner_rows) == 1

    # A done planner row is never deleted by re-planning, and its key is not
    # added again.
    planner_rows[0].done = True
    db_session.flush()
    third = client.post(f"/api/day/plan?date={PLAN_DATE.isoformat()}", headers=_auth(token))
    assert third.status_code == 200, third.text
    assert third.json()["scheduled"] == []
    rows_after = (
        db_session.query(DailyScheduleItem)
        .filter(
            DailyScheduleItem.user_id == uid,
            DailyScheduleItem.date == PLAN_DATE,
        )
        .all()
    )
    assert len(rows_after) == 2
    assert any(r.done and r.source_type == "task" for r in rows_after)


# ---------------------------------------------------------------------------
# 6. Toggle sync: ticking a task block completes the task (and back)
# ---------------------------------------------------------------------------


def test_toggle_task_block_syncs_task_status(client, db_session, monkeypatch):
    from app.services import ai_client

    monkeypatch.setattr(ai_client, "ai_available", lambda: False)
    token = _signup(client)
    uid = _uid(db_session)
    task = Task(
        user_id=uid,
        title="DP Toggle Task",
        priority_tag="High",
        due_date=PLAN_DATE,
        status="Not started",
    )
    db_session.add(task)
    db_session.flush()

    resp = client.post(f"/api/day/plan?date={PLAN_DATE.isoformat()}", headers=_auth(token))
    assert resp.status_code == 200, resp.text
    row_id = resp.json()["scheduled"][0]["id"]

    ticked = client.post(f"/api/dailyschedule/{row_id}/toggle", headers=_auth(token))
    assert ticked.status_code == 200, ticked.text
    assert ticked.json()["done"] is True
    db_session.refresh(task)
    assert task.status == "Completed"

    unticked = client.post(f"/api/dailyschedule/{row_id}/toggle", headers=_auth(token))
    assert unticked.status_code == 200, unticked.text
    assert unticked.json()["done"] is False
    db_session.refresh(task)
    assert task.status == "Not started"


def test_toggle_restores_in_progress_status(client, db_session, monkeypatch):
    """Unticking must restore the pre-completion status, not force 'Not started'."""
    from app.services import ai_client

    monkeypatch.setattr(ai_client, "ai_available", lambda: False)
    token = _signup(client)
    uid = _uid(db_session)
    task = Task(
        user_id=uid,
        title="DP In Progress Task",
        priority_tag="High",
        due_date=PLAN_DATE,
        status="In progress",
    )
    db_session.add(task)
    db_session.flush()

    resp = client.post(f"/api/day/plan?date={PLAN_DATE.isoformat()}", headers=_auth(token))
    assert resp.status_code == 200, resp.text
    row_id = resp.json()["scheduled"][0]["id"]

    ticked = client.post(f"/api/dailyschedule/{row_id}/toggle", headers=_auth(token))
    assert ticked.status_code == 200, ticked.text
    assert ticked.json()["done"] is True
    db_session.refresh(task)
    assert task.status == "Completed"

    unticked = client.post(f"/api/dailyschedule/{row_id}/toggle", headers=_auth(token))
    assert unticked.status_code == 200, unticked.text
    assert unticked.json()["done"] is False
    db_session.refresh(task)
    assert task.status == "In progress"


# ---------------------------------------------------------------------------
# 4/7. Review: one row per date; next day carries the focus over
# ---------------------------------------------------------------------------


def test_review_saves_one_row_and_carry_over(client, db_session, monkeypatch):
    from app.services import ai_client

    monkeypatch.setattr(ai_client, "ai_available", lambda: False)
    token = _signup(client)
    uid = _uid(db_session)
    db_session.add(
        DailyScheduleItem(
            user_id=uid,
            date=PLAN_DATE,
            time_range="08:00-09:00",
            activity="DP Done Block",
            category="Study Time",
            done=True,
        )
    )
    db_session.add(
        DailyScheduleItem(
            user_id=uid,
            date=PLAN_DATE,
            time_range="09:10-10:10",
            activity="DP Next Block",
            category="Study Time",
            done=False,
        )
    )
    db_session.add(
        PomodoroSession(
            user_id=uid,
            start_time=datetime.combine(PLAN_DATE, time(9, 0)),
            duration_minutes=25,
            completed=True,
            mode="Focus",
        )
    )
    db_session.flush()

    resp = client.post(f"/api/day/review?date={PLAN_DATE.isoformat()}", headers=_auth(token))
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["ai_used"] is False
    assert "1 of 2" in body["summary"]
    assert body["next_focus"] == "DP Next Block"

    # Reviewing again overwrites the same row instead of adding a second.
    again = client.post(f"/api/day/review?date={PLAN_DATE.isoformat()}", headers=_auth(token))
    assert again.status_code == 200, again.text
    reviews = (
        db_session.query(DayReview).filter(DayReview.user_id == uid).all()
    )
    assert len(reviews) == 1
    assert reviews[0].date == PLAN_DATE

    # The next day's Today payload carries the focus over and shows the review.
    next_day = PLAN_DATE + timedelta(days=1)
    today_resp = client.get(f"/api/kb/today?date={next_day.isoformat()}", headers=_auth(token))
    assert today_resp.status_code == 200, today_resp.text
    today_body = today_resp.json()
    assert today_body["carry_over"] == "DP Next Block"
    assert today_body["review"] is None

    same_day = client.get(f"/api/kb/today?date={PLAN_DATE.isoformat()}", headers=_auth(token))
    assert same_day.json()["review"]["next_focus"] == "DP Next Block"
    assert same_day.json()["review"]["summary"] == body["summary"]
