"""analytics summary focus and XP figures are the caller's own, never another user's."""
from __future__ import annotations

from datetime import datetime


def _signup(client, db_session, uname, email):
    resp = client.post(
        "/api/auth/signup",
        json={"name": "Scope", "username": uname, "email": email,
              "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    db_session.commit()
    return resp.json()["token"]


def _auth(token):
    return {"Authorization": f"Bearer {token}"}


def _pomodoro(client, token, minutes):
    resp = client.post(
        "/api/pomodoro-sessions",
        json={
            "start_time": datetime.now().isoformat(),
            "duration_minutes": minutes,
            "completed": True,
        },
        headers=_auth(token),
    )
    assert resp.status_code == 200, resp.text


def _set_progress(db_session, username, xp, level, streak):
    from app.models import User

    user = db_session.query(User).filter(User.username == username).one()
    user.total_xp = xp
    user.current_level = level
    user.current_streak = streak
    db_session.commit()


def test_summary_reports_each_users_own_focus_and_xp(client, db_session):
    token_a = _signup(client, db_session, "scope-a", "scope-a@test.com")
    token_b = _signup(client, db_session, "scope-b", "scope-b@test.com")
    _pomodoro(client, token_a, 25)
    _pomodoro(client, token_a, 50)
    _pomodoro(client, token_b, 10)
    _set_progress(db_session, "scope-a", xp=300, level=3, streak=2)
    _set_progress(db_session, "scope-b", xp=9000, level=9, streak=40)

    a = client.get("/api/analytics/summary", headers=_auth(token_a))
    b = client.get("/api/analytics/summary", headers=_auth(token_b))

    assert a.status_code == 200 and b.status_code == 200, (a.text, b.text)
    a, b = a.json(), b.json()
    assert a["total_focus_minutes"] == 75
    assert a["weekly_focus_minutes"] == 75
    assert (a["total_xp"], a["level"], a["current_streak"]) == (300, 3, 2)
    assert b["total_focus_minutes"] == 10
    assert b["weekly_focus_minutes"] == 10
    assert (b["total_xp"], b["level"], b["current_streak"]) == (9000, 9, 40)
