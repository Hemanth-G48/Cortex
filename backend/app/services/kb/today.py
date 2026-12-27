"""Workflow glue — the daily "Today" command center.

Aggregates everything a single day needs into one payload, split into the
ritual phases the Today page renders:

- ``morning`` — plan the day: due reviews, next action, suggested sessions,
  today's schedule, upcoming deadlines.
- ``evening`` — close the day: what was captured, focus time logged, journal.

No AI is used and nothing is written — pure read-side aggregation over the
existing Phase 4/6 services (daily notes, revision, next-action, sessions).
"""

from __future__ import annotations

from datetime import date, datetime, timedelta

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.models import (
    Assignment,
    Course,
    DailyScheduleItem,
    DayReview,
    Exam,
    JournalEntry,
    KbDocument,
    LearningEvent,
    PomodoroSession,
    Task,
    Topic,
)
from app.services.analytics import focus_minutes_by_day
from app.services.kb import learner_state, study_priority, utcnow, weekly_review
from app.services.kb import mastery as mastery_service
from app.services.kb.daily_notes import get_today
from app.services.kb.day_window import day_bounds_utc, local_today
from app.services.kb.mastery_policy import OBSERVED_EVENT_TYPES
from app.services.kb.next_action import recommend
from app.services.kb.revision import revision_queue

_DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]

# Defaults applied by the orchestrator, owner not yet decided (P6-30). Display limits only; no state changes.
PRIORITY_TOPICS_LIMIT = 5
UPCOMING_ASSESSMENT_DAYS = 14
UPCOMING_ASSESSMENT_LIMIT = 5


def _deadline_dict(row: Assignment | Exam | Task) -> dict:
    if isinstance(row, Assignment):
        return {
            "kind": "assignment",
            "id": row.id,
            "title": row.title,
            "course_id": row.course_id,
            "due_date": row.due_date.isoformat() if row.due_date else None,
            "status": row.status,
        }
    if isinstance(row, Exam):
        return {
            "kind": "exam",
            "id": row.id,
            "title": row.title,
            "course_id": row.course_id,
            "due_date": row.date.isoformat() if row.date else None,
            "status": row.status,
        }
    return {
        "kind": "task",
        "id": row.id,
        "title": row.title,
        "due_date": row.due_date.isoformat() if row.due_date else None,
        "status": row.status,
    }


def _shared_reads(db: Session, user_id: int) -> tuple[dict, dict, dict]:
    """Gates, learner states and mastery scores for all of the user's topics, from one observed-results read.

    Every block of the Today payload reads these, so the observed events are loaded once, not once per subject.
    """
    topics = db.query(Topic).filter(Topic.user_id == user_id).order_by(Topic.id).all()
    ids = [t.id for t in topics]
    rows = mastery_service.observation_rows(db, user_id, ids)
    gates = mastery_service.gates_for_topics(db, user_id, topics, rows=rows)
    states = learner_state.user_states(db, user_id, gates=gates)
    mastery = mastery_service.mastery_by_topic(db, user_id, ids, rows=rows)
    return gates, states, mastery


def _priority_topics(db: Session, user_id: int, states: dict) -> list[dict]:
    """Top topics by the one study priority order (P6-18). Read-only."""
    topics = (
        db.query(Topic)
        .filter(Topic.user_id == user_id, Topic.status.in_(("pending", "confirmed")))
        .all()
    )
    if not topics:
        return []
    scores = study_priority.topic_priorities(db, user_id, topics, states=states)
    ranked = sorted(topics, key=lambda t: -scores[t.id]["score"])  # stable: ties keep topic id order
    return [
        {
            "topic_id": t.id,
            "topic_name": t.name,
            "subject_id": t.subject_id,
            "score": scores[t.id]["score"],
            "reason": scores[t.id]["reason"],
        }
        for t in ranked[:PRIORITY_TOPICS_LIMIT]
    ]


def _due_revision_items(queue_due: list[dict]) -> list[dict]:
    """Today's capped revision queue (P6-14), one item per topic. Overflow stays in ``upcoming``."""
    seen: set[int] = set()
    out: list[dict] = []
    for item in queue_due:
        if item["topic_id"] in seen:
            continue
        seen.add(item["topic_id"])
        out.append({
            "schedule_id": item["schedule_id"],
            "topic_id": item["topic_id"],
            "topic_name": item["topic_name"],
            "priority": item["priority"],
            "priority_reason": item["priority_reason"],
            "overdue_days": item["overdue_days"],
            "effective_due_date": item["effective_due_date"],
        })
    return out


