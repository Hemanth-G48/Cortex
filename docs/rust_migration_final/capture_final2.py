"""Capture Python golden baselines for WB2 (assignments/exams/grades/curriculum/enrollment).

Disposable DB only. Writes docs/rust_migration_final/fixtures/python_golden_final2.json.
Run: env -i PATH=/usr/bin:/bin HOME=/home/hemanth backend/.venv/bin/python docs/rust_migration_final/capture_final2.py
"""
import json, os, sys, tempfile
from pathlib import Path

ROOT = Path("/mnt/DataSSD/projects/cortex/productivity_app")
sys.path.insert(0, str(ROOT / "backend"))
_TMP = tempfile.mkdtemp(prefix="cortex-final2-golden-")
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

import app.models  # noqa: E402,F401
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
    print(f"{name}: {method} {path} -> {r.status_code} {json.dumps(resp)[:200]}")

# ── Seed: course 9301, enrolled user (institution 9301, program 9301) ─────
import datetime as _dt
def seed_all():
    from app.models import Course, Assignment, Exam, Grade, CourseWeight, Institution, CurriculumCourse, CurriculumSubject, CurriculumUnit
    if db.query(Course).filter(Course.id == 9301).first() is None:
        db.add(Course(id=9301, title="CS101", user_id=1, credits=4))
        db.commit()
    if db.query(Assignment).filter(Assignment.id == 9301).first() is None:
        db.add(Assignment(id=9301, title="HW1", course_id=9301, due_date=_dt.date(2026, 12, 20), status="Completed", type="Homework", time_estimate=60))
        db.commit()
    if db.query(Assignment).filter(Assignment.id == 9302).first() is None:
        db.add(Assignment(id=9302, title="HW2", course_id=9301, due_date=_dt.date(2026, 12, 22), status="In progress", type="Quiz"))
        db.commit()
    if db.query(Exam).filter(Exam.id == 9301).first() is None:
        db.add(Exam(id=9301, title="Midterm", course_id=9301, date=_dt.date(2026, 12, 25), status="Not started"))
        db.commit()
    if db.query(Grade).filter(Grade.id == 9301).first() is None:
        db.add(Grade(id=9301, course_id=9301, title="A1", points_earned=18, points_possible=20, category_id=9301))
        db.commit()
    if db.query(Grade).filter(Grade.id == 9302).first() is None:
        db.add(Grade(id=9302, course_id=9301, title="A2", points_earned=9, points_possible=10, category_id=None))
        db.commit()
    if db.query(CourseWeight).filter(CourseWeight.id == 9301).first() is None:
        db.add(CourseWeight(id=9301, course_id=9301, name="Homework", weight=40))
        db.commit()
    if db.query(CourseWeight).filter(CourseWeight.id == 9302).first() is None:
        db.add(CourseWeight(id=9302, course_id=9301, name="Exam", weight=60))
        db.commit()
    if db.query(Institution).filter(Institution.id == 9301).first() is None:
        db.add(Institution(id=9301, name="State U", short_name="STU", description="d", is_active=True))
        db.commit()
    if db.query(CurriculumCourse).filter(CurriculumCourse.id == 9301).first() is None:
        db.add(CurriculumCourse(id=9301, institution_id=9301, name="BSc CS", code="BCS", duration=8, is_active=True))
        db.commit()
    if db.query(CurriculumSubject).filter(CurriculumSubject.id == 9301).first() is None:
        db.add(CurriculumSubject(id=9301, program_id=9301, name="Algebra", code="M101", semester=1, semester_label="Fall 2026", credits=4))
        db.commit()
    if db.query(CurriculumSubject).filter(CurriculumSubject.id == 9302).first() is None:
        db.add(CurriculumSubject(id=9302, program_id=9301, name="Calculus", code="M102", semester=None, semester_label="  ", credits=3))
        db.commit()
    if db.query(CurriculumUnit).filter(CurriculumUnit.id == 9301).first() is None:
        db.add(CurriculumUnit(id=9301, subject_id=9301, unit_number=1, name="Intro", is_active=True))
        db.commit()
    if db.query(CurriculumUnit).filter(CurriculumUnit.id == 9302).first() is None:
        db.add(CurriculumUnit(id=9302, subject_id=9301, unit_number=2, name="Limits", is_active=True))
        db.commit()
    u = db.query(User).filter(User.id == 1).first()
    if u is not None and not getattr(u, "institution_id", None):
        u.institution_id = 9301
        u.program_id = 9301
        db.commit()

import datetime as _dt
today = str(_dt.date.today())

# ── Assignments / exams ────────────────────────────────────────────────────
record("assignment_list", "GET", "/api/assignments", setup=seed_all)
record("assignment_list_filter_course", "GET", "/api/assignments?course_id=9301", setup=seed_all)
record("assignment_list_course", "GET", "/api/courses/9301/assignments", setup=seed_all)
record("assignment_create", "POST", "/api/assignments",
       {"title": "NewHW", "due_date": today, "course_id": 9301, "type": "Project", "time_estimate": 90}, setup=seed_all)
record("assignment_create_missing_fields", "POST", "/api/assignments", {"title": "X"}, setup=seed_all)
record("assignment_put_full", "PUT", "/api/assignments/9302",
       {"title": "HW2b", "due_date": today, "status": "Completed"}, setup=seed_all)
