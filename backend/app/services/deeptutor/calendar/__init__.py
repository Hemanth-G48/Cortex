"""Cortex's calendar engine, adapted from DeepTutor (commit 1961fbe).

The ``store`` here is Cortex's single event store: it keeps its own SQLite
file (``settings.CALENDAR_DB_PATH``) and carries two Cortex fields DeepTutor
lacks -- ``google_id`` (Google Calendar sync key) and ``is_completed``.
``adapter.py`` is Cortex-written glue that keeps the legacy
``/api/events`` response shape on top of this store.
"""

from .models import CalendarEntry, CalendarEvent, EventInput, Occurrence
from .store import CalendarStore, get_calendar_store

__all__ = [
    "CalendarEntry",
    "CalendarEvent",
    "CalendarStore",
    "EventInput",
    "Occurrence",
    "get_calendar_store",
]
