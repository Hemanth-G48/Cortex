"""Study analytics aggregation (99-phase plan, Group 11).

Aggregates focus hours (``pomodoro_sessions``), assignment completion rate,
GPA (via ``services.grade_calc``), XP/level and a 52-week focus heatmap.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.services.kb.day_window import local_today
from app.models import (
    Assignment,
    Course,
    CourseWeight,
    Grade,
    MicroSession,
    PomodoroSession,
    User,
)
from app.services import grade_calc


def _completed_focus(pomos: list[PomodoroSession]) -> list[PomodoroSession]:
    return [p for p in pomos if p.completed]


def _focus_entries(db: Session, user_id: int) -> list[tuple[datetime, int]]:
    """The single definition of earned focus time, for one user.

    Completed Pomodoro sessions and done vault micro-sessions are both real
    focused work; each record contributes its duration once. A completed
    Pomodoro no longer spawns a micro-session, so a new session is counted
    exactly once here.
    """
    entries: list[tuple[datetime, int]] = []
    pomos = (
        db.query(PomodoroSession).filter(PomodoroSession.user_id == user_id).all()
    )
    for p in _completed_focus(pomos):
        if p.start_time is not None:
            entries.append((p.start_time, p.duration_minutes or 0))
    sessions = (
        db.query(MicroSession)
        .filter(
            MicroSession.user_id == user_id,
            MicroSession.status == "done",
            MicroSession.completed_at.isnot(None),
        )
        .all()
    )
    for s in sessions:
        if s.completed_at is not None:
            entries.append((s.completed_at, s.duration_mins or 0))
    return entries


def focus_minutes_by_day(db: Session, user_id: int) -> dict[str, int]:
    """Completed focus minutes per ISO date from EVERY focus source, for one user.

    Pomodoro timers and the vault's own micro-sessions (``POST
    /api/kb/sessions/start`` → ``/complete``) both count as focused work, so the
    analytics bars/heatmap reflect real study time instead of only the pomodoro
    table (audit defect #69). See ``_focus_entries`` for the shared definition.
    """
    by_date: dict[str, int] = {}
    for when, minutes in _focus_entries(db, user_id):
        key = when.date().isoformat()
        by_date[key] = by_date.get(key, 0) + minutes
    return by_date


def analytics_summary(db: Session, user_id: int) -> dict:
    """Headline stats for the Analytics page stat cards."""
    user = db.get(User, user_id)
    entries = _focus_entries(db, user_id)
    own_course_ids = select(Course.id).where(Course.user_id == user_id)
    assignments = db.query(Assignment).filter(Assignment.course_id.in_(own_course_ids)).all()

    total_focus_minutes = sum(minutes for _, minutes in entries)
    week_ago = datetime.now() - timedelta(days=7)
    weekly_focus_minutes = sum(
        minutes for when, minutes in entries if when >= week_ago
    )

    completed_count = sum(1 for a in assignments if a.status == "Completed")
    completion_rate = round(completed_count / len(assignments) * 100, 1) if assignments else 0.0

    gpa = _cumulative_gpa(db, user_id)

    return {
        "total_focus_minutes": total_focus_minutes,
        "weekly_focus_minutes": weekly_focus_minutes,
        "completed_assignments": completed_count,
        "total_assignments": len(assignments),
        "completion_rate": completion_rate,
        "gpa": gpa,
        "total_xp": user.total_xp if user else 0,
        "level": user.current_level if user else 0,
        "current_streak": user.current_streak if user else 0,
    }


def weekly_focus(db: Session, user_id: int, weeks: int = 8) -> list[dict]:
    """Focus minutes per ISO week for the last ``weeks`` weeks (for the bars)."""
    by_date = focus_minutes_by_day(db, user_id)
    today = local_today()

    buckets: list[dict] = []
    for offset in range(weeks - 1, -1, -1):
        # Anchor: this week's Monday minus offset*7 days.
        monday = today - timedelta(days=today.weekday()) - timedelta(weeks=offset)
        label = f"{monday.isoformat()}"
        buckets.append({"week": monday.isoformat(), "label": label, "minutes": 0})

    index = {bucket["week"]: bucket for bucket in buckets}
    for key, minutes in by_date.items():
        d = date.fromisoformat(key)
        monday = (d - timedelta(days=d.weekday())).isoformat()
        bucket = index.get(monday)
        if bucket is not None:
            bucket["minutes"] += minutes
    return buckets


def focus_heatmap(db: Session, user_id: int, weeks: int = 52) -> list[dict]:
    """Per-day focus minutes for the last ``weeks``*7 days (GitHub-style)."""
    by_date = focus_minutes_by_day(db, user_id)

    today = local_today()
    days: list[dict] = []
    for i in range(weeks * 7 - 1, -1, -1):
        d = today - timedelta(days=i)
        minutes = by_date.get(d.isoformat(), 0)
        days.append({"date": d.isoformat(), "minutes": minutes})
    return days


def _cumulative_gpa(db: Session, user_id: int) -> float | None:
    pairs: list[tuple[float, int]] = []
    for course in db.query(Course).filter(Course.user_id == user_id).all():
        grades = db.query(Grade).filter(Grade.course_id == course.id).all()
        weights = db.query(CourseWeight).filter(CourseWeight.course_id == course.id).all()
        result = grade_calc.calculate_course_grade(
            [
                {"points_earned": g.points_earned, "points_possible": g.points_possible, "category_id": g.category_id}
                for g in grades
            ],
            [{"id": w.id, "weight": w.weight} for w in weights],
        )
        if result and result["percentage"] is not None:
            pairs.append((result["percentage"], course.credits or 3))
    return grade_calc.cumulative_gpa(pairs)
