"""Tests for the Analytics feature (Groups 11-12) and focus accounting (H3)."""
from __future__ import annotations

from datetime import date, datetime, time, timedelta

from app.models import MicroSession, PomodoroSession, User


def test_analytics_summary(client):
    resp = client.get("/api/analytics/summary")
    assert resp.status_code == 200
    data = resp.json()
    assert "total_focus_minutes" in data
    assert "weekly_focus_minutes" in data
    assert "completion_rate" in data
    assert "gpa" in data
    assert data["total_assignments"] >= 10
    assert data["completed_assignments"] >= 1
    assert data["total_xp"] >= 2000
    assert data["level"] >= 1


def test_analytics_weekly_focus(client):
    resp = client.get("/api/analytics/weekly-focus")
    assert resp.status_code == 200
    data = resp.json()
    assert len(data) == 8
    for w in data:
        assert "week" in w
        assert "minutes" in w
        assert w["minutes"] >= 0


def test_analytics_heatmap(client):
    resp = client.get("/api/analytics/heatmap")
    assert resp.status_code == 200
    data = resp.json()
    assert len(data) == 52 * 7
    # Seeded pomodoro sessions produce at least one non-zero day.
    assert any(d["minutes"] > 0 for d in data)


# ---------------------------------------------------------------------------
# H3 — single focus-time definition (Pomodoro + legitimate vault micro-sessions)
# ---------------------------------------------------------------------------


def _clear_focus(db):
    db.query(PomodoroSession).delete()
    db.query(MicroSession).delete()
    db.commit()


def _signup(client, uname="focus-user", email="focus@test.com"):
    resp = client.post(
        "/api/auth/signup",
        json={
            "name": "Focus User",
            "username": uname,
            "email": email,
            "password": "pass123",
            "role": "student",
        },
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["token"]


def test_focus_minutes_sum_pomodoro_and_micro_session_once(db_session):
    from app.services import analytics

    _clear_focus(db_session)
    # Noon today keeps `start` (one hour earlier) on the same local day at any
    # time of day; `datetime.now() - 1h` just after midnight falls on yesterday.
    now = datetime.now().replace(hour=12, minute=0, second=0, microsecond=0)
    start = now - timedelta(hours=1)

    # One completed Pomodoro (25m) + one unrelated done vault micro-session
    # (15m) on the same day => 40 earned minutes, each record counted once.
    db_session.add(
        PomodoroSession(
            user_id=1,
            start_time=start,
            duration_minutes=25,
            completed=True,
            mode="Focus",
        )
    )
    db_session.add(
        MicroSession(
            user_id=1,
            topic_id=None,
            duration_mins=15,
            status="done",
            completed_at=now,
        )
    )
    # Incomplete / not-done rows are not focus time.
    db_session.add(
        PomodoroSession(
            user_id=1,
            start_time=start,
            duration_minutes=50,
            completed=False,
            mode="Focus",
        )
    )
    db_session.add(
        MicroSession(
            user_id=1,
            topic_id=None,
            duration_mins=20,
            status="started",
            completed_at=None,
        )
    )
    db_session.commit()

    by_day = analytics.focus_minutes_by_day(db_session, 1)
    assert by_day == {now.date().isoformat(): 40}

    summary = analytics.analytics_summary(db_session, 1)
    assert summary["total_focus_minutes"] == 40
    assert summary["weekly_focus_minutes"] == 40


def test_pomodoro_creation_uses_current_user_and_supplied_start_time(client, db_session):
    _clear_focus(db_session)
    token = _signup(client)
    user = db_session.query(User).filter(User.username == "focus-user").one()

    resp = client.post(
        "/api/pomodoro-sessions",
        json={
            # Client-supplied ownership must be ignored.
            "user_id": 999,
            "start_time": "2026-03-05T09:30:00",
            "duration_minutes": 25,
            "completed": True,
        },
        headers={"Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["user_id"] == user.id
    assert body["user_id"] != 999
    assert body["start_time"] == "2026-03-05T09:30:00"
    assert body["duration_minutes"] == 25

    stored = db_session.query(PomodoroSession).filter(PomodoroSession.id == body["id"]).one()
    assert stored.user_id == user.id
    assert stored.start_time == datetime(2026, 3, 5, 9, 30, 0)

    # Creating a Pomodoro no longer spawns a micro-session, so its minutes
    # count exactly once in analytics.
    assert db_session.query(MicroSession).count() == 0
    from app.services import analytics

    assert analytics.focus_minutes_by_day(db_session, user.id) == {"2026-03-05": 25}


def test_today_focus_minutes_match_analytics_day_focus(client, db_session):
    from app.services import analytics

    _clear_focus(db_session)
    day = date.today()
    ts = datetime.combine(day, time(9, 0))
    db_session.add(
        PomodoroSession(
            user_id=1,
            start_time=ts,
            duration_minutes=25,
            completed=True,
            mode="Focus",
        )
    )
    db_session.add(
        MicroSession(
            user_id=1,
            topic_id=None,
            duration_mins=15,
            status="done",
            completed_at=ts.replace(hour=10),
        )
    )
    db_session.add(
        PomodoroSession(
            user_id=1,
            start_time=ts.replace(hour=11),
            duration_minutes=30,
            completed=False,
            mode="Focus",
        )
    )
    db_session.commit()

    analytics_day = analytics.focus_minutes_by_day(db_session, 1)[day.isoformat()]
    assert analytics_day == 40

    today_resp = client.get(f"/api/kb/today?date={day.isoformat()}")
    assert today_resp.status_code == 200, today_resp.text
    assert today_resp.json()["evening"]["focus_minutes"] == analytics_day

    heatmap_resp = client.get("/api/analytics/heatmap")
    assert heatmap_resp.status_code == 200
    day_row = next(d for d in heatmap_resp.json() if d["date"] == day.isoformat())
    assert day_row["minutes"] == analytics_day
