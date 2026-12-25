"""P6-20: manual edits survive regeneration (``learning_tasks.user_edited_at`` and ``missed_count``).

A task the learner edited keeps the day it already has; done tasks stay done; a task whose scheduled day passed
undone is counted missed once per cycle and placed again. The migration runs on a temp COPY of a pre-change schema.
``backend/student_os.db`` is never opened. Synthetic data only; the AI path is off.
"""
from __future__ import annotations

import json
import sqlite3
from datetime import date, timedelta
from pathlib import Path

import pytest
from sqlalchemy import create_engine, text

import app.models  # noqa: F401  (registers every model on Base.metadata)
from app import database
from app.database import Base, migrate_schema
from app.models import LearningPlan, LearningTask, User
from app.services.kb import learning_planner as planner
from app.services.kb import roadmap_schedule as rs

FIXTURE = Path(__file__).parent / "fixtures" / "p6" / "legacy_learning_tasks.sql"


@pytest.fixture(autouse=True)
def _no_ai(monkeypatch):
    monkeypatch.setattr(rs, "ai_available", lambda: False)


def _plan(db, n_tasks: int = 8, tag: str = "ed") -> LearningPlan:
    user = User(name=tag, username=tag, email=f"{tag}@example.test", password_hash="x", role="student")
    db.add(user)
    db.commit()
    plan = LearningPlan(user_id=user.id, goal="Synthetic goal", status="generated")
    db.add(plan)
    db.flush()
    for i in range(n_tasks):
        db.add(LearningTask(plan_id=plan.id, user_id=user.id, phase=1, phase_title="P1", sort_order=i,
                            title=f"Task {i}", est_time="30m"))
    db.commit()
    return plan


def _task(db, plan, index: int) -> LearningTask:
    return db.query(LearningTask).filter_by(plan_id=plan.id, sort_order=index).one()


def _dates(schedule: dict) -> dict[int, str]:
    return {t["task_id"]: d["date"] for d in schedule["days"] for t in d["tasks"]}


def _age(db, plan, days: int) -> None:
    """Simulate ``days`` passing: every stored schedule date moves into the past."""
    s = json.loads(plan.schedule_json)
    for d in s["days"]:
        d["date"] = (date.fromisoformat(d["date"]) - timedelta(days=days)).isoformat()
    plan.schedule_json = json.dumps(s)
    db.commit()


def _regen(db, plan, **kwargs) -> dict:
    """Regenerate and accept: P6-21 stores a rebuild as a proposal, and the learner applies it."""
    out = rs.build_schedule(db, plan, **kwargs)
    return rs.accept_proposal(db, plan) if out.get("proposed") else out


def test_p6_user_edit_survives_regeneration(db_session):
    db = db_session
    plan = _plan(db)
    first = rs.build_schedule(db, plan, daily_hours=1)  # 2 tasks a day
    db.commit()
    edited = _task(db, plan, 5)
    before = _dates(first)[edited.id]
    assert before != first["days"][0]["date"]  # not on the first day
    assert planner.update_task(db, plan.user_id, edited.id, {"title": "My own title", "est_time": "45m"}) is not None
    db.commit()
    assert edited.user_edited_at is not None

    again = _regen(db, plan, daily_hours=2)  # a different budget moves everything else
    db.commit()
    after = _dates(again)
    assert after[edited.id] == before  # the edited task kept its day
    assert db.get(LearningTask, edited.id).title == "My own title"
    assert sorted(after) == sorted(_dates(first))  # every task scheduled exactly once
    moved = [tid for tid in after if tid != edited.id and after[tid] != _dates(first)[tid]]
    assert moved  # unedited tasks were re-packed


def test_p6_done_preserved_on_regeneration(db_session):
    db = db_session
    plan = _plan(db)
    rs.build_schedule(db, plan, daily_hours=1)
    for i in (0, 3):
        _task(db, plan, i).done = True
    db.commit()
    again = _regen(db, plan, daily_hours=1)
    db.commit()
    done_ids = {_task(db, plan, i).id for i in (0, 3)}
    assert all(db.get(LearningTask, tid).done for tid in done_ids)
    assert not done_ids & set(_dates(again))  # done tasks are not scheduled again
    assert again["stats"]["done_tasks"] == 2 and again["stats"]["tasks_scheduled"] == 6


def test_p6_missed_task_rescheduled_once_per_cycle(db_session):
    db = db_session
    plan = _plan(db)
    rs.build_schedule(db, plan, daily_hours=1)  # days 0..3, two tasks each
    db.commit()
    done = _task(db, plan, 0)
    done.done = True  # done tasks are never counted missed
    db.commit()
    _age(db, plan, 2)  # days 0 and 1 are now in the past, undone
    today = date.today().isoformat()

    _regen(db, plan, daily_hours=1)
    db.commit()
    counts = {t.sort_order: t.missed_count for t in db.query(LearningTask).filter_by(plan_id=plan.id)}
    assert counts[1] == counts[2] == counts[3] == 1 and counts[0] in (0, None) and counts[7] in (0, None)
    s = _regen(db, plan, daily_hours=1)  # same cycle: the task now sits on a future day
    db.commit()
    assert {t.sort_order: t.missed_count for t in db.query(LearningTask).filter_by(plan_id=plan.id)}[1] == 1
    assert all(d >= today for d in _dates(s).values())  # nothing left in the past

    _age(db, plan, 1)  # a later cycle: it was missed again
    _regen(db, plan, daily_hours=1)
    db.commit()
    assert _task(db, plan, 1).missed_count >= 2


