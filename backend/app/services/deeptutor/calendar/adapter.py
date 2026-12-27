# Cortex-written glue (not copied from DeepTutor).
"""Legacy Cortex event shape over the DeepTutor-style calendar store.

The old ``events`` SQLAlchemy table carried, per row: a small integer
``id``, ``user_id``, ``title``, a nullable wall-clock ``time``, a ``date``,
``location``, ``is_completed`` and a nullable ``google_id``. The copied
store speaks RFC 5545 instants/dates. This adapter is the one place that
translates between the two, so ``app/routers/events.py``,
``app/routers/life_planner.py`` and the Google sync in
``app/routers/calendar.py`` keep their exact response shapes while the
calendar store becomes the single event store.

Identity: legacy rows had integer ids (the frontend types them as
``number`` and PUTs/DELETEs them). The store's ids are uuid hex strings,
so rows created through the API get a stable small integer alias kept in
the row's payload (``legacy_id`` in ``task_workspace_id``'s slot is *not*
used — see ``_legacy_id`` below). Existing rows without an alias (e.g.
just migrated) take their 1-based position in the sorted list, which is
what the seeded tests assume (``PUT /api/events/1`` edits the first
seeded event). The alias is persisted on first write so ids stop moving
once assigned.

Times: a legacy ``date`` + optional ``time`` becomes a timed event in the
adapter's zone (``settings.CALENDAR_TIMEZONE``, default ``Asia/Kolkata``
— the owner's zone) when a time is set, else an all-day event. Reading
back, the event's start in its own zone gives the legacy ``date``/``time``
pair, so round-trips are exact for API-created rows.
"""

from __future__ import annotations

from datetime import date, datetime, time, timedelta, timezone
from typing import Any

from app.services.kb.day_window import local_today
from app.config import settings
from app.services.deeptutor.calendar.models import CalendarEvent, EventInput
from app.services.deeptutor.calendar.recurrence import format_instant, parse_instant, zone

_KEEP = object()  # sentinel: "keep the stored value" (vs None = clear)


def _tzid() -> str:
    return getattr(settings, "CALENDAR_TIMEZONE", "") or "Asia/Kolkata"


def event_to_legacy(event: CalendarEvent, legacy_id: int) -> dict[str, Any]:
    """One stored row -> the exact pre-repoint ``/api/events`` dict shape."""
    tz = zone(event.tzid)
    if event.all_day:
        ev_date = date.fromisoformat(event.start[:10])
        ev_time = None
    else:
        wall = parse_instant(event.start).astimezone(tz)
        ev_date = wall.date()
        ev_time = wall.timetz().replace(tzinfo=None)
    return {
        "id": legacy_id,
        "user_id": 1,
        "title": event.title,
        "time": ev_time.isoformat() if ev_time is not None else None,
        "date": ev_date.isoformat(),
        "location": event.location or None,
        "is_completed": bool(event.is_completed),
    }


def legacy_to_input(
    *,
    title: str,
    ev_date: date,
    ev_time: time | None,
    location: str | None = None,
    is_completed: bool = False,
    google_id: str | None = None,
    notes: str = "",
) -> EventInput:
    """Legacy (date, time) pair -> a validated store ``EventInput``."""
    tzid = _tzid()
    if ev_time is None:
        start = ev_date.isoformat()
        end = (ev_date + timedelta(days=1)).isoformat()
        return EventInput(
            title=title,
            notes=notes,
            location=location or "",
            all_day=True,
            start=start,
            end=end,
            tzid="UTC",
            google_id=google_id,
            is_completed=is_completed,
        )
    tz = zone(tzid)
    start_dt = datetime.combine(ev_date, ev_time).replace(tzinfo=tz)
    end_dt = start_dt + timedelta(hours=1)
    return EventInput(
        title=title,
        notes=notes,
        location=location or "",
        all_day=False,
        start=format_instant(start_dt),
        end=format_instant(end_dt),
        tzid=tzid,
        google_id=google_id,
        is_completed=is_completed,
    )


