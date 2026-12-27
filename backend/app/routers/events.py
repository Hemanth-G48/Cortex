"""Cortex events CRUD, backed by the DeepTutor-style calendar store.

URLs and response shapes are unchanged from the SQLAlchemy version
(``GET/POST /api/events``, ``PUT/DELETE /api/events/{id}``,
``GET /api/events/today`` returning ``EventResponse`` dicts); only the
storage moved. The legacy ``events`` table stays in place, untouched,
until the owner runs ``scripts/migrate_events_to_calendar.py``.
"""

from datetime import date
from typing import List

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.services.kb.day_window import local_today
from app.database import get_db
from app.schemas.event import EventCreate, EventUpdate, EventResponse
from app.services.deeptutor.calendar import adapter
from app.services.deeptutor.calendar.models import EventPatchRequest
from app.services.deeptutor.calendar.store import CalendarStore, get_calendar_store

router = APIRouter(prefix="/api", tags=["events"])


def _store() -> CalendarStore:
    return get_calendar_store()


@router.get("/events", response_model=List[EventResponse])
def list_events(db: Session = Depends(get_db)):
    return adapter.legacy_rows(_store())


@router.post("/events", response_model=EventResponse)
def create_event(data: EventCreate, db: Session = Depends(get_db)):
    payload = adapter.legacy_to_input(
        title=data.title,
        ev_date=data.date,
        ev_time=data.time,
        location=data.location,
        is_completed=data.is_completed,
    )
    created = _store().create(payload)["event"]
    return adapter.legacy_row(_store(), created)


@router.put("/events/{event_id}", response_model=EventResponse)
def update_event(event_id: int, data: EventUpdate, db: Session = Depends(get_db)):
    store = _store()
    event = adapter.find_by_legacy_id(store, event_id)
    if event is None:
        raise HTTPException(404, "Event not found")
    changes = data.model_dump(exclude_unset=True)
    merged = adapter.merge_legacy_fields(
        event,
        title=changes.get("title"),
        ev_date=changes.get("date"),
        ev_time=changes["time"] if "time" in changes else ...,
        location=changes["location"] if "location" in changes else ...,
        is_completed=changes.get("is_completed"),
    )
    # Full-row patch through the store core (scope "all").
    store.update(event.id, EventPatchRequest(changes=merged.model_dump(exclude_unset=True)))
    updated = store.get_event(event.id)
    assert updated is not None  # just patched; cannot have vanished
    return adapter.legacy_row(store, updated)


@router.delete("/events/{event_id}")
def delete_event(event_id: int, db: Session = Depends(get_db)):
    store = _store()
    event = adapter.find_by_legacy_id(store, event_id)
    if event is None:
        raise HTTPException(404, "Event not found")
    try:
        store.delete_event(event.id)
    except KeyError:
        raise HTTPException(404, "Event not found")
    return {"ok": True}


@router.get("/events/today", response_model=List[EventResponse])
def events_today(db: Session = Depends(get_db)):
    return adapter.today_legacy_rows(_store(), local_today())