def test_p6_update_task_validation(db_session):
    db = db_session
    plan = _plan(db, 2)
    other = _plan(db, 1, tag="ed2")
    t = _task(db, plan, 0)
    assert planner.update_task(db, plan.user_id, 999999, {"title": "x"}) is None
    assert planner.update_task(db, other.user_id, t.id, {"title": "x"}) is None  # another user's task
    assert planner.update_task(db, plan.user_id, t.id, {"unknown": "x", "done": True}) is not None
    assert t.user_edited_at is None and not t.done  # nothing editable was given: not an edit
    with pytest.raises(ValueError):
        planner.update_task(db, plan.user_id, t.id, {"title": "   "})
    assert t.user_edited_at is None and t.title == "Task 0"


def test_p6_update_task_route(client, db_session):
    resp = client.post(
        "/api/auth/signup",
        json={"name": "rt", "username": "rt-user", "email": "rt@test.com", "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    headers = {"Authorization": f"Bearer {resp.json()['token']}"}
    uid = db_session.query(User).filter_by(email="rt@test.com").one().id
    plan = LearningPlan(user_id=uid, goal="g", status="generated")
    db_session.add(plan)
    db_session.flush()
    task = LearningTask(plan_id=plan.id, user_id=uid, phase=1, sort_order=0, title="Old", est_time="30m")
    db_session.add(task)
    db_session.commit()
    r = client.patch(f"/api/kb/learning-plans/{plan.id}/tasks/{task.id}", json={"title": "New", "est_time": "1h"}, headers=headers)
    assert r.status_code == 200, r.text
    assert r.json()["task"]["title"] == "New" and r.json()["task"]["user_edited_at"]
    assert client.patch(f"/api/kb/learning-plans/{plan.id}/tasks/999999", json={"title": "x"}, headers=headers).status_code == 404
    assert client.patch(f"/api/kb/learning-plans/{plan.id}/tasks/{task.id}", json={"title": " "}, headers=headers).status_code == 400


# --- migration on a COPY of the pre-change schema -----------------------------------------------


NEW_COLUMNS = {"user_edited_at", "missed_count"}


def _boot(eng) -> None:
    Base.metadata.create_all(bind=eng)
    migrate_schema()
    Base.metadata.create_all(bind=eng)


def _cols(conn) -> set[str]:
    return {row[1] for row in conn.execute(text("PRAGMA table_info(learning_tasks)"))}


def test_p6_learning_tasks_migration_old_schema(tmp_path, monkeypatch):
    path = tmp_path / "old_copy.db"
    raw = sqlite3.connect(path)
    try:
        raw.executescript(FIXTURE.read_text(encoding="utf-8"))
    finally:
        raw.close()
    eng = create_engine(f"sqlite:///{path}")
    monkeypatch.setattr(database, "engine", eng)
    with eng.connect() as conn:
        assert not NEW_COLUMNS & _cols(conn)

    _boot(eng)
    with eng.connect() as conn:
        assert NEW_COLUMNS <= _cols(conn)
        rows = conn.execute(text("SELECT id, title, done, user_edited_at, missed_count FROM learning_tasks ORDER BY id")).fetchall()
        # Rows survive unchanged; nothing is marked edited, and the missed counter starts at zero.
        assert [tuple(r) for r in rows] == [
            (1, "Read chapter one", 0, None, 0), (2, "Do lab one", 1, None, 0), (3, "Project", 0, None, 0),
        ]
        before = conn.execute(text("SELECT sql FROM sqlite_master WHERE tbl_name='learning_tasks' ORDER BY name")).fetchall()

    _boot(eng)  # second boot: no-op
    migrate_schema()
    with eng.connect() as conn:
        assert conn.execute(text("SELECT sql FROM sqlite_master WHERE tbl_name='learning_tasks' ORDER BY name")).fetchall() == before
        assert conn.execute(text("SELECT COUNT(*) FROM learning_tasks")).scalar() == 3
        assert conn.execute(text("PRAGMA integrity_check")).scalar() == "ok"
        # The pre-change columns still read and write (what the previous code does).
        conn.execute(text("SELECT id, plan_id, user_id, title, done FROM learning_tasks")).fetchall()


def test_p6_garbage_est_time_cannot_break_scheduling(db_session):
    """est_time is editable now, so a malformed estimate must never stop the plan from being scheduled."""
    for bad in ("1.2.3h", ".h", "..m", "9" * 60 + "h"):
        assert 5 <= rs.parse_est_minutes(bad, "reading") <= rs.MINUTES_CAP, bad
    db = db_session
    plan = _plan(db, 3, tag="ed3")
    planner.update_task(db, plan.user_id, _task(db, plan, 0).id, {"est_time": "1.2.3h"})
    db.commit()
    assert sum(len(d["tasks"]) for d in rs.build_schedule(db, plan, daily_hours=2)["days"]) == 3
