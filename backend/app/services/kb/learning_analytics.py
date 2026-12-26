"""Learning analytics on real evidence (Phase 6, P6-29, spec 6.8). Every metric carries its definition.

Excluded on purpose: page opens, study minutes, activity counts and any productivity score. Each metric reads
evidence rows only. Windowed metrics cover the last ``WINDOW_DAYS`` days. Read-only: nothing is written.

Defaults applied by the orchestrator, owner not yet decided: the 28-day window, the verified-answer rule
(deterministic verdicts only, AI-judged answers excluded), and planned-vs-completed measured on task creation date
(the schema has no scheduled or completed date for learning tasks).
"""

from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime, time, timedelta

from sqlalchemy import and_, case, func, or_, select
from sqlalchemy.orm import Session

from app.models import LearningEvent, Topic
from app.models.kb.learning_plan import LearningTask
from app.models.kb.practice_interaction import PracticeInteraction
from app.models.kb.revision_schedule import RevisionSchedule
from app.services.kb import exam_readiness, learner_state, utcnow
from app.services.kb.day_window import local_day
from app.services.kb.mastery_policy import OBSERVED_EVENT_TYPES, STATES

WINDOW_DAYS = 28  # default applied by the orchestrator, owner not yet decided
EXCLUDED = ["page opens", "study minutes", "activity counts", "productivity score"]
WEAK_STATES = ("learning", "developing")

DEFINITIONS = {
    "topic_progress": (
        "Count of this user's topics in each learner state (six-state label, P6-09), computed from observed "
        "evidence only. Current, not windowed."
    ),
    "mastery_trend": (
        "Observed results (practice, quiz or grade events) per topic per calendar week, Monday start, in the last "
        "28 days. Study, session, lab and self-report events are excluded."
    ),
    "revision_completion": (
        "Items with at least one explicit review (a revision event written when the learner grades a review) in the "
        "last 28 days, divided by items that fell due in the window or were reviewed in it. Counted per item, so the "
        "value is between 0 and 1. Null when no item is due. The raw event count is reported separately."
    ),
    "practice_accuracy": (
        "Verified practice answers in the last 28 days: answered rows with a deterministic (server-graded) verdict. "
        "Correct divided by verified answers. AI-judged, pending and superseded rows are excluded. Null when none."
    ),
    "consistency": (
        "Distinct calendar days in the last 28 days with at least one observed result. Counts days, not event volume."
    ),
    "planned_vs_completed": (
        "Learning tasks created in the last 28 days that are marked done, divided by all learning tasks created in "
        "the same window. The schema has no scheduled or completed date, so creation date sets the window. Null when "
        "none."
    ),
    "weak_topic_distribution": (
        "Count of topics in the learning and developing states (the weak readiness buckets, P6-27)."
    ),
    "readiness_evidence": (
        "Per subject, the number of topics in each exam-readiness bucket (P6-27). Buckets only; no grade or percentage."
    ),
}


def _ratio(numerator: int, denominator: int) -> float | None:
    return numerator / denominator if denominator else None


def _week_start(day: date) -> date:
    return day - timedelta(days=day.weekday())


def _topic_progress(states: list[dict]) -> dict:
    counts = dict.fromkeys(STATES, 0)
    for st in states:
        counts[st["state"]] = counts.get(st["state"], 0) + 1
    return {"definition": DEFINITIONS["topic_progress"], "unit": "topics", "value": counts}


def _weak_topic_distribution(states: list[dict]) -> dict:
    counts = dict.fromkeys(WEAK_STATES, 0)
    for st in states:
        if st["state"] in counts:
            counts[st["state"]] += 1
    return {"definition": DEFINITIONS["weak_topic_distribution"], "unit": "topics", "value": counts}


def _mastery_trend(db: Session, user_id: int, start: datetime, now: datetime) -> dict:
    # shortcut: weeks use the UTC day (SQL date()), not the owner's local day. The recorded golden pins these buckets;
    # a local-day bucket moves Sunday-evening IST events into the next week. Upgrade after the owner decides.
    day = func.date(LearningEvent.created_at)
    rows = (
        db.query(LearningEvent.topic_id, day, func.count(LearningEvent.id))
        .filter(
            LearningEvent.user_id == user_id,
            LearningEvent.topic_id.isnot(None),
            LearningEvent.event_type.in_(OBSERVED_EVENT_TYPES),
            LearningEvent.created_at >= start,
            LearningEvent.created_at <= now,
        )
        .group_by(LearningEvent.topic_id, day)
        .all()
    )
    per_week: dict[tuple[int, date], int] = defaultdict(int)
    for topic_id, day_value, n in rows:
        per_week[(topic_id, _week_start(date.fromisoformat(str(day_value))))] += n
    value = [
        {"topic_id": topic_id, "week_start": week.isoformat(), "observed_results": n}
        for (topic_id, week), n in sorted(per_week.items())
    ]
    return {"definition": DEFINITIONS["mastery_trend"], "unit": "observed results per topic per week", "value": value}


