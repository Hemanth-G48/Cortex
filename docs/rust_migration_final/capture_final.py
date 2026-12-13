"""Capture Python golden baselines for final-migration clusters (disposable DB only).

Extends docs/phase3b/capture_golden.py semantics. Writes
docs/rust_migration_final/fixtures/python_golden_final1.json.
Never touches backend/student_os.db. Run:
  env -i PATH=/usr/bin:/bin HOME=/home/hemanth backend/.venv/bin/python docs/rust_migration_final/capture_final.py
"""
import json, os, sys, tempfile
from pathlib import Path

ROOT = Path("/mnt/DataSSD/projects/cortex/productivity_app")
sys.path.insert(0, str(ROOT / "backend"))
_TMP = tempfile.mkdtemp(prefix="cortex-final-golden-")
os.environ["DATABASE_URL"] = f"sqlite:///{_TMP}/test.db"
os.environ["KB_RERANK_ENABLED"] = "false"
os.environ.setdefault("UPLOAD_DIR", os.path.join(_TMP, "uploads"))
os.environ.setdefault("KB_WATCH_ENABLED", "false")
os.environ.setdefault("EMBEDDINGS_BACKEND", "hash")
os.environ["GOOGLE_CLIENT_ID"] = ""
os.environ["GOOGLE_CLIENT_SECRET"] = ""

from fastapi import Depends  # noqa: E402
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import create_engine  # noqa: E402
from sqlalchemy.orm import sessionmaker  # noqa: E402
from sqlalchemy.pool import StaticPool  # noqa: E402

import app.models  # noqa: E402,F401  (register all tables)
from app.database import Base, get_db  # noqa: E402
from app.models import User  # noqa: E402
from app.seed import seed_database  # noqa: E402
from app.services.security import decode_bearer_token  # noqa: E402
from app.services.users import current_user as _owner  # noqa: E402
from main import app  # noqa: E402

engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base.metadata.create_all(bind=engine)
db = TestingSessionLocal()
seed_database(db)

_bearer = HTTPBearer(auto_error=False)

def _current(credentials: HTTPAuthorizationCredentials = Depends(_bearer), d=Depends(get_db)):
    if credentials and credentials.credentials:
        p = decode_bearer_token(credentials.credentials)
        if p:
            u = d.query(User).filter(User.id == p["user_id"]).first()
            if u is not None:
                return u
    return _owner(d)

app.dependency_overrides[get_db] = lambda: db
app.dependency_overrides[_owner] = _current
from app.services import users as _users_mod  # noqa: E402
app.dependency_overrides[_users_mod.current_user] = _current

OUT = ROOT / "docs/rust_migration_final/fixtures"
OUT.mkdir(parents=True, exist_ok=True)
cases = []

def record(name, method, path, body=None, setup=None):
    if setup:
        setup()
    with TestClient(app, raise_server_exceptions=False) as c:
        r = c.request(method, path, json=body) if body is not None else c.request(method, path)
    try:
        resp = r.json()
    except Exception:
        resp = {"_raw": r.text[:800]}
    cases.append({"name": name, "method": method, "path": path, "request": body,
                  "python_status": r.status_code, "python_body": resp})
    print(f"{name}: {method} {path} -> {r.status_code} {json.dumps(resp)[:160]}")

# ── Habits ────────────────────────────────────────────────────────────────
import datetime as _dt
def seed_habits():
    from app.models import Habit, HabitLog
    if db.query(Habit).filter(Habit.id == 9101).first() is None:
        db.add(Habit(id=9101, name="Read", user_id=1, habit_type="good", xp_reward=30, xp_penalty=20,
                     current_streak=2, longest_streak=5, days_caught=0))
        db.add(Habit(id=9102, name="Smoke", user_id=1, habit_type="bad", xp_reward=30, xp_penalty=20,
                     current_streak=0, longest_streak=0, days_caught=3, is_archived=False))
        db.add(Habit(id=9103, name="Old", user_id=1, habit_type="good", is_archived=True))
        db.commit()
        today = _dt.date.today()
        db.add(HabitLog(habit_id=9101, date=today, completed=True, count=1, type="good", status="Completed", xp_change=30))
        db.commit()

record("habit_list_default", "GET", "/api/habits", setup=seed_habits)
record("habit_list_archived", "GET", "/api/habits?include_archived=true", setup=seed_habits)
record("habit_list_good_alias", "GET", "/api/habits/good", setup=seed_habits)
record("habit_today", "GET", "/api/habits/today", setup=seed_habits)
record("habit_heatmaps_batch", "GET", "/api/habits/heatmaps", setup=seed_habits)
record("habit_get", "GET", "/api/habits/9101", setup=seed_habits)
record("habit_get_missing", "GET", "/api/habits/999999")
record("habit_create", "POST", "/api/habits", {"name": "NewH", "user_id": 1, "habit_type": "good"})
record("habit_put_full_replace", "PUT", "/api/habits/9101", {"name": "Read2", "user_id": 1}, setup=seed_habits)
record("habit_put_goal_only", "PUT", "/api/habits/9101/goal", {"goal": "10 pages"}, setup=seed_habits)
record("habit_archive_reason", "POST", "/api/habits/9102/archive", {"reason": "quit"}, setup=seed_habits)
record("habit_unarchive", "POST", "/api/habits/9102/unarchive", setup=seed_habits)
record("habit_log_good_completed", "POST", "/api/habit-logs",
       {"habit_id": 9101, "date": str(_dt.date.today()), "completed": True}, setup=seed_habits)
