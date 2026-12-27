"""Google Calendar sync (events → calendar store, idempotent by google_id).

Storage moved from the legacy ``events`` table to the DeepTutor-style
calendar store (the single event store). Response shape is unchanged.

Overlap note: the sibling ``bugfix-small`` worker (cortex-16) changed
this router to return an empty list when Google is not connected
(instead of mock events). That behaviour is kept here: disconnected →
``[]`` and ``_mock_events`` is gone.
"""
from __future__ import annotations

from datetime import timedelta

from fastapi import APIRouter, Depends, Request
from sqlalchemy.orm import Session

from app.services.kb import utcnow
from app.database import get_db
from app.services import google_oauth
from app.services.deeptutor.calendar import adapter
from app.services.deeptutor.calendar.store import get_calendar_store

router = APIRouter(prefix="/api/calendar", tags=["calendar"])

CALENDAR_URL = "https://www.googleapis.com/calendar/v3/calendars/primary/events"


@router.get("/events")
def calendar_events(
    request: Request, db: Session = Depends(get_db)
) -> list[dict] | dict:
    # The calendar screen's occurrence range query shares this path:
    # ``GET /events?start=&end=&tz=`` returns expanded occurrences from
    # the store (see routers/calendar_store.py); a bare GET keeps the
    # Google-sync behaviour below.
    params = request.query_params
    if params.get("start") and params.get("end") and params.get("tz"):
        from app.services.deeptutor.calendar.recurrence import parse_instant

        return get_calendar_store().occurrences(
            parse_instant(params["start"]),
            parse_instant(params["end"]),
            params["tz"],
        )
    params = {
        "timeMin": utcnow().isoformat() + "Z",
        "timeMax": (utcnow() + timedelta(days=30)).isoformat() + "Z",
        "singleEvents": "true",
        "orderBy": "startTime",
        "maxResults": 100,
    }
    data = google_oauth.authorized_get(CALENDAR_URL, db, params=params)
    if data is None:
        # Not connected (bugfix-small behaviour, kept): no mock events.
        return []

    formatted: list[dict] = []
    store = get_calendar_store()
    for ev in data.get("items", []):
        start = (ev.get("start") or {}).get("dateTime") or (ev.get("start") or {}).get("date")
        title = ev.get("summary", "No title")
        formatted.append({
            "id": ev["id"],
            "title": title,
            "start": start,
            "end": (ev.get("end") or {}).get("dateTime") or (ev.get("end") or {}).get("date"),
            "location": ev.get("location"),
            "link": ev.get("htmlLink"),
        })
        # Idempotent merge into the calendar store, keyed by google_id
        # (re-sync patches the existing row; never duplicates).
        payload = adapter.google_event_to_input(ev)
        if payload is None or not payload.google_id:
            continue
        store.upsert_by_google_id(payload)
    return formatted