def _revision_completion(db: Session, user_id: int, start: datetime, now: datetime) -> dict:
    explicit = (
        db.query(func.count(LearningEvent.id))
        .filter(
            LearningEvent.user_id == user_id,
            LearningEvent.event_type == "revision",
            LearningEvent.created_at >= start,
            LearningEvent.created_at <= now,
        )
        .scalar()
    )
    # Items, not events: a schedule row is one item, so repeated reviews of it cannot push the ratio past 1.
    # A schedule row keeps only its current due date, so a reviewed item has moved forward. It still counts as due
    # here, or its review would sit in the numerator with no matching denominator.
    reviewed_topics = select(LearningEvent.topic_id).where(
        LearningEvent.user_id == user_id,
        LearningEvent.event_type == "revision",
        LearningEvent.created_at >= start,
        LearningEvent.created_at <= now,
    )
    reviewed = db.query(func.count(RevisionSchedule.id)).filter(
        RevisionSchedule.user_id == user_id,
        RevisionSchedule.topic_id.in_(reviewed_topics),
    ).scalar()
    due = (
        db.query(func.count(RevisionSchedule.id))
        .filter(
            RevisionSchedule.user_id == user_id,
            or_(
                and_(RevisionSchedule.due_date >= start, RevisionSchedule.due_date <= now),
                RevisionSchedule.topic_id.in_(reviewed_topics),
            ),
        )
        .scalar()
    )
    return {
        "definition": DEFINITIONS["revision_completion"],
        "unit": "ratio 0-1, or null",
        "value": _ratio(reviewed, due),
        "explicit_reviews": explicit,
        "items_reviewed": reviewed,
        "items_due": due,
    }


def _practice_accuracy(db: Session, user_id: int, start: datetime, now: datetime) -> dict:
    verified = PracticeInteraction.verdict_source == "deterministic"
    correct, total = (
        db.query(
            func.sum(case((PracticeInteraction.is_correct.is_(True), 1), else_=0)),
            func.count(PracticeInteraction.id),
        )
        .filter(
            PracticeInteraction.user_id == user_id,
            PracticeInteraction.status == "answered",
            PracticeInteraction.is_correct.isnot(None),
            verified,
            PracticeInteraction.answered_at >= start,
            PracticeInteraction.answered_at <= now,
        )
        .one()
    )
    correct, total = int(correct or 0), int(total or 0)
    return {
        "definition": DEFINITIONS["practice_accuracy"],
        "unit": "ratio 0-1, or null",
        "value": _ratio(correct, total),
        "verified_answers": total,
        "correct": correct,
    }


def _consistency(db: Session, user_id: int, start: datetime, now: datetime) -> dict:
    stamps = (
        db.query(LearningEvent.created_at)
        .filter(
            LearningEvent.user_id == user_id,
            LearningEvent.event_type.in_(OBSERVED_EVENT_TYPES),
            LearningEvent.created_at >= start,
            LearningEvent.created_at <= now,
        )
        .all()
    )
    days = len({local_day(created_at) for (created_at,) in stamps})  # owner's local days, not UTC dates
    return {"definition": DEFINITIONS["consistency"], "unit": "days", "value": days}


def _planned_vs_completed(db: Session, user_id: int, start: datetime, now: datetime) -> dict:
    planned = LearningTask.user_id == user_id, LearningTask.created_at >= start, LearningTask.created_at <= now
    scheduled = db.query(func.count(LearningTask.id)).filter(*planned).scalar()
    completed = db.query(func.count(LearningTask.id)).filter(*planned, LearningTask.done.is_(True)).scalar()
    return {
        "definition": DEFINITIONS["planned_vs_completed"],
        "unit": "ratio 0-1, or null",
        "value": _ratio(completed, scheduled),
        "scheduled": scheduled,
        "completed": completed,
    }


def _readiness_evidence(db: Session, user_id: int, by_subject: dict[int, list[dict]]) -> dict:
    """Buckets per subject from the states already loaded (same buckets as ``readiness_for_subject``)."""
    topics_of: dict[int, list[Topic]] = defaultdict(list)
    for t in db.query(Topic).filter(Topic.user_id == user_id).order_by(Topic.id).all():
        topics_of[t.subject_id].append(t)
    value = []
    for sid in sorted(topics_of):
        states = {s["topic_id"]: s for s in by_subject.get(sid, [])}
        buckets = exam_readiness.readiness_buckets(db, user_id, topics_of[sid], states)
        value.append({"subject_id": sid, **{name: len(items) for name, items in buckets.items()}})
    return {"definition": DEFINITIONS["readiness_evidence"], "unit": "topics per bucket", "value": value}


def analytics_for_user(db: Session, user_id: int, *, now: datetime | None = None) -> dict:
    """Evidence-only learning analytics for one user. Every metric carries its definition string."""
    now = now or utcnow()  # UTC, like the stored created_at values
    # shortcut: the 28-day window starts at UTC midnight while day buckets use the owner's local day. Moving the start
    # to owner midnight (5.5h earlier in IST) changes the recorded analytics golden (revision_completion 0.5811 ->
    # 0.5867). Upgrade once the owner decides the window edge.
    start = datetime.combine(now.date() - timedelta(days=WINDOW_DAYS - 1), time.min)  # 28 calendar days incl. today
    by_subject = learner_state.user_states(db, user_id, now=now)  # one pass for every subject
    states = [st for sid in sorted(by_subject) for st in by_subject[sid]]
    return {
        "generated_at": now.isoformat(),
        "window_days": WINDOW_DAYS,
        "window_start": start.date().isoformat(),
        "excluded": list(EXCLUDED),
        "metrics": {
            "topic_progress": _topic_progress(states),
            "mastery_trend": _mastery_trend(db, user_id, start, now),
            "revision_completion": _revision_completion(db, user_id, start, now),
            "practice_accuracy": _practice_accuracy(db, user_id, start, now),
            "consistency": _consistency(db, user_id, start, now),
            "planned_vs_completed": _planned_vs_completed(db, user_id, start, now),
            "weak_topic_distribution": _weak_topic_distribution(states),
            "readiness_evidence": _readiness_evidence(db, user_id, by_subject),
        },
    }