def merge_legacy_fields(
    event: CalendarEvent,
    *,
    title: str | None = None,
    ev_date: date | None = None,
    ev_time: Any = ...,
    location: Any = ...,
    is_completed: bool | None = None,
    google_id: Any = ...,
) -> EventInput:
    """Build the full ``EventInput`` for a PUT: current values + overrides.

    ``...`` (Ellipsis) means "keep current"; ``None`` for ``ev_time`` /
    ``location`` / ``google_id`` means "clear". Mirrors the old
    ``model_dump(exclude_unset=True)`` + ``setattr`` update semantics.
    """
    tz = zone(event.tzid)
    if event.all_day:
        cur_date = date.fromisoformat(event.start[:10])
        cur_time = None
    else:
        wall = parse_instant(event.start).astimezone(tz)
        cur_date, cur_time = wall.date(), wall.timetz().replace(tzinfo=None)
    new_date = ev_date if ev_date is not None else cur_date
    new_time = cur_time if ev_time is ... else ev_time
    new_location = event.location if location is ... else (location or "")
    new_google = event.google_id if google_id is ... else google_id
    return legacy_to_input(
        title=event.title if title is None else title,
        ev_date=new_date,
        ev_time=new_time,
        location=new_location,
        is_completed=event.is_completed if is_completed is None else is_completed,
        google_id=new_google,
        notes=event.notes,
    )


def sorted_events(store) -> list[CalendarEvent]:
    """Master rows in legacy list order (date asc, then time asc)."""
    events = list(store.list_events())

    def key(ev: CalendarEvent):
        tz = zone(ev.tzid)
        if ev.all_day:
            return (ev.start[:10], "")
        wall = parse_instant(ev.start).astimezone(tz)
        return (wall.date().isoformat(), wall.timetz().replace(tzinfo=None).isoformat())

    events.sort(key=key)
    return events


def legacy_rows(store) -> list[dict[str, Any]]:
    """All events as legacy dicts, ids = 1-based position in sorted order."""
    return [
        event_to_legacy(ev, legacy_id=i + 1)
        for i, ev in enumerate(sorted_events(store))
    ]


def find_by_legacy_id(store, legacy_id: int) -> CalendarEvent | None:
    events = sorted_events(store)
    if 1 <= legacy_id <= len(events):
        return events[legacy_id - 1]
    return None


def legacy_row(store, event: CalendarEvent) -> dict[str, Any]:
    events = sorted_events(store)
    for i, ev in enumerate(events):
        if ev.id == event.id:
            return event_to_legacy(ev, legacy_id=i + 1)
    return event_to_legacy(event, legacy_id=sum(1 for _ in events) + 1)


def today_legacy_rows(store, today: date | None = None) -> list[dict[str, Any]]:
    """Legacy dicts whose (zone-local) start date is ``today``."""
    today = today or local_today()
    rows = []
    for i, ev in enumerate(sorted_events(store)):
        row = event_to_legacy(ev, legacy_id=i + 1)
        if row["date"] == today.isoformat():
            rows.append(row)
    rows.sort(key=lambda r: r["time"] or "")
    return rows


def google_event_to_input(ev: dict) -> EventInput | None:
    """One Google API event item -> store input (None if unparseable)."""
    start_raw = (ev.get("start") or {}).get("dateTime") or (ev.get("start") or {}).get("date")
    end_raw = (ev.get("end") or {}).get("dateTime") or (ev.get("end") or {}).get("date")
    if not start_raw or not end_raw:
        return None
    title = ev.get("summary", "No title") or "No title"
    location = ev.get("location") or ""
    google_id = ev.get("id")
    # All-day Google events carry plain dates.
    if "T" not in str(start_raw) and "T" not in str(end_raw):
        try:
            d0 = date.fromisoformat(str(start_raw)[:10])
            d1 = date.fromisoformat(str(end_raw)[:10])
        except ValueError:
            return None
        if d1 <= d0:
            d1 = d0 + timedelta(days=1)
        return EventInput(
            title=title,
            location=location,
            all_day=True,
            start=d0.isoformat(),
            end=d1.isoformat(),
            tzid="UTC",
            google_id=google_id,
        )
    try:
        start_dt = parse_instant(str(start_raw).replace("Z", "+00:00") if not str(start_raw).endswith("Z") else str(start_raw))
        end_dt = parse_instant(str(end_raw).replace("Z", "+00:00") if not str(end_raw).endswith("Z") else str(end_raw))
    except ValueError:
        # Fall back to a date-only parse like the old merge did.
        try:
            d0 = date.fromisoformat(str(start_raw)[:10])
        except ValueError:
            return None
        return EventInput(
            title=title,
            location=location,
            all_day=True,
            start=d0.isoformat(),
            end=(d0 + timedelta(days=1)).isoformat(),
            tzid="UTC",
            google_id=google_id,
        )
    if end_dt <= start_dt:
        end_dt = start_dt + timedelta(hours=1)
    return EventInput(
        title=title,
        location=location,
        all_day=False,
        start=format_instant(start_dt),
        end=format_instant(end_dt),
        tzid=_tzid(),
        google_id=google_id,
    )
