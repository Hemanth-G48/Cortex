"""Calendar screen wire API (``/api/calendar`` store surface) tests.

Covers the router added for the DeepTutor calendar screen: calendars
CRUD, event create/patch/delete through the occurrence wire shape,
occurrence expansion of a recurring series in a range, search, undo,
and ICS export. Uses the shared ``client`` fixture, whose per-test
``db_session`` resets the file-backed calendar store and reseeds it, so
each test starts from the seeded demo events only.
"""

from __future__ import annotations

from datetime import date, timedelta

import pytest

TZ = "Asia/Kolkata"


def _range(days_before=3, days_after=10):
    today = date.today()
    return {
        "start": (today - timedelta(days=days_before)).isoformat() + "T00:00:00Z",
        "end": (today + timedelta(days=days_after)).isoformat() + "T00:00:00Z",
        "tz": TZ,
    }


def _timed(title, day_offset=0, rrule=None):
    day = date.today() + timedelta(days=day_offset)
    return {
        "title": title,
        "notes": "",
        "location": "",
        "all_day": False,
        "start": f"{day.isoformat()}T05:00:00Z",
        "end": f"{day.isoformat()}T06:00:00Z",
        "tzid": TZ,
        "rrule": rrule,
        "reminders": [],
        "color": None,
        "calendar_id": None,
        "task_id": None,
        "task_workspace_id": None,
    }


class TestCalendarStoreRoutes:
    def test_calendars_list_has_default(self, client):
        resp = client.get("/api/calendar/calendars")
        assert resp.status_code == 200
        body = resp.json()
        assert any(c["is_default"] for c in body["calendars"])
        assert body["revision"] >= 0

    def test_create_calendar_and_visible_round_trip(self, client):
        created = client.post(
            "/api/calendar/calendars",
            json={"name": "Study", "color": "#2f6fde"},
        )
        assert created.status_code == 200
        cal = created.json()["calendar"]
        assert cal["name"] == "Study"
        updated = client.patch(
            f"/api/calendar/calendars/{cal['id']}", json={"visible": False}
        )
        assert updated.status_code == 200
        assert updated.json()["calendar"]["visible"] is False

    def test_create_event_and_occurrences_show_it(self, client):
        created = client.post("/api/calendar/events", json=_timed("Deep work"))
        assert created.status_code == 200
        event = created.json()["event"]
        assert event["title"] == "Deep work"
        body = client.get("/api/calendar/events", params=_range()).json()
        titles = [o["title"] for o in body["occurrences"]]
        assert "Deep work" in titles
        occ = next(o for o in body["occurrences"] if o["title"] == "Deep work")
        assert occ["event_id"] == event["id"]
        assert occ["recurring"] is False

    def test_recurring_event_expands_each_occurrence(self, client):
        created = client.post(
            "/api/calendar/events",
            json=_timed("Gym", rrule="FREQ=WEEKLY;COUNT=3"),
        )
        assert created.status_code == 200
        body = client.get("/api/calendar/events", params=_range(3, 30)).json()
        gym = [o for o in body["occurrences"] if o["title"] == "Gym"]
        assert len(gym) == 3
        starts = [o["start"] for o in gym]
        assert starts == sorted(starts)
        assert all(o["recurring"] is True for o in gym)
        assert len({o["id"] for o in gym}) == 3

    def test_patch_and_delete_event(self, client):
        created = client.post("/api/calendar/events", json=_timed("Temp")).json()["event"]
        patched = client.patch(
            f"/api/calendar/events/{created['id']}",
            json={"changes": {"title": "Renamed"}, "scope": "all"},
        )
        assert patched.status_code == 200
        body = client.get("/api/calendar/events", params=_range()).json()
        assert "Renamed" in [o["title"] for o in body["occurrences"]]
        deleted = client.delete(f"/api/calendar/events/{created['id']}")
        assert deleted.status_code == 200
        token = deleted.json()["undo_token"]
        body = client.get("/api/calendar/events", params=_range()).json()
        assert "Renamed" not in [o["title"] for o in body["occurrences"]]
        restored = client.post(f"/api/calendar/undo/{token}")
        assert restored.status_code == 200
        body = client.get("/api/calendar/events", params=_range()).json()
        assert "Renamed" in [o["title"] for o in body["occurrences"]]

    def test_search_and_export(self, client):
        client.post("/api/calendar/events", json=_timed("Exam prep"))
        hits = client.get("/api/calendar/search", params={"q": "exam"}).json()["events"]
        assert any(h["title"] == "Exam prep" for h in hits)
        exported = client.get("/api/calendar/export.ics")
        assert exported.status_code == 200
        assert "Exam prep" in exported.text
        assert exported.headers["content-disposition"].endswith(".ics\"")

    def test_google_sync_route_still_empty_when_unconnected(self, client, monkeypatch):
        from app.services import google_oauth

        monkeypatch.setattr(google_oauth, "authorized_get", lambda *a, **k: None)
        resp = client.get("/api/calendar/events")
        assert resp.status_code == 200
        assert resp.json() == []

    def test_invalid_event_is_rejected(self, client):
        bad = _timed("Bad")
        bad["end"] = bad["start"]
        resp = client.post("/api/calendar/events", json=bad)
        # FastAPI validates the EventInput model (end after start) -> 422.
        assert resp.status_code == 422
