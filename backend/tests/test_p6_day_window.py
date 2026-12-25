"""Fix-C (P6): one owner-local definition of 'today' across the Phase 6 day-boundary code.

Stored instants are naive UTC (``utcnow``). The owner's day is the local calendar day in ``settings.CALENDAR_TIMEZONE``.
Pinned instants: 2026-03-02 00:30 IST (= 2026-03-01 19:00 UTC) and 2026-03-02 23:30 IST (= 2026-03-02 18:00 UTC).
Events and due dates are stamped explicitly so the result does not depend on the machine clock or TZ variable.
"""

from __future__ import annotations

import sys
from datetime import date, datetime, timezone
from zoneinfo import ZoneInfo

import pytest

from app.models.kb.revision_schedule import RevisionSchedule
from app.services.kb import utcnow as _kb_utcnow
from app.services.kb.learning_analytics import analytics_for_user
from app.services.kb.mastery import log_event
from app.services.kb.revision import revision_queue
from app.services.kb.today import today_overview
from test_p6_daily_loop import _world

IST = ZoneInfo("Asia/Kolkata")


def _utc_naive(local: datetime) -> datetime:
    return local.replace(tzinfo=IST).astimezone(timezone.utc).replace(tzinfo=None)


PIN_0030 = _utc_naive(datetime(2026, 3, 2, 0, 30))  # 2026-03-01 19:00 UTC
PIN_2330 = _utc_naive(datetime(2026, 3, 2, 23, 30))  # 2026-03-02 18:00 UTC
PINS = [pytest.param(PIN_0030, id="0030-ist"), pytest.param(PIN_2330, id="2330-ist")]


@pytest.fixture
def pinned_clock(monkeypatch):
    """Pin ``utcnow()`` in every loaded ``app.*`` module that imported it (restored after the test)."""

    def pin(instant_utc: datetime) -> None:
        for name, mod in list(sys.modules.items()):
            if mod is None or not name.startswith("app."):
                continue
            if getattr(mod, "utcnow", None) is _kb_utcnow:
                monkeypatch.setattr(mod, "utcnow", lambda: instant_utc)

    return pin


def test_day_bounds_are_owner_local_day_in_utc():
    from app.services.kb.day_window import day_bounds_utc

    start, end = day_bounds_utc(date(2026, 3, 2))
    assert start == datetime(2026, 3, 1, 18, 30)  # 2026-03-02 00:00 IST
    assert end == datetime(2026, 3, 2, 18, 30)  # 2026-03-03 00:00 IST


@pytest.mark.parametrize("instant", PINS)
def test_local_today_is_owner_day_at_pinned_instant(pinned_clock, instant):
    from app.services.kb.day_window import local_today

    pinned_clock(instant)
    assert local_today() == date(2026, 3, 2)


@pytest.mark.parametrize("instant", PINS)
def test_today_counts_event_logged_at_pinned_instant(db_session, pinned_clock, instant):
    """An event stamped at the pinned instant is 'today' (owner day) in progress, with no explicit day passed."""
    db = db_session
    uid, _subject, topics = _world(db)
    pinned_clock(instant)
    event = log_event(db, uid, event_type="quiz", topic_id=topics[0].id, value=1.0, evidence_kind="observed")
    event.created_at = instant  # the DB default is CURRENT_TIMESTAMP, which a Python clock pin cannot reach
    db.commit()

    out = today_overview(db, uid)

    assert out["date"] == "2026-03-02"
    assert out["progress"]["today"]["observed_results"] == 1
    assert out["progress"]["week"]["observed_results"] == 1


@pytest.mark.parametrize("instant", PINS)
def test_due_revisions_use_owner_day(db_session, pinned_clock, instant):
    """Due today = due by the end of the owner's local day. 3 Mar 00:00 IST is not due on 2 Mar."""
    db = db_session
    uid, _subject, topics = _world(db)
    pinned_clock(instant)
    due_today = _utc_naive(datetime(2026, 3, 2, 8, 0))  # 2 Mar 08:00 IST, later today
    due_tomorrow = _utc_naive(datetime(2026, 3, 3, 0, 0))  # 3 Mar 00:00 IST, the next owner day
    db.query(RevisionSchedule).filter(RevisionSchedule.user_id == uid).delete()
    for topic, due in ((topics[0], due_today), (topics[1], due_tomorrow)):
        db.add(RevisionSchedule(user_id=uid, topic_id=topic.id, interval_days=1, ease=2.5, repetitions=1, due_date=due))
    db.commit()

    due_ids = {item["topic_id"] for item in revision_queue(db, uid)["due"]}

    assert due_ids == {topics[0].id}


@pytest.mark.parametrize("instant", PINS)
def test_analytics_window_and_consistency_use_owner_days(db_session, pinned_clock, instant):
    """Consistency counts the owner's local days. 1 Mar 23:00 IST and 2 Mar 00:30 IST are two days (UTC dates: one)."""
    db = db_session
    uid, _subject, topics = _world(db)
    pinned_clock(instant)
    for stamp in (_utc_naive(datetime(2026, 3, 1, 23, 0)), _utc_naive(datetime(2026, 3, 2, 0, 30))):
        event = log_event(db, uid, event_type="quiz", topic_id=topics[0].id, value=1.0, evidence_kind="observed")
        event.created_at = stamp
    db.commit()

    out = analytics_for_user(db, uid)

    assert out["metrics"]["consistency"]["value"] == 2  # counted by owner day, not UTC date (which gives 1)
