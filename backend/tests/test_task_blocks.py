"""Step 4B — time blocking by drag: task blocks in the calendar store.

Dragging a task onto the calendar's time grid creates a calendar event
carrying ``task_id`` (the store's existing field). The Today-plan rule
must not fight it: ticking a planner block off completes the task
(Phase 0), and a dragged block is a separate, linked event — dropping
the same task twice makes two blocks (no silent dedupe).

These tests pin the backend contract the drag needs: creating an event
with ``task_id`` stores it, occurrences surface it in day/week ranges,
and two creates with the same ``task_id`` stay two distinct events.
"""

from __future__ import annotations

from datetime import date, timedelta

TZ = "Asia/Kolkata"
DAY = date(2027, 3, 15)  # a Monday, safely in the future


def _signup(client, uname="tb-user", email="tb@test.com"):
    resp = client.post(
        "/api/auth/signup",
        json={
            "name": "TB User",
            "username": uname,
            "email": email,
            "password": "pass123",
            "role": "student",
        },
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["token"]


def _auth(token):
    return {"Authorization": f"Bearer {token}"}


def _uid(db, uname="tb-user") -> int:
    from app.models import User

    user = db.query(User).filter(User.username == uname).first()
    assert user is not None
    return user.id


def _make_task(client, token, db, title="Write essay", due=None):
    resp = client.post(
        "/api/tasks",
        headers=_auth(token),
        json={
            "title": title,
            "priority_tag": "High",
            "status": "Not started",
            "due_date": due.isoformat() if due else None,
            "user_id": _uid(db),
        },
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


def _block_payload(task, day=DAY, hour=10, minutes=45):
    start = f"{day.isoformat()}T{hour:02d}:00:00+05:30"
    end_hour = hour
    end_min = minutes
    end = f"{day.isoformat()}T{end_hour:02d}:{end_min:02d}:00+05:30"
    return {
        "title": task["title"],
        "notes": "",
        "location": "",
        "all_day": False,
        "start": start,
        "end": end,
        "tzid": TZ,
        "rrule": None,
        "reminders": [],
        "color": None,
        "calendar_id": None,
        "task_id": str(task["id"]),
        "task_workspace_id": None,
    }


def _occurrences(client, start_day, days):
    end_day = start_day + timedelta(days=days)
    resp = client.get(
        "/api/calendar/events",
        params={
            "start": f"{start_day.isoformat()}T00:00:00Z",
            "end": f"{end_day.isoformat()}T00:00:00Z",
            "tz": TZ,
        },
    )
    assert resp.status_code == 200, resp.text
    return resp.json()["occurrences"]


def test_dragged_task_block_created_with_task_id(client, db_session):
    token = _signup(client)
    task = _make_task(client, token, db_session, due=DAY)

    resp = client.post(
        "/api/calendar/events", json=_block_payload(task), headers=_auth(token)
    )
    assert resp.status_code == 200, resp.text
    event = resp.json()["event"]
    assert event["task_id"] == str(task["id"])
    assert event["title"] == task["title"]


def test_task_block_appears_in_day_and_week_view(client, db_session):
    token = _signup(client)
    task = _make_task(client, token, db_session, due=DAY)
    resp = client.post(
        "/api/calendar/events", json=_block_payload(task), headers=_auth(token)
    )
    assert resp.status_code == 200, resp.text

    day_occs = _occurrences(client, DAY, 1)
    assert [o["task_id"] for o in day_occs] == [str(task["id"])]

    week_occs = _occurrences(client, DAY - timedelta(days=DAY.weekday()), 7)
    assert [o["task_id"] for o in week_occs] == [str(task["id"])]


def test_second_drop_same_task_makes_second_block(client, db_session):
    """No silent dedupe: two drops of one task = two distinct blocks."""
    token = _signup(client)
    task = _make_task(client, token, db_session, due=DAY)

    first = client.post(
        "/api/calendar/events", json=_block_payload(task, hour=10), headers=_auth(token)
    )
    assert first.status_code == 200, first.text
    second = client.post(
        "/api/calendar/events",
        json=_block_payload(task, day=DAY + timedelta(days=1), hour=14),
        headers=_auth(token),
    )
    assert second.status_code == 200, second.text

    first_id = first.json()["event"]["id"]
    second_id = second.json()["event"]["id"]
    assert first_id != second_id
    assert first.json()["event"]["task_id"] == str(task["id"])
    assert second.json()["event"]["task_id"] == str(task["id"])

    occs = _occurrences(client, DAY, 2)
    assert len([o for o in occs if o["task_id"] == str(task["id"])]) == 2
