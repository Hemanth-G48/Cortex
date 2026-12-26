"""P6-29: learning analytics on real evidence (Phase 6 Wave 6, spec 6.8).

Behaviour under test: ``learning_analytics.analytics_for_user``. Each metric is computed from the source named in its
definition string. Study minutes, session activity, page opens and any productivity score never change a metric.
Synthetic user, topics and rows only; no model calls.
"""
from __future__ import annotations

from datetime import datetime, timedelta

from app.models import CurriculumSubject, LearningEvent, Topic, User
from app.models.kb.learning_plan import LearningPlan, LearningTask
from app.models.kb.practice_interaction import PracticeInteraction
from app.models.kb.revision_schedule import RevisionSchedule
from app.services.kb import learning_analytics
from app.services.kb.mastery import log_event

NOW = datetime(2026, 3, 2, 12, 0, 0)
METRICS = (
    "topic_progress",
    "mastery_trend",
    "revision_completion",
    "practice_accuracy",
    "consistency",
    "planned_vs_completed",
    "weak_topic_distribution",
    "readiness_evidence",
)


def _user(db, name="analytics"):
    user = User(name=name, username=name, email=f"{name}@example.test", password_hash="x", role="student")
    db.add(user)
    db.commit()
    return user


def _topic(db, user, name):
    subject = db.query(CurriculumSubject).first()
    topic = Topic(user_id=user.id, subject_id=subject.id, name=name, normalized_name=name.lower(),
                  status="confirmed", knowledge_type="memory")
    db.add(topic)
    db.commit()
    return topic


def _event(db, uid, when, *, event_type="quiz", topic=None, key=None, evidence_kind=None):
    ev = log_event(db, uid, event_type=event_type, topic_id=topic.id if topic else None, value=1.0,
                   event_key=key, evidence_kind=evidence_kind)
    db.flush()
    db.query(LearningEvent).filter(LearningEvent.id == ev.id).update({LearningEvent.created_at: when})
    db.commit()
    return ev


def _values(result: dict) -> dict:
    return {k: v for k, v in result.items() if k != "generated_at"}


def test_p6_analytics_excludes_study_minutes(db_session):
    db = db_session
    user = _user(db)
    topic = _topic(db, user, "Caching")
    _event(db, user.id, NOW - timedelta(days=2), topic=topic, key="obs:1", evidence_kind="observed")
    before = _values(learning_analytics.analytics_for_user(db, user.id, now=NOW))

    for i in range(10):
        _event(db, user.id, NOW - timedelta(days=i), event_type="study", topic=topic)
        _event(db, user.id, NOW - timedelta(days=i), event_type="session", topic=topic)
        _event(db, user.id, NOW - timedelta(days=i), event_type="lab", topic=topic)
    after = _values(learning_analytics.analytics_for_user(db, user.id, now=NOW))

    assert after == before


def test_p6_practice_accuracy_verified_only(db_session):
    db = db_session
    user = _user(db)
    topic = _topic(db, user, "Caching")

    def practice(status, is_correct, source, answered_at, n):
        for i in range(n):
            db.add(PracticeInteraction(
                user_id=user.id, question_id=1, topic_id=topic.id, status=status, is_correct=is_correct,
                verdict_source=source, answered_at=answered_at, idempotency_key=f"{status}:{source}:{i}:{is_correct}",
            ))
        db.commit()

    inside = NOW - timedelta(days=3)
    practice("answered", True, "deterministic", inside, 2)   # verified, correct
    practice("answered", False, "deterministic", inside, 1)  # verified, wrong
    practice("answered", True, "judge", inside, 4)           # AI-judged: not verified
    practice("pending", None, None, None, 3)                 # never answered
    practice("superseded", None, None, None, 3)              # replaced before answer
    practice("answered", True, "deterministic", NOW - timedelta(days=60), 5)  # outside the window

    metric = learning_analytics.analytics_for_user(db, user.id, now=NOW)["metrics"]["practice_accuracy"]

    assert metric["verified_answers"] == 3
    assert metric["correct"] == 2
    assert metric["value"] == 2 / 3


