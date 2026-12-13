"""Capture Python golden baselines for Phase 3b (disposable DB only).

Reuses backend/tests/conftest.py harness semantics: throwaway temp DB +
TestClient with dependency overrides. Writes docs/phase3b/fixtures/*.json.
Never touches backend/student_os.db.
"""
import json, os, sys, tempfile
from pathlib import Path

ROOT = Path("/mnt/DataSSD/projects/cortex/productivity_app")
sys.path.insert(0, str(ROOT / "backend"))
_TMP = tempfile.mkdtemp(prefix="cortex-3b-golden-")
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
# routers imported current_user object directly in some modules; override by symbol too
from app.services import users as _users_mod  # noqa: E402

app.dependency_overrides[_users_mod.current_user] = _current

OUT = ROOT / "docs/phase3b/fixtures"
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
        resp = {"_raw": r.text[:500]}
    cases.append({"name": name, "method": method, "path": path, "request": body,
                  "python_status": r.status_code, "python_body": resp})
    print(f"{name}: {method} {path} -> {r.status_code}")

def db_counts():
    from app.models import Course, Task, Reminder, Project, ProjectTask  # noqa
    return {"tasks": db.query(Task).count(), "reminders": db.query(Reminder).count(),
            "courses": db.query(Course).count(), "projects": db.query(Project).count(),
            "project_tasks": db.query(ProjectTask).count()}

def seed_course_with_assignments():
    import datetime as _dt
    from app.models import Assignment, Course
    if db.query(Course).filter(Course.id == 9001).first() is None:
        db.add(Course(id=9001, title="Golden OS", user_id=1, status="In progress",
                      total_assignments=99, current_assignment=99))
    if db.query(Assignment).filter(Assignment.course_id == 9001).count() == 0:
        db.add(Assignment(title="GA1", course_id=9001, due_date=_dt.date(2026, 12, 20), status="Completed"))
        db.add(Assignment(title="GA2", course_id=9001, due_date=_dt.date(2026, 12, 21), status="Not started"))
    db.commit()

def seed_projects():
    from app.models import Project, ProjectTask
    if db.query(Project).filter(Project.id == 9002).first() is None:
        db.add(Project(id=9002, user_id=1, name="Golden Project", description="gp", status="In progress", deadline=None))
        db.add(ProjectTask(project_id=9002, title="GT1", completed=True))
        db.add(ProjectTask(project_id=9002, title="GT2", completed=False))
        db.commit()

# --- 3b.0 reminder time ---
record("reminder_time_valid_hhmm", "POST", "/api/reminders", {"title": "t", "date": "2026-12-15", "time": "09:00"})
record("reminder_time_valid_full", "POST", "/api/reminders", {"title": "t", "date": "2026-12-15", "time": "09:30:15"})
record("reminder_time_invalid_9", "POST", "/api/reminders", {"title": "t", "date": "2026-12-15", "time": "9:00:00"})
record("reminder_time_invalid_25", "POST", "/api/reminders", {"title": "t", "date": "2026-12-15", "time": "25:00:00"})
record("reminder_time_missing", "POST", "/api/reminders", {"title": "t", "date": "2026-12-15"})
record("reminder_time_null", "POST", "/api/reminders", {"title": "t", "date": "2026-12-15", "time": None})
record("reminder_time_empty", "POST", "/api/reminders", {"title": "t", "date": "2026-12-15", "time": ""})
record("reminder_put_time_invalid", "PUT", "/api/reminders/1", {"time": "abc"})
record("reminder_put_time_valid_short", "PUT", "/api/reminders/1", {"time": "08:15"})

# --- 3b.0 course PUT ---
record("course_put_empty_obj", "PUT", "/api/courses/9001", {}, setup=seed_course_with_assignments)
record("course_put_no_title", "PUT", "/api/courses/9001", {"status": "Completed"})
record("course_put_valid_title", "PUT", "/api/courses/9001", {"title": "Renamed", "status": "Completed"})
record("course_put_missing_id", "PUT", "/api/courses/999999", {"title": "Renamed"})
record("course_put_empty_title", "PUT", "/api/courses/9001", {"title": ""})
record("course_get_derived", "GET", "/api/courses/9001")

# --- academics subroutes (read-only derivations) ---
record("courses_sync_status", "GET", "/api/courses/sync-status")
record("courses_resources_default", "GET", "/api/courses/resources")
record("courses_gaps_history_missing_course", "GET", "/api/courses/999999/gaps/history")
record("courses_gaps_history_empty", "GET", "/api/courses/9001/gaps/history", setup=seed_course_with_assignments)

# --- projects ---
record("project_create", "POST", "/api/projects", {"name": "P1", "user_id": 1, "status": "Not started"})
record("project_create_missing_user", "POST", "/api/projects", {"name": "P1"})
record("project_put_full_replace", "PUT", "/api/projects/9002", {"name": "GP2", "user_id": 1}, setup=seed_projects)
record("project_put_missing_id", "PUT", "/api/projects/999999", {"name": "X", "user_id": 1})
record("project_list_tasks", "GET", "/api/projects/9002/tasks", setup=seed_projects)
record("project_task_create", "POST", "/api/project-tasks", {"project_id": 9002, "title": "NT"}, setup=seed_projects)
record("project_task_put_partial", "PUT", "/api/project-tasks/1", {"completed": True}, setup=seed_projects)
record("project_summary_completed", "GET", "/api/projects/9002/summary", setup=seed_projects)
record("project_summaries_batch", "GET", "/api/projects/summaries", setup=seed_projects)
record("project_delete_ok", "DELETE", "/api/projects/9002", setup=seed_projects)
record("project_delete_missing", "DELETE", "/api/projects/999999")

(OUT / "python_golden.json").write_text(json.dumps(
    {"generated_by": "docs/phase3b/capture_golden.py", "db_counts_end": db_counts(), "cases": cases},
    indent=1, default=str))
print(f"wrote {OUT/'python_golden.json'} cases={len(cases)}")
for c in cases:
    print(c["name"], c["python_status"], json.dumps(c["python_body"])[:220])
