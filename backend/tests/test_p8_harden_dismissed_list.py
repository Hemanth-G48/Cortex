"""Phase 8 W-L(3): GET /api/kb/recommendations/dismissed lists the dismissals that still hide an item.

The Today Restore control used to be session-only: after a reload nothing could restore a
dismissed item because the list endpoint hides it. These tests pin the dismissed list: it shows
each dismissal that still holds (same status, fingerprint and reappearance-time rule as the
list), it empties after restore, and an expired dismissal drops out.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta

import pytest

from app.models import Assignment, Course
from app.services.kb import next_action as next_action_service
from app.services.kb.intel_state import get_state
from app.services.security import decode_bearer_token


@pytest.fixture(autouse=True)
def _disable_ai(monkeypatch):
    monkeypatch.setattr("app.config.settings.AI_ENABLED", False)


def _signup(client, uname="wl-dismissed", email="wl-dismissed@test.com") -> str:
    resp = client.post(
        "/api/auth/signup",
        json={"name": "WLD", "username": uname, "email": email,
              "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["token"]


def _auth(token):
    return {"Authorization": f"Bearer {token}"}


def _two_deadlines(db_session, token) -> str:
    uid = decode_bearer_token(token)["user_id"]
    course = Course(user_id=uid, title="Data Structures")
    db_session.add(course)
    db_session.flush()
    today = date.today()
    db_session.add(Assignment(course_id=course.id, title="Essay", due_date=today + timedelta(days=1)))
    db_session.add(Assignment(course_id=course.id, title="Quiz", due_date=today + timedelta(days=2)))
    db_session.commit()
    essay = db_session.query(Assignment).filter(Assignment.title == "Essay").one()
    return f"deadline:assignments:{essay.id}"


def _dismissed(client, token):
    resp = client.get("/api/kb/recommendations/dismissed", headers=_auth(token))
    assert resp.status_code == 200, resp.text
    return resp.json()


def _listed_ids(client, token) -> set[str]:
    resp = client.get("/api/kb/recommendations?limit=5", headers=_auth(token))
    assert resp.status_code == 200, resp.text
    return {i["id"] for i in resp.json()["items"]}


def test_dismissed_item_is_listed_with_its_reevaluation_condition(client, db_session):
    token = _signup(client)
    target = _two_deadlines(db_session, token)
    assert client.post(f"/api/kb/recommendations/{target}/dismiss", headers=_auth(token)).status_code == 200

    body = _dismissed(client, token)
    assert body["total"] == 1
    item = body["items"][0]
    assert item["id"] == target
    assert item["title"] == "Essay"
    assert item["dismissed_at"]
    assert item["reevaluate_after"]
    assert item["reevaluate_when"] == "deadline_passed"
    assert target not in _listed_ids(client, token)


def test_dismissed_list_is_empty_after_restore(client, db_session):
    token = _signup(client, "wl-restore", "wl-restore@test.com")
    target = _two_deadlines(db_session, token)
    client.post(f"/api/kb/recommendations/{target}/dismiss", headers=_auth(token))
    assert _dismissed(client, token)["total"] == 1

    client.post(f"/api/kb/recommendations/{target}/restore", headers=_auth(token))

    assert _dismissed(client, token) == {"items": [], "total": 0}
    assert target in _listed_ids(client, token)


def test_expired_dismissal_leaves_the_dismissed_list(client, db_session):
    token = _signup(client, "wl-expired", "wl-expired@test.com")
    target = _two_deadlines(db_session, token)
    client.post(f"/api/kb/recommendations/{target}/dismiss", headers=_auth(token))
    uid = decode_bearer_token(token)["user_id"]
    row = get_state(db_session, uid, next_action_service.SUPPRESS_KIND, target)
    row.reevaluate_after = datetime(2000, 1, 1)
    db_session.commit()

    assert _dismissed(client, token)["total"] == 0
    assert target in _listed_ids(client, token)


def test_dismissed_list_matches_what_the_list_hides(client, db_session):
    token = _signup(client, "wl-match", "wl-match@test.com")
    target = _two_deadlines(db_session, token)
    client.post(f"/api/kb/recommendations/{target}/dismiss", headers=_auth(token))

    listed = _listed_ids(client, token)
    hidden_ids = {i["id"] for i in _dismissed(client, token)["items"]}
    assert target in hidden_ids
    assert hidden_ids.isdisjoint(listed)