def test_p6_completion_counts_explicit_reviews_only(db_session):
    db = db_session
    user = _user(db)
    topics = [_topic(db, user, f"Topic {i}") for i in range(4)]
    due_days = [1, 2, 3, 40]  # the last one fell due before the window
    for topic, days in zip(topics, due_days):
        db.add(RevisionSchedule(user_id=user.id, topic_id=topic.id, interval_days=1,
                                due_date=NOW - timedelta(days=days)))
    db.commit()
    _event(db, user.id, NOW - timedelta(days=1), event_type="revision", topic=topics[0])
    _event(db, user.id, NOW - timedelta(days=2), event_type="revision", topic=topics[1])
    _event(db, user.id, NOW - timedelta(days=40), event_type="revision", topic=topics[3])  # outside window
    _event(db, user.id, NOW - timedelta(days=1), event_type="session", topic=topics[2])     # not a review

    metric = learning_analytics.analytics_for_user(db, user.id, now=NOW)["metrics"]["revision_completion"]

    assert metric["explicit_reviews"] == 2
    assert metric["items_reviewed"] == 2
    assert metric["items_due"] == 3
    assert metric["value"] == 2 / 3


def test_p6_completion_ratio_counts_items_not_repeat_reviews(db_session):
    db = db_session
    user = _user(db)
    reviewed, pending = _topic(db, user, "Reviewed often"), _topic(db, user, "Never reviewed")
    for topic in (reviewed, pending):
        db.add(RevisionSchedule(user_id=user.id, topic_id=topic.id, interval_days=1,
                                due_date=NOW - timedelta(days=1)))
    db.commit()
    for i in range(5):
        _event(db, user.id, NOW - timedelta(hours=i + 1), event_type="revision", topic=reviewed)

    metric = learning_analytics.analytics_for_user(db, user.id, now=NOW)["metrics"]["revision_completion"]

    assert metric["explicit_reviews"] == 5
    assert metric["items_reviewed"] == 1
    assert metric["items_due"] == 2
    assert metric["value"] == 0.5


def test_p6_completion_keeps_reviewed_items_in_denominator(db_session):
    # After a review the schedule row's due_date moves forward. The reviewed item must still count as due,
    # otherwise its review is in the numerator but not the denominator.
    db = db_session
    user = _user(db)
    reviewed, pending = _topic(db, user, "Reviewed"), _topic(db, user, "Pending")
    db.add(RevisionSchedule(user_id=user.id, topic_id=reviewed.id, interval_days=7,
                            due_date=NOW + timedelta(days=7)))  # moved forward by the review
    db.add(RevisionSchedule(user_id=user.id, topic_id=pending.id, interval_days=7,
                            due_date=NOW + timedelta(days=7)))  # not due, not reviewed
    db.commit()
    _event(db, user.id, NOW - timedelta(days=1), event_type="revision", topic=reviewed)

    metric = learning_analytics.analytics_for_user(db, user.id, now=NOW)["metrics"]["revision_completion"]

    assert metric["explicit_reviews"] == 1
    assert metric["items_reviewed"] == 1
    assert metric["items_due"] == 1
    assert metric["value"] == 1.0


def test_p6_default_clock_is_utc_like_stored_events(db_session, monkeypatch):
    # Stored events use the database clock, which is UTC. With a local-time default "now", a host west of UTC
    # would drop recent events that fall after its local now. The default must come from the project's UTC clock.
    monkeypatch.setattr(learning_analytics, "utcnow", lambda: NOW)
    user = _user(db_session)

    result = learning_analytics.analytics_for_user(db_session, user.id)

    assert result["generated_at"] == NOW.isoformat()