def _upcoming_assessments(db: Session, day: date, course_ids: set[int]) -> list[dict]:
    if not course_ids:
        return []
    exams = (
        db.query(Exam)
        .filter(
            Exam.course_id.in_(course_ids),
            Exam.date >= day,
            Exam.date <= day + timedelta(days=UPCOMING_ASSESSMENT_DAYS),
        )
        .order_by(Exam.date.asc(), Exam.id.asc())
        .limit(UPCOMING_ASSESSMENT_LIMIT)
        .all()
    )
    return [
        {
            "id": e.id,
            "title": e.title,
            "course_id": e.course_id,
            "date": e.date.isoformat(),
            "days_until": (e.date - day).days,
        }
        for e in exams
    ]


def _activity_counts(db: Session, user_id: int, start: datetime, end: datetime) -> dict:
    """Observed results (practice, quiz, grade) and ``session`` activity events in [start, end)."""
    rows = (
        db.query(LearningEvent.event_type, func.count(LearningEvent.id))
        .filter(
            LearningEvent.user_id == user_id,
            LearningEvent.created_at >= start,
            LearningEvent.created_at < end,
        )
        .group_by(LearningEvent.event_type)
        .all()
    )
    counts = dict(rows)
    return {
        "observed_results": sum(counts.get(t, 0) for t in OBSERVED_EVENT_TYPES),
        "sessions": counts.get("session", 0),
    }


def _progress(db: Session, user_id: int, day: date, focus_by_day: dict[str, float]) -> dict:
    """Today and this calendar week (Monday to Sunday). Display only; never a mastery input."""
    week_start = day - timedelta(days=day.weekday())
    week_days = [week_start + timedelta(days=i) for i in range(7)]
    today_start, today_end = day_bounds_utc(day)  # stored instants are UTC; the day is the owner's local day
    week_start_dt, _ = day_bounds_utc(week_start)
    _, week_end_dt = day_bounds_utc(week_days[-1])
    today = _activity_counts(db, user_id, today_start, today_end)
    today["focus_minutes"] = focus_by_day.get(day.isoformat(), 0)
    week = _activity_counts(db, user_id, week_start_dt, week_end_dt)
    week["focus_minutes"] = sum(focus_by_day.get(d.isoformat(), 0) for d in week_days)
    return {"today": today, "week": week}


