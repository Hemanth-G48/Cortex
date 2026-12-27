"""P8-GD-C (F7): planning and learning day decisions use the owner's day, not the process day.

Each test pins the process to UTC and the owner clock past the day boundary:
19:00 UTC on day D is 00:30 on day D+1 in CALENDAR_TIMEZONE (Asia/Kolkata), so the
process day (D) and the owner's day (D+1) differ.
"""
from __future__ import annotations

import time as systime
from datetime import date, datetime, timedelta

import pytest
from sqlalchemy.orm import Session

from app.models import Exam
from app.services.kb import day_window
from app.services.kb.next_action import _exam_days
from app.services.kb.reflections import week_start
from app.services.kb.roadmap_schedule import _days_payload
from app.services.kb.subjects import current_term


@pytest.fixture
def utc_process(monkeypatch):
    """Run the process in UTC, so the process day and the owner's day can differ."""
    monkeypatch.setenv("TZ", "UTC")
    systime.tzset()
    yield
    monkeypatch.undo()
    systime.tzset()


@pytest.fixture
def owner_clock(monkeypatch, utc_process):
    """Set the owner clock to 19:00 UTC on ``utc_day`` (00:30 the next day in the owner's zone)."""

    def set_utc_day(utc_day: date) -> date:
        instant = datetime.combine(utc_day, datetime.min.time()) + timedelta(hours=19)
        monkeypatch.setattr(day_window, "utcnow", lambda: instant)
        owner_day = day_window.local_today()
        assert owner_day == utc_day + timedelta(days=1)  # precondition: owner zone is ahead of UTC
        return owner_day

    return set_utc_day


def test_current_term_uses_owner_month(owner_clock):
    # 30 April (UTC) is already 1 May for the owner: Spring -> Summer.
    owner_day = owner_clock(date(2026, 4, 30))
    assert current_term() == current_term(owner_day) == "Summer 2026"


def test_week_start_uses_owner_day(owner_clock):
    # Sunday night (UTC) is already Monday for the owner: the week starts on that Monday.
    owner_day = owner_clock(date(2026, 12, 27))
    assert owner_day == date(2026, 12, 28)
    assert week_start() == date(2026, 12, 28)


def test_roadmap_schedule_days_start_on_owner_day(owner_clock):
    owner_day = owner_clock(date(2026, 12, 27))
    days = _days_payload([(0, []), (1, [])], ["09:00-10:00"])
    assert days[0]["date"] == owner_day.isoformat()
    assert days[1]["date"] == (owner_day + timedelta(days=1)).isoformat()


def test_exam_days_count_from_owner_day(owner_clock, db_session: Session):
    owner_day = owner_clock(date(2026, 12, 27))
    db_session.add(Exam(title="Owner-day exam", course_id=1, date=owner_day + timedelta(days=2)))
    db_session.commit()
    # Owner day 28 Dec, exam 30 Dec: two days. From the process day (27 Dec) it would be three.
    assert _exam_days(db_session, {1}) == {1: 2}