def test_p6_consistency_counts_days_not_volume(db_session):
    db = db_session
    user = _user(db)
    topic = _topic(db, user, "Caching")
    for i in range(50):
        _event(db, user.id, NOW - timedelta(days=1, minutes=i), topic=topic, key=f"burst:{i}",
               evidence_kind="observed")
    _event(db, user.id, NOW - timedelta(days=5), topic=topic, key="d5", evidence_kind="observed")
    _event(db, user.id, NOW - timedelta(days=27), topic=topic, key="d27", evidence_kind="observed")
    _event(db, user.id, NOW - timedelta(days=40), topic=topic, key="old", evidence_kind="observed")

    metric = learning_analytics.analytics_for_user(db, user.id, now=NOW)["metrics"]["consistency"]

    assert metric["value"] == 3


def test_p6_every_metric_has_definition(db_session):
    db = db_session
    user = _user(db)
    topic = _topic(db, user, "Caching")
    _event(db, user.id, NOW - timedelta(days=1), topic=topic, key="obs:1", evidence_kind="observed")

    result = learning_analytics.analytics_for_user(db, user.id, now=NOW)

    assert tuple(result["metrics"]) == METRICS
    for name, metric in result["metrics"].items():
        assert isinstance(metric.get("definition"), str), name
        assert metric["definition"].strip(), name
    assert {"page opens", "study minutes", "activity counts", "productivity score"} <= set(result["excluded"])


def test_p6_planned_vs_completed_counts_tasks_planned_in_window(db_session):
    db = db_session
    user = _user(db)
    plan = LearningPlan(user_id=user.id, goal="Caching course")
    db.add(plan)
    db.commit()
    for i, (days, done) in enumerate([(1, True), (5, False), (6, True), (60, True)]):
        task = LearningTask(plan_id=plan.id, user_id=user.id, title=f"Task {i}", done=done,
                            created_at=NOW - timedelta(days=days))
        db.add(task)
    db.commit()

    metric = learning_analytics.analytics_for_user(db, user.id, now=NOW)["metrics"]["planned_vs_completed"]

    assert metric["scheduled"] == 3
    assert metric["completed"] == 2
    assert metric["value"] == 2 / 3


def test_p6_mastery_trend_counts_observed_per_topic_week(db_session):
    db = db_session
    user = _user(db)
    a, b = _topic(db, user, "Caching"), _topic(db, user, "Indexes")
    _event(db, user.id, datetime(2026, 2, 22, 9), topic=a, key="a1", evidence_kind="observed")  # Sun, week of 16 Feb
    _event(db, user.id, datetime(2026, 2, 23, 9), topic=a, key="a2", evidence_kind="observed")  # Mon, week of 23 Feb
    _event(db, user.id, datetime(2026, 2, 23, 10), topic=a, key="a3", evidence_kind="observed")
    _event(db, user.id, datetime(2026, 3, 1, 9), topic=a, key="a4", evidence_kind="observed")   # Sun, week of 23 Feb
    _event(db, user.id, datetime(2026, 2, 23, 11), topic=b, key="b1", evidence_kind="observed")
    _event(db, user.id, datetime(2026, 2, 23, 12), event_type="study", topic=a)                # not observed

    trend = learning_analytics.analytics_for_user(db, user.id, now=NOW)["metrics"]["mastery_trend"]["value"]

    assert trend == [
        {"topic_id": a.id, "week_start": "2026-02-16", "observed_results": 1},
        {"topic_id": a.id, "week_start": "2026-02-23", "observed_results": 3},
        {"topic_id": b.id, "week_start": "2026-02-23", "observed_results": 1},
    ]


def test_p6_empty_user_gives_null_ratios_not_zero(db_session):
    db = db_session
    user = _user(db)

    metrics = learning_analytics.analytics_for_user(db, user.id, now=NOW)["metrics"]

    assert metrics["practice_accuracy"]["value"] is None
    assert metrics["revision_completion"]["value"] is None
    assert metrics["planned_vs_completed"]["value"] is None
    assert metrics["mastery_trend"]["value"] == []
    assert metrics["readiness_evidence"]["value"] == []
    assert metrics["consistency"]["value"] == 0