def today_overview(db: Session, user_id: int, day: date | None = None) -> dict:
    """One payload for the Today page (morning plan + evening close)."""
    day = day or local_today()
    start, end = day_bounds_utc(day)
    gates, states, mastery = _shared_reads(db, user_id)

    # ── Evening: what happened today ──
    # Focus minutes count COMPLETED pomodoros only (a running timer is not yet
    # earned focus time); unfinished sessions are still listed below.
    
    captured_docs = (
        db.query(KbDocument)
        .filter(
            KbDocument.user_id == user_id,
            KbDocument.created_at >= start,
            KbDocument.created_at < end,
            KbDocument.status != "deleted",
        )
        .order_by(KbDocument.created_at.desc())
        .all()
    )
    pomodoros = (
        db.query(PomodoroSession)
        .filter(
            PomodoroSession.user_id == user_id,
            PomodoroSession.start_time >= start,
            PomodoroSession.start_time < end,
        )
        .all()
    )
    journal = (
        db.query(JournalEntry)
        .filter(JournalEntry.user_id == user_id, JournalEntry.date == day)
        .order_by(JournalEntry.id.desc())
        .all()
    )
    schedule_items = (
        db.query(DailyScheduleItem)
        .filter(DailyScheduleItem.user_id == user_id, DailyScheduleItem.date == day)
        .order_by(DailyScheduleItem.time_range.asc())
        .all()
    )
    # Same definition as Analytics (completed Pomodoro + done vault
    # micro-sessions) so Today and Analytics always agree on the day's focus.
    focus_by_day = focus_minutes_by_day(db, user_id)
    focus_minutes = focus_by_day.get(day.isoformat(), 0)

    # ── Morning: what to do today ──
    queue = revision_queue(db, user_id, on=day, states=states)
    reviews = queue["due"]
    next_actions = recommend(db, user_id, limit=3, gates=gates, states=states)

    deadline_rows: list[Assignment | Exam | Task] = []
    courses = {
        c.id
        for c in db.query(Course).filter(Course.user_id == user_id).all()
    }
    if courses:
        deadline_rows.extend(
            db.query(Assignment)
            .filter(Assignment.course_id.in_(courses), Assignment.status != "Completed")
            .order_by(Assignment.due_date.asc())
            .limit(5)
            .all()
        )
        deadline_rows.extend(
            db.query(Exam)
            .filter(Exam.course_id.in_(courses), Exam.date >= day)
            .order_by(Exam.date.asc())
            .limit(5)
            .all()
        )
    deadline_rows.extend(
        db.query(Task)
        .filter(Task.user_id == user_id, Task.status != "Completed")
        .order_by(Task.due_date.asc())
        .limit(5)
        .all()
    )
    # Exams carry their date in .date, not .due_date — sort on the unified
    # deadline date so /api/kb/today never crashes with an upcoming exam.
    def _deadline_date(row: Assignment | Exam | Task) -> date:
        if isinstance(row, Exam):
            return row.date or date.max
        return row.due_date or date.max

    deadline_rows.sort(key=lambda r: (_deadline_date(r), r.id))
    deadlines = [_deadline_dict(r) for r in deadline_rows[:8]]

    daily = get_today(db, user_id)

    # ── Phase 0 daily loop: evening review + yesterday's carry-over ──
    review_row = (
        db.query(DayReview)
        .filter(DayReview.user_id == user_id, DayReview.date == day)
        .first()
    )
    review = (
        {
            "date": review_row.date.isoformat(),
            "summary": review_row.summary or "",
            "next_focus": review_row.next_focus or "",
            # Learning journal fields (NULL-safe for legacy rows).
            "learned": review_row.learned
            if isinstance(review_row.learned, str)
            else "",
            "edited": review_row.edited is True,
            "ai_used": bool(review_row.ai_used),
        }
        if review_row is not None
        else None
    )
    carry_row = (
        db.query(DayReview)
        .filter(DayReview.user_id == user_id, DayReview.date < day)
        .order_by(DayReview.date.desc())
        .first()
    )
    carry_over = (carry_row.next_focus or None) if carry_row is not None else None

    return {
        "date": day.isoformat(),
        "day_name": _DAYS[day.weekday()],
        "morning": {
            "reviews_due": reviews,
            "next_actions": next_actions,
            "schedule": [
                {
                    "id": s.id,
                    "time_range": s.time_range,
                    "activity": s.activity,
                    "category": s.category,
                    "done": s.done,
                    "source_type": s.source_type,
                    "source_id": s.source_id,
                }
                for s in schedule_items
            ],
            "deadlines": deadlines,
            # Reused from the daily-note aggregator so the UI shows the same
            # "vault captures today" list without a second query.
            "captured_documents": [
                {
                    "id": d.id,
                    "title": d.title or d.path_rel or f"doc {d.id}",
                    "doc_type": d.doc_type,
                    "char_count": d.char_count,
                    "quality_score": d.quality_score,
                }
                for d in captured_docs
            ],
        },
        "evening": {
            "focus_minutes": focus_minutes,
            "pomodoros": [
                {
                    "id": p.id,
                    "duration_minutes": p.duration_minutes,
                    "task_description": p.task_description,
                    "completed": p.completed,
                }
                for p in pomodoros
            ],
            "journal": [
                {
                    "id": j.id,
                    "mood": j.mood,
                    "content": (j.content or "")[:400],
                    "tags": j.tags,
                }
                for j in journal
            ],
            # Daily-note aggregator: documents + schedule + journal for the day.
            "daily": daily,
        },
        # Phase 0 daily loop: this day's review (or null) and the latest
        # earlier review's next_focus carried into today (or null).
        "review": review,
        "carry_over": carry_over,
        "captured_today_count": len(captured_docs),
        # P6-30 additive keys (no schema change). Ranking and revision reads are the existing services.
        "priority_topics": _priority_topics(db, user_id, states),
        "due_revisions": _due_revision_items(reviews),
        "upcoming_assessments": _upcoming_assessments(db, day, courses),
        "weak_areas": weekly_review._weak_topics(db, user_id, mastery=mastery, states=states),
        "progress": _progress(db, user_id, day, focus_by_day),
    }
