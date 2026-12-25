"""P6-21: regeneration is a proposal, not a silent rewrite (``roadmap_schedule.build_schedule`` / ``accept_proposal``).

The first build is stored as the schedule. After that a rebuild is stored under ``schedule_json["proposed"]`` with a
diff, and the stored schedule is untouched until an explicit accept. A failed build or accept rolls back.
Synthetic data only; the AI path is off.
"""
from __future__ import annotations

import json
from datetime import date, timedelta

import pytest

from app.models import LearningPlan, LearningTask, User
from app.services.kb import learning_planner as planner
from app.services.kb import roadmap_schedule as rs


@pytest.fixture(autouse=True)
def _no_ai(monkeypatch):
    monkeypatch.setattr(rs, "ai_available", lambda: False)


def _plan(db, n_tasks: int = 8, tag: str = "pr") -> LearningPlan:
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


def _layout(schedule: dict) -> list:
    return [(d["date"], [t["task_id"] for t in d["tasks"]]) for d in schedule["days"]]


def test_p6_regenerate_does_not_overwrite_without_accept(db_session):
    db = db_session
    plan = _plan(db)
    first = rs.build_schedule(db, plan, daily_hours=1)
    assert "proposed" not in first  # nothing to overwrite yet: the first build is the schedule
    db.commit()
    stored_before = plan.schedule_json

    out = rs.build_schedule(db, plan, daily_hours=2)
    db.commit()
    assert _layout(out) == _layout(first)  # the schedule the learner has is unchanged
    proposal = out["proposed"]
    assert _layout(proposal) != _layout(first) and proposal["diff"]["moved"]
    stored = json.loads(plan.schedule_json)
    assert _layout(stored) == _layout(first) and stored["proposed"]["diff"] == proposal["diff"]
    assert json.loads(stored_before)["days"] == stored["days"]
    # Reading it back shows both and mutates nothing.
    read = rs.schedule_dict(db, plan)
    assert _layout(read) == _layout(first) and _layout(read["proposed"]) == _layout(proposal)
    # Every moved task has a from and a to; nothing is added or removed when only the budget changed.
    assert all(m["from"] != m["to"] for m in proposal["diff"]["moved"])
    assert not proposal["diff"]["added"] and not proposal["diff"]["removed"]


def test_p6_regenerate_idempotent_no_duplicates(db_session):
    db = db_session
    plan = _plan(db)
    rs.build_schedule(db, plan, daily_hours=1)
    db.commit()
    rows_before = db.query(LearningTask).filter_by(plan_id=plan.id).count()
    one = rs.build_schedule(db, plan, daily_hours=2)["proposed"]
    two = rs.build_schedule(db, plan, daily_hours=2)["proposed"]
    db.commit()
    assert _layout(one) == _layout(two) and one["diff"] == two["diff"]  # same inputs, same proposal
    ids = [t["task_id"] for d in two["days"] for t in d["tasks"]]
    assert len(ids) == len(set(ids)) == 8  # every task once
    assert db.query(LearningTask).filter_by(plan_id=plan.id).count() == rows_before
    assert json.loads(plan.schedule_json)["proposed"]["fingerprint"] == rs._fingerprint(rs._ordered_tasks(db, plan))
    # After accepting, asking for the same schedule again proposes nothing.
    rs.accept_proposal(db, plan)
    db.commit()
    again = rs.build_schedule(db, plan, daily_hours=2)
    assert "proposed" not in again


def test_p6_accept_preserves_done_and_edits(db_session):
    db = db_session
    plan = _plan(db)
    first = rs.build_schedule(db, plan, daily_hours=1)
    db.commit()
    edited = _task(db, plan, 5)
    day_before = {t["task_id"]: d["date"] for d in first["days"] for t in d["tasks"]}
    out = rs.build_schedule(db, plan, daily_hours=2)
    assert out["proposed"]
    # After the proposal was made: one task done, another edited.
    done = _task(db, plan, 0)
    done.done = True
    planner.update_task(db, plan.user_id, edited.id, {"title": "Edited later", "est_time": "45m"})
    db.commit()

    accepted = rs.accept_proposal(db, plan)
    db.commit()
    assert "proposed" not in accepted and "proposed" not in json.loads(plan.schedule_json)
    by_id = {t["task_id"]: (d["date"], t) for d in accepted["days"] for t in d["tasks"]}
    assert db.get(LearningTask, done.id).done is True and by_id[done.id][1]["done"] is True
    assert by_id[edited.id][0] == day_before[edited.id]  # the edit made after the proposal keeps its day
    assert by_id[edited.id][1]["title"] == "Edited later" and by_id[edited.id][1]["minutes"] == 45
    assert db.get(LearningTask, edited.id).title == "Edited later"
    assert sorted(by_id) == sorted(day_before)
    assert accepted["stats"]["tasks_scheduled"] == 8
    assert [d["day"] for d in accepted["days"]] == list(range(1, len(accepted["days"]) + 1))


