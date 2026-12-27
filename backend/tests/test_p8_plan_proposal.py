"""P8-03 daily planning: locked-row survival (R1), proposals, accept/reject.

Deterministic: fresh user per test, fixed future plan date, ``ai_client``
monkeypatched so no model is ever called.
"""

from __future__ import annotations

from datetime import date

from app.models import DailyScheduleItem, Task, User

AUTH = "Authorization"
PLAN_DATE = date(2027, 3, 15)  # a Monday, safely in the future
DAY = PLAN_DATE.isoformat()


def _signup(client, uname="p8plan-user", email="p8plan@test.com"):
    resp = client.post(
        "/api/auth/signup",
        json={
            "name": "P8 Plan User",
            "username": uname,
            "email": email,
            "password": "pass123",
            "role": "student",
        },
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["token"]


def _auth(token):
    return {AUTH: f"Bearer {token}"}


def _uid(db, uname="p8plan-user") -> int:
    user = db.query(User).filter(User.username == uname).first()
    assert user is not None
    return user.id


def _no_ai(monkeypatch):
    from app.services import ai_client

    monkeypatch.setattr(ai_client, "ai_available", lambda: False)


def _planner_rows(db, uid):
    return (
        db.query(DailyScheduleItem)
        .filter(
            DailyScheduleItem.user_id == uid,
            DailyScheduleItem.date == PLAN_DATE,
            DailyScheduleItem.source_type.isnot(None),
        )
        .all()
    )


# ---------------------------------------------------------------------------
# R1: user-edited / locked / done / manual rows survive a re-plan
# ---------------------------------------------------------------------------


def test_r1_edited_planner_row_survives_replan(client, db_session, monkeypatch):
    _no_ai(monkeypatch)
    token = _signup(client)
    uid = _uid(db_session)
    db_session.add(
        Task(user_id=uid, title="R1 Task", priority_tag="High", due_date=PLAN_DATE, status="Not started")
    )
    db_session.flush()

    first = client.post(f"/api/day/plan?date={DAY}", headers=_auth(token))
    assert first.status_code == 200, first.text
    row_id = first.json()["scheduled"][0]["id"]

    # The owner edits the planner block: the update route marks it locked.
    edit = client.put(
        f"/api/dailyschedule/{row_id}",
        json={"activity": "My own wording"},
        headers=_auth(token),
    )
    assert edit.status_code == 200, edit.text
    db_session.expire_all()
    edited = db_session.get(DailyScheduleItem, row_id)
    assert edited.locked is True

    # Re-planning keeps the edited row untouched and does not add the task again.
    second = client.post(f"/api/day/plan?date={DAY}", headers=_auth(token))
    assert second.status_code == 200, second.text
    assert second.json()["scheduled"] == []
    db_session.expire_all()
    rows = _planner_rows(db_session, uid)
    assert [(r.id, r.activity, r.locked) for r in rows] == [(row_id, "My own wording", True)]


def test_r1_locked_row_survives_replan_and_blocks_duplicate(client, db_session, monkeypatch):
    _no_ai(monkeypatch)
    token = _signup(client)
    uid = _uid(db_session)
    task = Task(user_id=uid, title="R1 Locked Task", priority_tag="High", due_date=PLAN_DATE, status="Not started")
    db_session.add(task)
    db_session.flush()
    db_session.add(
        DailyScheduleItem(
            user_id=uid,
            date=PLAN_DATE,
            time_range="09:00-10:00",
            activity="R1 Locked Task",
            category="Study Time",
            source_type="task",
            source_id=task.id,
            done=False,
            locked=True,
        )
    )
    db_session.flush()

    resp = client.post(f"/api/day/plan?date={DAY}", headers=_auth(token))
    assert resp.status_code == 200, resp.text
    assert resp.json()["scheduled"] == []
    db_session.expire_all()
    rows = _planner_rows(db_session, uid)
    assert len(rows) == 1 and rows[0].time_range == "09:00-10:00" and rows[0].locked is True


# ---------------------------------------------------------------------------
# Proposals: propose writes nothing; accept applies; stale accept 409; reject byte-identical
# ---------------------------------------------------------------------------


def _snapshot(db, uid) -> list[tuple]:
    """Every column of every schedule row for the plan day, ordered by id (byte-identity check)."""
    db.expire_all()
    rows = (
        db.query(DailyScheduleItem)
        .filter(DailyScheduleItem.user_id == uid, DailyScheduleItem.date == PLAN_DATE)
        .order_by(DailyScheduleItem.id)
        .all()
    )
    columns = DailyScheduleItem.__table__.columns
    return [tuple(getattr(r, c.name) for c in columns) for r in rows]


def _seed_mixed(db, uid):
    """Owner block, done planner row, locked planner row, undone old planner row, one task."""
    done_task = Task(user_id=uid, title="Done task", priority_tag="High", due_date=PLAN_DATE, status="Completed")
    locked_task = Task(user_id=uid, title="Locked task", priority_tag="Low", due_date=PLAN_DATE, status="Not started")
    open_task = Task(user_id=uid, title="Open task", priority_tag="High", due_date=PLAN_DATE, status="Not started")
    db.add_all([done_task, locked_task, open_task])
    db.flush()
    db.add_all(
        [
            DailyScheduleItem(
                user_id=uid, date=PLAN_DATE, time_range="18:00-19:00", activity="Owner gym",
                category="Study Time",
            ),
            DailyScheduleItem(
                user_id=uid, date=PLAN_DATE, time_range="10:00-10:45", activity="Done task",
                category="Study Time", source_type="task", source_id=done_task.id, done=True,
            ),
            DailyScheduleItem(
                user_id=uid, date=PLAN_DATE, time_range="11:00-11:45", activity="Locked task",
                category="Study Time", source_type="task", source_id=locked_task.id, locked=True,
            ),
            DailyScheduleItem(
                user_id=uid, date=PLAN_DATE, time_range="13:00-13:45", activity="Old open task",
                category="Study Time", source_type="task", source_id=open_task.id,
            ),
        ]
    )
    db.flush()
    return open_task


def test_propose_writes_nothing_and_accept_applies(client, db_session, monkeypatch):
    _no_ai(monkeypatch)
    token = _signup(client)
    uid = _uid(db_session)
    _seed_mixed(db_session, uid)
    before = _snapshot(db_session, uid)

    proposed = client.post(f"/api/day/plan/propose?date={DAY}", headers=_auth(token))
    assert proposed.status_code == 200, proposed.text
    body = proposed.json()
    assert body["status"] == "proposed"
    assert body["blocks"] and all(b["reason"] for b in body["blocks"])
    assert _snapshot(db_session, uid) == before  # propose writes no schedule row

    fetched = client.get(f"/api/day/plan/proposal?date={DAY}", headers=_auth(token))
    assert fetched.status_code == 200 and fetched.json()["input_fingerprint"] == body["input_fingerprint"]

    accepted = client.post(f"/api/day/plan/accept?date={DAY}", headers=_auth(token))
    assert accepted.status_code == 200, accepted.text
    db_session.expire_all()
    rows = _planner_rows(db_session, uid)
    activities = sorted(r.activity for r in rows)
    assert activities == sorted(["Done task", "Locked task", "Open task"])
    assert sorted(r.time_range for r in rows if r.activity == "Open task") == [
        b["time_range"] for b in body["blocks"] if b["activity"] == "Open task"
    ]
    assert client.get(f"/api/day/plan/proposal?date={DAY}", headers=_auth(token)).json()["status"] == "applied"


def test_accept_preserves_owner_done_and_locked_rows(client, db_session, monkeypatch):
    _no_ai(monkeypatch)
    token = _signup(client)
    uid = _uid(db_session)
    _seed_mixed(db_session, uid)
    client.post(f"/api/day/plan/propose?date={DAY}", headers=_auth(token))
    accepted = client.post(f"/api/day/plan/accept?date={DAY}", headers=_auth(token))
    assert accepted.status_code == 200, accepted.text
    db_session.expire_all()
    fixed = {
        (r.activity, r.time_range, bool(r.done), bool(r.locked))
        for r in db_session.query(DailyScheduleItem).filter(DailyScheduleItem.user_id == uid).all()
        if r.activity in {"Owner gym", "Done task", "Locked task"}
    }
    assert fixed == {
        ("Owner gym", "18:00-19:00", False, False),
        ("Done task", "10:00-10:45", True, False),
        ("Locked task", "11:00-11:45", False, True),
    }
    assert not any(r.activity == "Old open task" for r in db_session.query(DailyScheduleItem).all())


def test_stale_accept_returns_409_and_writes_nothing(client, db_session, monkeypatch):
    _no_ai(monkeypatch)
    token = _signup(client)
    uid = _uid(db_session)
    _seed_mixed(db_session, uid)
    client.post(f"/api/day/plan/propose?date={DAY}", headers=_auth(token))

    # A new deadline lands after the proposal: the inputs change.
    db_session.add(Task(user_id=uid, title="Late task", priority_tag="High", due_date=PLAN_DATE, status="Not started"))
    db_session.flush()
    before = _snapshot(db_session, uid)

    resp = client.post(f"/api/day/plan/accept?date={DAY}", headers=_auth(token))
    assert resp.status_code == 409, resp.text
    assert _snapshot(db_session, uid) == before


def test_new_deadline_changes_fingerprint_and_new_proposal_includes_it(client, db_session, monkeypatch):
    _no_ai(monkeypatch)
    token = _signup(client)
    uid = _uid(db_session)
    _seed_mixed(db_session, uid)
    first = client.post(f"/api/day/plan/propose?date={DAY}", headers=_auth(token)).json()

    db_session.add(Task(user_id=uid, title="Brand new deadline", priority_tag="High", due_date=PLAN_DATE, status="Not started"))
    db_session.flush()
    second = client.post(f"/api/day/plan/propose?date={DAY}", headers=_auth(token)).json()

    assert second["input_fingerprint"] != first["input_fingerprint"]
    assert "Brand new deadline" in [b["activity"] for b in second["blocks"]]


def test_reject_leaves_rows_byte_identical(client, db_session, monkeypatch):
    _no_ai(monkeypatch)
    token = _signup(client)
    uid = _uid(db_session)
    _seed_mixed(db_session, uid)
    client.post(f"/api/day/plan/propose?date={DAY}", headers=_auth(token))
    before = _snapshot(db_session, uid)

    rejected = client.post(f"/api/day/plan/reject?date={DAY}", headers=_auth(token))
    assert rejected.status_code == 200, rejected.text
    assert rejected.json()["status"] == "rejected"
    assert _snapshot(db_session, uid) == before

    # Nothing is pending any more, so accept and reject both refuse.
    assert client.post(f"/api/day/plan/accept?date={DAY}", headers=_auth(token)).status_code == 409
    assert client.post(f"/api/day/plan/reject?date={DAY}", headers=_auth(token)).status_code == 409
    assert _snapshot(db_session, uid) == before


def test_apply_supersedes_pending_proposal(client, db_session, monkeypatch):
    _no_ai(monkeypatch)
    token = _signup(client)
    uid = _uid(db_session)
    _seed_mixed(db_session, uid)
    client.post(f"/api/day/plan/propose?date={DAY}", headers=_auth(token))
    assert client.post(f"/api/day/plan?date={DAY}", headers=_auth(token)).status_code == 200
    got = client.get(f"/api/day/plan/proposal?date={DAY}", headers=_auth(token))
    assert got.status_code == 200 and got.json() is None  # applied: no pending proposal


def test_no_pending_proposal_is_200_null_and_accept_409(client, db_session, monkeypatch):
    _no_ai(monkeypatch)
    token = _signup(client)
    got = client.get(f"/api/day/plan/proposal?date={DAY}", headers=_auth(token))
    assert got.status_code == 200 and got.json() is None  # explicit "no proposal", not an error
    assert client.post(f"/api/day/plan/accept?date={DAY}", headers=_auth(token)).status_code == 409


def test_ai_budget_exhausted_or_no_provider_never_calls_model(client, db_session, monkeypatch):
    from app.services import ai_client

    def _must_not_call(*_a, **_k):
        raise AssertionError("model must not be called")

    monkeypatch.setattr(ai_client, "generate_json", _must_not_call)
    token = _signup(client)
    uid = _uid(db_session)
    _seed_mixed(db_session, uid)

    # Provider reachable but the plan budget is spent: rule order, no model call.
    monkeypatch.setattr(ai_client, "ai_available", lambda: True)
    monkeypatch.setattr("app.services.day_plan.budget_allows", lambda *_a, **_k: False)
    resp = client.post(f"/api/day/plan/propose?date={DAY}", headers=_auth(token))
    assert resp.status_code == 200, resp.text
    assert resp.json()["blocks"]

    # No provider usable (KB_LOCAL_ONLY refuses a remote host): ai_available is False, rule order, no model call.
    monkeypatch.setattr(ai_client, "_local_only_refuses", lambda: True)
    monkeypatch.setattr(ai_client, "ai_available", lambda: False)
    resp = client.post(f"/api/day/plan/propose?date={DAY}", headers=_auth(token))
    assert resp.status_code == 200, resp.text
    assert resp.json()["blocks"]


def test_proposal_is_current_until_the_inputs_change(client, db_session, monkeypatch):
    _no_ai(monkeypatch)
    token = _signup(client)
    uid = _uid(db_session)
    _seed_mixed(db_session, uid)
    client.post(f"/api/day/plan/propose?date={DAY}", headers=_auth(token))
    got = client.get(f"/api/day/plan/proposal?date={DAY}", headers=_auth(token)).json()
    assert got["is_current"] is True

    db_session.add(Task(user_id=uid, title="Late addition", priority_tag="High", due_date=PLAN_DATE, status="Not started"))
    db_session.flush()
    got = client.get(f"/api/day/plan/proposal?date={DAY}", headers=_auth(token)).json()
    assert got["is_current"] is False  # stored fingerprint no longer matches the current inputs