record("habit_log_list", "GET", "/api/habits/9101/logs", setup=seed_habits)
record("habit_log_put_partial", "PUT", "/api/habit-logs/1", {"count": 3}, setup=seed_habits)
record("habit_log_missing_habit", "POST", "/api/habit-logs",
       {"habit_id": 999999, "date": "2026-12-01", "completed": True})
record("habit_stats", "GET", "/api/habits/9101/stats", setup=seed_habits)
record("habit_heatmap_one", "GET", "/api/habits/9101/heatmap", setup=seed_habits)
record("habit_tracker_status", "GET", "/api/habit-tracker/status-window", setup=seed_habits)
record("habit_tracker_summary", "GET", "/api/habit-tracker/summary", setup=seed_habits)
record("habit_delete", "DELETE", "/api/habits/9103", setup=seed_habits)

# ── Pomodoro / daily logs / journal / events / schedule ───────────────────
record("pomodoro_create", "POST", "/api/pomodoro-sessions",
       {"start_time": "2026-12-13T09:00:00", "duration_minutes": 25, "user_id": 1})
record("pomodoro_list", "GET", "/api/pomodoro-sessions")
record("pomodoro_delete_missing", "DELETE", "/api/pomodoro-sessions/999999")
record("daily_log_upsert_first", "POST", "/api/daily-logs",
       {"date": "2026-12-13", "time_focused": 45, "status": "active", "user_id": 1})
record("daily_log_upsert_second", "POST", "/api/daily-logs",
       {"date": "2026-12-13", "time_focused": 90, "status": "active", "user_id": 1})
record("daily_log_list", "GET", "/api/daily-logs")
record("daily_log_stats", "GET", "/api/daily-logs/stats")
record("journal_create", "POST", "/api/journal-entries",
       {"date": "2026-12-13", "content": "hello", "user_id": 1})
record("journal_list", "GET", "/api/journal-entries")
record("journal_put_missing", "PUT", "/api/journal-entries/999999",
       {"date": "2026-12-13", "content": "x", "user_id": 1})
record("event_create", "POST", "/api/events",
       {"title": "Meet", "date": "2026-12-13", "time": "10:00", "user_id": 1})
record("event_list_today", "GET", "/api/events/today")
record("schedule_event_create", "POST", "/api/schedule",
       {"title": "Class", "day_of_week": 1, "start_time": "09:00", "end_time": "10:00", "user_id": 1})
record("schedule_event_list_filter", "GET", "/api/schedule?day_of_week=1")
record("dailyschedule_create_201", "POST", "/api/dailyschedule",
       {"date": "2026-12-13", "time_range": "08:00-09:30", "activity": "Study"})
record("dailyschedule_overlap_400", "POST", "/api/dailyschedule",
       {"date": "2026-12-13", "time_range": "09:00-10:00", "activity": "Overlap"})
record("dailyschedule_bad_range_400", "POST", "/api/dailyschedule",
       {"date": "2026-12-13", "time_range": "bogus", "activity": "X"})
record("dailyschedule_list", "GET", "/api/dailyschedule?date=2026-12-13")
record("dailyschedule_stats", "GET", "/api/dailyschedule/stats?date=2026-12-13")
record("eisenhower_matrix", "GET", "/api/eisenhower/matrix")
record("weekly_reset_twice", "POST", "/api/weekly-reset")
record("weekly_reset_second", "POST", "/api/weekly-reset")
record("notification_unread", "GET", "/api/notifications/unread-count")

# ── Notes + goals (notes mirror to KB in Python — record side effect via counts) ──
def seed_note_course():
    from app.models import Course
    if db.query(Course).filter(Course.id == 9201).first() is None:
        db.add(Course(id=9201, title="NC", user_id=1))
        db.commit()

record("note_create", "POST", "/api/notes",
       {"title": "N1", "content": "c", "course_id": 9201, "created_date": "2026-12-13"}, setup=seed_note_course)
record("note_list", "GET", "/api/notes")
record("note_pin", "PUT", "/api/notes/1/pin", setup=seed_note_course)
record("note_put_full", "PUT", "/api/notes/1",
       {"title": "N1b", "content": "c2", "course_id": 9201, "created_date": "2026-12-13", "pinned": True}, setup=seed_note_course)
record("goal_create", "POST", "/api/goals",
       {"title": "G1", "quarter": "Q4", "year": 2026})
record("goal_list_filter", "GET", "/api/goals?habit_id=9101", setup=seed_habits)
record("goal_complete", "POST", "/api/goals/1/complete", setup=lambda: None)

from app.models import DailyLog, Habit, HabitLog, Goal, Note, Project, ProjectTask, Quest  # noqa: E402
(OUT / "python_golden_final1.json").write_text(json.dumps(
    {"generated_by": "docs/rust_migration_final/capture_final.py",
     "cases": cases,
     "db_counts_end": {"habits": db.query(Habit).count(), "habit_logs": db.query(HabitLog).count(),
                       "daily_logs": db.query(DailyLog).count(), "notes": db.query(Note).count(),
                       "goals": db.query(Goal).count(), "quests": db.query(Quest).count(),
                       "projects": db.query(Project).count(), "project_tasks": db.query(ProjectTask).count()}},
    indent=1, default=str))
print(f"wrote {OUT/'python_golden_final1.json'} cases={len(cases)}")