def test_p6_missed_count_changes_only_on_accept(db_session):
    db = db_session
    plan = _plan(db)
    rs.build_schedule(db, plan, daily_hours=1)
    s = json.loads(plan.schedule_json)
    for d in s["days"]:
        d["date"] = (date.fromisoformat(d["date"]) - timedelta(days=2)).isoformat()
    plan.schedule_json = json.dumps(s)
    db.commit()
    out = rs.build_schedule(db, plan, daily_hours=1)
    db.commit()
    assert all((t.missed_count or 0) == 0 for t in db.query(LearningTask).filter_by(plan_id=plan.id))
    assert out["proposed"]["diff"]["moved"]
    rs.build_schedule(db, plan, daily_hours=1)  # a second proposal for the same cycle counts nothing either
    db.commit()
    rs.accept_proposal(db, plan)
    db.commit()
    # Days 0 and 1 (four tasks) had passed undone: counted once, on accept.
    assert sorted(t.missed_count for t in db.query(LearningTask).filter_by(plan_id=plan.id)) == [0] * 4 + [1] * 4


def test_p6_reject_and_accept_without_proposal(db_session):
    db = db_session
    plan = _plan(db)
    first = rs.build_schedule(db, plan, daily_hours=1)
    db.commit()
    with pytest.raises(ValueError):
        rs.accept_proposal(db, plan)
    rs.build_schedule(db, plan, daily_hours=2)
    kept = rs.reject_proposal(db, plan)
    db.commit()
    assert "proposed" not in kept and _layout(kept) == _layout(first)
    with pytest.raises(ValueError):
        rs.accept_proposal(db, plan)


def test_p6_failed_generation_rolls_back(db_session, monkeypatch):
    db = db_session
    plan = _plan(db)
    rs.build_schedule(db, plan, daily_hours=1)
    db.commit()
    stored = plan.schedule_json

    def boom(*a, **k):
        raise RuntimeError("generation failed")

    with monkeypatch.context() as m:
        m.setattr(rs, "_assemble", boom)
        with pytest.raises(RuntimeError):
            rs.build_schedule(db, plan, daily_hours=2)
    db.rollback()
    db.refresh(plan)
    assert plan.schedule_json == stored  # nothing half-written

    # A failure while accepting leaves the proposal and every counter as they were.
    rs.build_schedule(db, plan, daily_hours=2)
    db.commit()
    with monkeypatch.context() as m:
        m.setattr(rs, "_assemble", boom)
        with pytest.raises(RuntimeError):
            rs.accept_proposal(db, plan)
    db.rollback()
    db.refresh(plan)
    assert "proposed" in json.loads(plan.schedule_json)
    assert all((t.missed_count or 0) == 0 for t in db.query(LearningTask).filter_by(plan_id=plan.id))


def test_p6_proposal_routes(client, db_session):
    resp = client.post(
        "/api/auth/signup",
        json={"name": "pp", "username": "pp-user", "email": "pp@test.com", "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    headers = {"Authorization": f"Bearer {resp.json()['token']}"}
    uid = db_session.query(User).filter_by(email="pp@test.com").one().id
    plan = LearningPlan(user_id=uid, goal="g", status="generated")
    db_session.add(plan)
    db_session.flush()
    for i in range(6):
        db_session.add(LearningTask(plan_id=plan.id, user_id=uid, phase=1, sort_order=i, title=f"T{i}", est_time="30m"))
    db_session.commit()
    base = f"/api/kb/learning-plans/{plan.id}/schedule"
    assert client.post(f"{base}/accept", headers=headers).status_code == 409  # nothing proposed
    assert "proposed" not in client.post(base, json={"daily_hours": 1}, headers=headers).json()["schedule"]
    body = client.post(base, json={"daily_hours": 2}, headers=headers).json()["schedule"]
    assert body["proposed"]["diff"]["moved"]
    assert client.get(base, headers=headers).json()["schedule"]["proposed"]
    ok = client.post(f"{base}/accept", headers=headers)
    assert ok.status_code == 200 and "proposed" not in ok.json()["schedule"]
    client.post(base, json={"daily_hours": 1}, headers=headers)
    rej = client.post(f"{base}/reject", headers=headers)
    assert rej.status_code == 200 and "proposed" not in rej.json()["schedule"]
    assert client.post(f"{base}/reject", headers=headers).status_code == 409
