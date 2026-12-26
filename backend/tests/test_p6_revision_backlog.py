"""P6-14: revision backlog cap and missed-review spacing (D23: 15 due per day, 14-day overdue cutoff).

Behaviour under test: ``services/kb/revision.py`` ``due_reviews``, ``revision_queue`` and ``materialize_due``.
Existing ``test_kb_revision.py`` covers the FSRS update and the basic due queue, not backlog handling.
Synthetic users and topics only. Days are simulated with the ``on`` argument; no clock is patched.
"""
from __future__ import annotations

from datetime import date, datetime, time, timedelta

from app.config import settings
from app.models import CurriculumSubject, DailyScheduleItem, RevisionSchedule, Topic, User
from app.services.kb import revision as revision_service

TODAY = date(2026, 6, 10)
CAP = 15
CUTOFF = 14


def _user(db, tag: str) -> int:
    user = User(name=tag, username=tag, email=f"{tag}@example.test", password_hash="x", role="student")
    db.add(user)
    db.commit()
    return user.id


def _schedules(db, uid: int, days_overdue: list[int]) -> list[int]:
    """One topic and one schedule row per entry; a negative value is days in the future."""
    subject = db.query(CurriculumSubject).first()
    ids = []
    for i, days in enumerate(days_overdue):
        n = db.query(Topic).filter(Topic.user_id == uid).count()
        topic = Topic(user_id=uid, subject_id=subject.id, name=f"T{n}", normalized_name=f"t{n}", status="confirmed")
        db.add(topic)
        db.flush()
        due = datetime.combine(TODAY - timedelta(days=days), time(9, 0))
        db.add(RevisionSchedule(user_id=uid, topic_id=topic.id, interval_days=1, ease=2.5, repetitions=0, due_date=due))
        ids.append(topic.id)
    db.commit()
    return ids


def test_p6_default_settings_are_the_d23_defaults():
    assert settings.REVISION_DAILY_CAP == CAP and settings.REVISION_OVERDUE_CUTOFF_DAYS == CUTOFF


def test_p6_backlog_cap_spreads_overdue(db_session):
    db = db_session
    uid = _user(db, "cap_user")
    backlog = _schedules(db, uid, [3] * 40)  # 40 reviews, all 3 days overdue (inside the cutoff)
    natural = _schedules(db, uid, [-1] * 10)  # 10 reviews already due tomorrow

    queue = revision_service.revision_queue(db, uid, on=TODAY)
    assert len(queue["due"]) == CAP
    assert len(revision_service.due_reviews(db, uid, on=TODAY)) == CAP
    assert all(i["effective_due_date"] == TODAY.isoformat() for i in queue["due"])

    # The 25 overflow reviews move to later days; no day exceeds the cap, tomorrow keeps its 10 and takes 5.
    per_day: dict[str, int] = {}
    for item in queue["upcoming"]:
        if item["topic_id"] in backlog:
            per_day[item["effective_due_date"]] = per_day.get(item["effective_due_date"], 0) + 1
    assert sum(per_day.values()) == 25
    tomorrow = (TODAY + timedelta(days=1)).isoformat()
    assert per_day[tomorrow] == CAP - 10
    assert all(n <= CAP for n in per_day.values())
    # Nothing is lost and nothing is shown twice.
    seen = [i["topic_id"] for i in queue["due"]] + [i["topic_id"] for i in queue["upcoming"] if i["topic_id"] in backlog]
    assert sorted(seen) == sorted(backlog)
    # Natural future reviews are untouched.
    assert not any(i["topic_id"] in natural and i["reschedule_reason"] for i in queue["upcoming"])
    # Reads change nothing in the schedule.
    assert db.query(RevisionSchedule).filter(RevisionSchedule.due_date < datetime.combine(TODAY, time.min)).count() == 40


def test_p6_missed_reviews_bounded_after_30_idle_days(db_session):
    db = db_session
    uid = _user(db, "idle_user")
    ids = _schedules(db, uid, [30 - (i % 3) for i in range(40)])  # reviews due 28-30 days ago, none done since
    for offset in range(0, 31):  # simulate 30 more idle days, one look per day
        day = TODAY + timedelta(days=offset)
        assert len(revision_service.due_reviews(db, uid, on=day)) <= CAP
    last = revision_service.revision_queue(db, uid, on=TODAY + timedelta(days=30))
    assert 0 < len(last["due"]) <= CAP
    assert all(i["overdue_days"] > CUTOFF and i["reschedule_reason"] for i in last["due"])
    assert {i["topic_id"] for i in last["due"]} <= set(ids)


def test_p6_materialize_never_exceeds_cap_in_a_day(db_session):
    db = db_session
    uid = _user(db, "mat_user")
    _schedules(db, uid, [2] * 20)
    assert revision_service.materialize_due(db, uid, on=TODAY) == CAP
    assert revision_service.materialize_due(db, uid, on=TODAY) == 0
    blocks = db.query(DailyScheduleItem).filter(
        DailyScheduleItem.user_id == uid, DailyScheduleItem.date == TODAY, DailyScheduleItem.activity.like("Review:%")
    ).count()
    assert blocks == CAP


def test_p6_reschedule_reason_recorded(db_session):
    db = db_session
    uid = _user(db, "reason_user")
    fresh, stale, late = _schedules(db, uid, [0]), _schedules(db, uid, [20]), _schedules(db, uid, [3] * 10)
    queue = revision_service.revision_queue(db, uid, on=TODAY)  # 12 reviews: all fit under the cap
    by_topic = {i["topic_id"]: i for i in queue["due"]}
    assert len(queue["due"]) == 12 and queue["upcoming"] == []

    assert by_topic[fresh[0]]["reschedule_reason"] is None  # due today, inside the cutoff
    assert by_topic[fresh[0]]["overdue_days"] == 0
    assert all(by_topic[t]["reschedule_reason"] is None and by_topic[t]["overdue_days"] == 3 for t in late)
    assert by_topic[stale[0]]["overdue_days"] == 20
    assert f"{CUTOFF}" in by_topic[stale[0]]["reschedule_reason"]  # past the cutoff: re-spaced, not carried as is
    # Within-cutoff reviews come before the stale one.
    assert queue["due"][-1]["topic_id"] == stale[0]

    # Overflow past the cap carries the cap and its new date.
    other = _user(db, "overflow_user")
    _schedules(db, other, [3] * 20)
    overflow = revision_service.revision_queue(db, other, on=TODAY)["upcoming"]
    assert len(overflow) == 5
    assert all(f"{CAP}" in i["reschedule_reason"] and i["effective_due_date"] > TODAY.isoformat() for i in overflow)
