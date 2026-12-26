"""The owner's 'today' for Phase 6 day decisions (Fix-C).

Stored instants (``created_at``, ``due_date``, ``answered_at``) are naive UTC, from ``utcnow``. A day decision (today,
this week, the last 28 days, due by the end of today) is the owner's local calendar day. Queries compare stored
instants with ``day_bounds_utc``; Python-side bucketing uses ``local_day``.
"""

from __future__ import annotations

from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from app.config import settings
from app.services.kb import utcnow


def owner_zone() -> ZoneInfo:
    """The existing ``CALENDAR_TIMEZONE`` setting (default Asia/Kolkata), else UTC.

    Default applied by the orchestrator, owner not yet decided. UTC is the same fallback as ``day_plan._owner_tzid``.
    """
    try:
        return ZoneInfo(settings.CALENDAR_TIMEZONE)
    except (ZoneInfoNotFoundError, ValueError, TypeError):
        return ZoneInfo("UTC")


def local_day(instant: datetime) -> date:
    """The owner's local calendar day of a stored instant. A naive value is UTC, as the app stores it."""
    if instant.tzinfo is None:
        instant = instant.replace(tzinfo=timezone.utc)
    return instant.astimezone(owner_zone()).date()


def local_today() -> date:
    return local_day(utcnow())


def day_bounds_utc(day: date) -> tuple[datetime, datetime]:
    """``[start, end)`` of the owner's local ``day`` as naive UTC, to compare with stored instants."""
    zone = owner_zone()
    start = datetime.combine(day, time.min, tzinfo=zone)
    end = datetime.combine(day + timedelta(days=1), time.min, tzinfo=zone)
    return start.astimezone(timezone.utc).replace(tzinfo=None), end.astimezone(timezone.utc).replace(tzinfo=None)
