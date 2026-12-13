"""Calendar screen wire API over the DeepTutor-style calendar store.

This is the HTTP surface the adapted DeepTutor calendar UI speaks
(``/api/calendar`` in DeepTutor): calendars CRUD, occurrence expansion
for a range, event create/patch/delete with edit scopes and undo,
search, and ICS export. It is a thin translation layer over
``app.services.deeptutor.calendar.store.CalendarStore`` — all storage,
recurrence, and validation logic lives in the store/models copied in
step 3a.

Deliberately NOT here (later steps): ``/stream`` (live revision SSE,
comes with the reminder runtime), ``/layers`` and ``/task-blocks`` and
``/automations/*`` (DeepTutor workspace/task-board concepts Cortex does
not have). The existing ``GET /api/calendar/events`` in
``routers/calendar.py`` is the Google-sync surface and is unchanged;
note it shares the ``/events`` path under this prefix and is matched by
having no query parameters, while ``GET /events?start=&end=&tz=`` here
is the occurrence range query. FastAPI keeps both routes; the range
route requires ``start``/``end``/``tz``.
"""

from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from pydantic import ValidationError
from sqlalchemy.orm import Session

from app.database import get_db
from app.services.deeptutor.calendar.ics import ics_filename, render_calendar
from app.services.deeptutor.calendar.recurrence import parse_instant
from app.services.deeptutor.calendar.models import (
    CalendarEntry,
    CalendarEvent,
    CalendarList,
    CalendarOk,
    CalendarRevision,
    CreateCalendar,
    EventInput,
    EventPatchRequest,
    OccurrenceList,
    UpdateCalendar,
)
from app.services.deeptutor.calendar.store import get_calendar_store

router = APIRouter(prefix="/api/calendar", tags=["calendar-store"])


def _store():
    return get_calendar_store()


def _not_found(exc: KeyError) -> HTTPException:
    return HTTPException(status_code=404, detail=f"Not found: {exc.args[0] if exc.args else exc}")


def _bad_request(exc: Exception) -> HTTPException:
    # ValidationError carries structured errors; surface the first message.
    if isinstance(exc, ValidationError) and exc.errors():
        detail = exc.errors()[0].get("msg") or "Invalid request."
    else:
        detail = str(exc) or "Invalid request."
    return HTTPException(status_code=400, detail=detail)


@router.get("/calendars", response_model=CalendarList)
def list_calendars(db: Session = Depends(get_db)):
    return _store().calendars()


@router.post("/calendars", response_model=dict)
def create_calendar_route(payload: CreateCalendar, db: Session = Depends(get_db)):
    try:
        return _store().create_calendar(payload)
    except (KeyError, ValueError, ValidationError) as exc:
        raise _bad_request(exc) from exc


@router.patch("/calendars/{calendar_id}")
def update_calendar_route(
    calendar_id: str, payload: UpdateCalendar, db: Session = Depends(get_db)
):
    try:
        return _store().update_calendar(calendar_id, payload)
    except KeyError as exc:
        raise _not_found(exc) from exc
    except (ValueError, ValidationError) as exc:
        raise _bad_request(exc) from exc


@router.delete("/calendars/{calendar_id}", response_model=CalendarRevision)
def delete_calendar_route(calendar_id: str, db: Session = Depends(get_db)):
    try:
        return _store().delete_calendar(calendar_id)
    except KeyError as exc:
        raise _not_found(exc) from exc
    except (ValueError, ValidationError) as exc:
        raise _bad_request(exc) from exc


@router.get("/events", response_model=OccurrenceList)
def list_occurrences(
    start: str = Query(...),
    end: str = Query(...),
    tz: str = Query(...),
    db: Session = Depends(get_db),
):
    try:
        # The store expands over aware datetimes; the wire is ISO strings.
        return _store().occurrences(parse_instant(start), parse_instant(end), tz)
    except (KeyError, ValueError, ValidationError) as exc:
        raise _bad_request(exc) from exc


@router.post("/events")
def create_event_route(payload: EventInput, db: Session = Depends(get_db)):
    try:
        return _store().create(payload)
    except (KeyError, ValueError, ValidationError) as exc:
        raise _bad_request(exc) from exc


@router.patch("/events/{event_id}")
def update_event_route(
    event_id: str, payload: EventPatchRequest, db: Session = Depends(get_db)
):
    try:
        return _store().update(event_id, payload)
    except KeyError as exc:
        raise _not_found(exc) from exc
    except (ValueError, ValidationError) as exc:
        raise _bad_request(exc) from exc


@router.delete("/events/{event_id}")
def delete_event_route(
    event_id: str,
    scope: str = Query(default="all"),
    occurrence: str | None = Query(default=None),
    db: Session = Depends(get_db),
):
    try:
        return _store().delete(event_id, scope=scope, occurrence=occurrence)
    except KeyError as exc:
        raise _not_found(exc) from exc
    except (ValueError, ValidationError) as exc:
        raise _bad_request(exc) from exc


@router.get("/search")
def search_events(
    q: str = Query(default=""),
    limit: int = Query(default=50, ge=1, le=200),
    db: Session = Depends(get_db),
):
    return _store().search(q, limit=limit)


@router.post("/undo/{token}", response_model=CalendarRevision)
def restore_event_route(token: str, db: Session = Depends(get_db)):
    try:
        return _store().restore(token)
    except KeyError as exc:
        raise _not_found(exc) from exc
    except (ValueError, ValidationError) as exc:
        raise _bad_request(exc) from exc


@router.get("/export.ics")
def export_ics(calendar_id: str | None = Query(default=None), db: Session = Depends(get_db)):
    calendars, events = _store().export(calendar_id)
    if calendar_id and not any(c.id == calendar_id for c in calendars):
        raise HTTPException(status_code=404, detail=f"Calendar not found: {calendar_id}")
    name = next((c.name for c in calendars if c.id == calendar_id), "")
    body = render_calendar(calendars, events, calendar_name=name or None)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    filename = ics_filename(f"{name or 'calendar'}-{stamp}")
    return Response(
        content=body,
        media_type="text/calendar; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )
