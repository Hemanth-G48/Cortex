"""Phase 8 W-L(2): the calendar store must start empty for every db_session test.

``tests/phase8_eval/runner.py`` rewrites ``CALENDAR_DB_PATH`` in os.environ when it is imported,
and ``test_p8_eval.py`` imports it at collection time. The per-test reset used to re-read that
env var, so it unlinked a different file than the one the app's store used. A one-hour event
from ``test_day_plan.py`` then survived into ``test_p8_plan_feasibility.py`` and added 60 busy
minutes. The import below reproduces the collection-time rewrite; the two tests run in file order.
"""
from __future__ import annotations

from datetime import date, datetime, time, timedelta

import phase8_eval.runner  # noqa: F401  (collection-time env rewrite, as in test_p8_eval.py)
from app.services.deeptutor.calendar.models import EventInput
from app.services.deeptutor.calendar.recurrence import zone
from app.services.deeptutor.calendar.store import get_calendar_store

DAY = date(2027, 3, 16)
TZID = "Asia/Kolkata"


def test_first_test_leaves_a_calendar_event(db_session):
    start = datetime.combine(DAY, time(10, 0), tzinfo=zone(TZID))
    get_calendar_store().create(
        EventInput(
            title="WL Leak Probe",
            all_day=False,
            start=start.isoformat(),
            end=(start + timedelta(hours=1)).isoformat(),
            tzid=TZID,
        )
    )


def test_second_test_starts_with_an_empty_calendar(db_session):
    window_start = datetime.combine(DAY, time.min, tzinfo=zone(TZID))
    occurrences = get_calendar_store().occurrences(
        window_start, window_start + timedelta(days=1), TZID
    )["occurrences"]
    assert [o.title for o in occurrences] == []
