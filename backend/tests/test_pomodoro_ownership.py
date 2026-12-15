"""H3 — pomodoro list, delete and focus aggregation are scoped to the caller."""
from __future__ import annotations


def _signup(client, db_session, uname, email):
    resp = client.post(
        "/api/auth/signup",
        json={"name": "Pom", "username": uname, "email": email,
              "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    db_session.commit()
    return resp.json()["token"]


def _auth(token):
    return {"Authorization": f"Bearer {token}"}


def _create(client, token, minutes, start="2026-03-05T10:00:00"):
    resp = client.post(
        "/api/pomodoro-sessions",
        json={"start_time": start, "duration_minutes": minutes, "completed": True},
        headers=_auth(token),
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


def test_list_returns_only_the_callers_sessions(client, db_session):
    token_a = _signup(client, db_session, "pom-a", "pom-a@test.com")
    token_b = _signup(client, db_session, "pom-b", "pom-b@test.com")
    mine = _create(client, token_a, 25)
    theirs = _create(client, token_b, 30)

    resp = client.get("/api/pomodoro-sessions", headers=_auth(token_a))

    assert resp.status_code == 200, resp.text
    ids = [s["id"] for s in resp.json()]
    assert mine["id"] in ids
    assert theirs["id"] not in ids


def test_delete_another_users_session_is_404_and_keeps_it(client, db_session):
    from app.models import PomodoroSession

    token_a = _signup(client, db_session, "pom-c", "pom-c@test.com")
    token_b = _signup(client, db_session, "pom-d", "pom-d@test.com")
    theirs = _create(client, token_b, 30)

    resp = client.delete(f"/api/pomodoro-sessions/{theirs['id']}", headers=_auth(token_a))

    assert resp.status_code == 404, resp.text
    db_session.expire_all()
    assert db_session.query(PomodoroSession).filter(PomodoroSession.id == theirs["id"]).count() == 1


def test_delete_own_session_still_works(client, db_session):
    token_a = _signup(client, db_session, "pom-e", "pom-e@test.com")
    mine = _create(client, token_a, 25)

    resp = client.delete(f"/api/pomodoro-sessions/{mine['id']}", headers=_auth(token_a))

    assert resp.status_code == 200, resp.text


def test_focus_analytics_counts_only_the_callers_minutes(client, db_session):
    token_a = _signup(client, db_session, "pom-f", "pom-f@test.com")
    token_b = _signup(client, db_session, "pom-g", "pom-g@test.com")
    _create(client, token_a, 25)
    _create(client, token_b, 25)

    resp = client.get("/api/analytics/summary", headers=_auth(token_a))

    assert resp.status_code == 200, resp.text
    assert resp.json()["total_focus_minutes"] == 25