record("assignment_put_missing", "PUT", "/api/assignments/999999", {"title": "X", "due_date": today})
record("assignment_status_valid", "POST", "/api/assignments/9302/status", {"status": "In progress"}, setup=seed_all)
record("assignment_status_invalid", "POST", "/api/assignments/9302/status", {"status": "Nope"}, setup=seed_all)
record("assignment_complete", "POST", "/api/assignments/9302/complete", setup=seed_all)
record("assignment_delete", "DELETE", "/api/assignments/9301", setup=seed_all)
record("assignment_delete_missing", "DELETE", "/api/assignments/999999")
record("assignment_analytics", "GET", "/api/assignments/analytics", setup=seed_all)
record("exam_list", "GET", "/api/exams", setup=seed_all)
record("exam_list_course", "GET", "/api/courses/9301/exams", setup=seed_all)
record("exam_create", "POST", "/api/exams",
       {"title": "Final", "course_id": 9301, "date": today}, setup=seed_all)
record("exam_delete", "DELETE", "/api/exams/9301", setup=seed_all)

# ── Grades / weights ───────────────────────────────────────────────────────
record("grade_list", "GET", "/api/grades", setup=seed_all)
record("grade_create", "POST", "/api/grades",
       {"course_id": 9301, "title": "A3", "points_earned": 7, "points_possible": 10, "category_id": 9302}, setup=seed_all)
record("grade_put_full", "PUT", "/api/grades/9301",
       {"course_id": 9301, "title": "A1b", "points_earned": 20, "points_possible": 20}, setup=seed_all)
record("grade_delete_missing", "DELETE", "/api/grades/999999")
record("grade_list_course", "GET", "/api/grades/courses/9301", setup=seed_all)
record("grade_list_course_missing", "GET", "/api/grades/courses/999999")
record("grade_calculate_weighted", "POST", "/api/grades/calculate", {"course_id": 9301}, setup=seed_all)
record("grade_calculate_missing_course", "POST", "/api/grades/calculate", {"course_id": 999999})
record("grade_gpa", "GET", "/api/grades/gpa", setup=seed_all)
record("grade_needed_on_final", "POST", "/api/grades/needed-on-final",
       {"current_pct": 75, "final_weight_pct": 30, "desired_pct": 90}, setup=seed_all)
record("grade_needed_on_final_zero_weight", "POST", "/api/grades/needed-on-final",
       {"current_pct": 75, "final_weight_pct": 0, "desired_pct": 90})
record("weight_list_course", "GET", "/api/grades/courses/9301/weights", setup=seed_all)
record("weight_create", "POST", "/api/grades/weights",
       {"course_id": 9301, "name": "Labs", "weight": 10}, setup=seed_all)
record("weight_put_partial", "PUT", "/api/grades/weights/9301", {"weight": 45}, setup=seed_all)
record("weight_delete", "DELETE", "/api/grades/weights/9302", setup=seed_all)

# ── Curriculum ─────────────────────────────────────────────────────────────
record("curr_institutions_active", "GET", "/api/curriculum/institutions", setup=seed_all)
record("curr_institution_get", "GET", "/api/curriculum/institutions/9301", setup=seed_all)
record("curr_institution_missing", "GET", "/api/curriculum/institutions/999999")
record("curr_institutions_admin_all", "GET", "/api/curriculum/institutions/admin/all", setup=seed_all)
record("curr_institution_create", "POST", "/api/curriculum/institutions",
       {"name": "Tech U", "short_name": "TECHU", "description": "d2", "is_active": True}, setup=seed_all)
record("curr_institution_toggle_status", "PATCH", "/api/curriculum/institutions/9301/status", setup=seed_all)
record("curr_programs_list", "GET", "/api/curriculum/institutions/9301/programs", setup=seed_all)
record("curr_program_create", "POST", "/api/curriculum/institutions/9301/programs",
       {"name": "MSc CS", "code": "MSC", "duration": 4}, setup=seed_all)
record("curr_program_get", "GET", "/api/curriculum/programs/9301", setup=seed_all)
record("curr_program_missing", "GET", "/api/curriculum/programs/999999")
record("curr_subjects_list", "GET", "/api/curriculum/programs/9301/subjects", setup=seed_all)
record("curr_subject_create", "POST", "/api/curriculum/programs/9301/subjects",
       {"name": "Physics", "code": "P101", "semester": 2}, setup=seed_all)
record("curr_subject_get_fallback_label", "GET", "/api/curriculum/subjects/9302", setup=seed_all)
record("curr_subject_get_stored_label", "GET", "/api/curriculum/subjects/9301", setup=seed_all)
record("curr_units_list", "GET", "/api/curriculum/subjects/9301/units", setup=seed_all)
record("curr_unit_create", "POST", "/api/curriculum/subjects/9301/units",
       {"unit_number": 3, "name": "Derivatives"}, setup=seed_all)
record("curr_unit_get", "GET", "/api/curriculum/units/9301", setup=seed_all)
record("curr_unit_missing", "GET", "/api/curriculum/units/999999")

# ── Enrollment summary ─────────────────────────────────────────────────────
record("enrollment_summary_enrolled", "GET", "/api/enrollment/summary", setup=seed_all)

from app.models import Assignment, CourseWeight, CurriculumUnit, Exam, Grade, Institution
(OUT / "python_golden_final2.json").write_text(json.dumps(
    {"generated_by": "docs/rust_migration_final/capture_final2.py",
     "cases": cases,
     "db_counts_end": {"assignments": db.query(Assignment).count(), "exams": db.query(Exam).count(),
                       "grades": db.query(Grade).count(), "course_weights": db.query(CourseWeight).count(),
                       "institutions": db.query(Institution).count(), "curriculum_units": db.query(CurriculumUnit).count()}},
    indent=1, default=str))
print(f"wrote {OUT/'python_golden_final2.json'} cases={len(cases)}")
