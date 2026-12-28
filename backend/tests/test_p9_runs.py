"""Phase 9 P9-C: run status machine, executor, limits and contention (PHASE9 §2.5, §3.4; Gates 5/8/9).

Focused tests only; the real ``backend/student_os.db`` is never opened (the
``db_session`` fixture is the hermetic in-memory test DB; the contention test
uses a scratch file under pytest's ``tmp_path``).

Covered:
- the transition table matches §2.5 and every listed edge is accepted while
  every unlisted edge is refused (checked conditional UPDATE);
- pause, resume, cancel, retry are each status transitions; cancel takes effect
  before the next step and lets an in-flight step complete and verify;
- one active run per user (a second run stays queued);
- limits: 12 steps (create refuses 13; executor fails an over-limit plan) and
  25 tool calls; loop detection fails the third identical (tool, inputs_hash);
- an L2 step stops at awaiting_approval; only an approved approval with the same
  inputs_hash executes it; rejection gives completed_with_skips; verify failure
  never reports success; A-16 clears approvals.inputs_json at terminal status;
- retry re-runs only steps not done (no second side effect);
- A-14 contention: a second thread holds BEGIN IMMEDIATE for ~2 s; the step
  succeeds after the retry with one action_audit row and no second side effect;
- A-13: only runs.py writes workflow_runs.status (grep/AST test with controls);
- dispatch goes to the existing kb job executor (no kb_jobs row, no second queue).
"""

from __future__ import annotations

import ast
import dataclasses
import json
import re
import threading
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker

import app.models  # noqa: F401
from app.config import settings
from app.database import Base
from app.models import KbJob, Task, User
from app.models.kb.autonomy import (
    RUN_STATUSES,
    ActionAudit,
    Approval,
    AutomationRule,
    WorkflowRun,
    WorkflowStep,
)
from app.services.autonomy import audit, executor, policy, registry, runs
from app.services.kb.day_window import local_today

BACKEND = Path(__file__).resolve().parents[1]
APP_DIR = BACKEND / "app"
TEMPLATE = "c" * 64

WEEKLY_STEPS = [
    {"tool": "weekly.review", "inputs": {}},
    {"tool": "analytics.summary", "inputs": {}},
    {"tool": "weekly.draft_next", "inputs": {}},
]

# Run-status write detection (A-13). Variables that may hold a run row.
_RUN_LIKE_VARS = {"run", "workflow_run", "w_run", "wrun", "run_row", "workflowrun"}


def _uid(db) -> int:
    return db.query(User).order_by(User.id).first().id


def _rule(db, workflow_key: str, max_level: int, *, enabled: bool = True) -> AutomationRule:
    uid = _uid(db)
    scope = f"workflow:{workflow_key}"
    row = db.query(AutomationRule).filter_by(user_id=uid, scope=scope).first()
    if row is None:
        row = AutomationRule(user_id=uid, scope=scope, enabled=enabled, max_level=max_level)
        db.add(row)
    else:
        row.max_level = max_level
        row.enabled = enabled
        db.add(row)
    db.commit()
    return row


@pytest.fixture(autouse=True)
def _no_outbound(monkeypatch):
    """No outbound model/Google call in any P9-C test (KB_LOCAL_ONLY + AI_ENABLED off)."""
    monkeypatch.setattr(settings, "AI_ENABLED", False)
    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", True)
    monkeypatch.setattr(settings, "AUTOMATION_MAX_LEVEL", 2)
    monkeypatch.setattr(executor, "_step_hook", None)
    yield
    executor._step_hook = None


def _steps_of(db, run_id: int) -> list[WorkflowStep]:
    return (
        db.query(WorkflowStep)
        .filter(WorkflowStep.run_id == run_id)
        .order_by(WorkflowStep.ordinal.asc())
        .populate_existing()
        .all()
    )


def _audits_of(db, run_id: int) -> list[ActionAudit]:
    return (
        db.query(ActionAudit)
        .filter(ActionAudit.run_id == run_id)
        .order_by(ActionAudit.seq.asc())
        .populate_existing()
        .all()
    )


def _approve_pending(db, uid: int, run_id: int) -> list[int]:
    rows = (
        db.query(Approval)
        .filter(Approval.run_id == run_id, Approval.status == "pending")
        .order_by(Approval.id.asc())
        .populate_existing()
        .all()
    )
    approved: list[int] = []
    for row in rows:
        policy.approve_approval(db, uid, approval_id=int(row.id), inputs_hash=row.inputs_hash)
        approved.append(int(row.id))
    return approved


def _drive(db, run_id: int, uid: int, *, approve: bool = True, max_rounds: int = 30) -> dict:
    """Drive a run to a terminal status, approving pending approvals when asked."""
    for _ in range(max_rounds):
        report = executor.execute_run(db, run_id)
        if report["status"] == "awaiting_approval" and approve:
            assert _approve_pending(db, uid, run_id), "awaiting_approval without a pending approval"
            runs.resume(db, uid, run_id, dispatch=False)
            continue
        return report
    raise AssertionError("run did not settle")


def _set_run_status(db, run_id: int, status: str, **fields) -> None:
    """Test-side direct status/field seed (never app code; the A-13 scan reads app/ only)."""
    row = db.get(WorkflowRun, run_id)
    row.status = status
    for key, value in fields.items():
        setattr(row, key, value)
    db.commit()
    db.expire_all()


# ---------------------------------------------------------------------------
# Transition table (§2.5)
# ---------------------------------------------------------------------------


def test_transition_table_matches_section_2_5():
    expected = {
        "queued": {"planning", "cancelled"},  # A-21: queued -> cancelled
        "planning": {"awaiting_approval", "running", "cancelled", "interrupted"},  # A-24
        "awaiting_approval": {"running"},
        "running": {"paused", "awaiting_approval", "verifying", "cancelled", "interrupted"},
        "paused": {"running"},
        "verifying": {"completed", "completed_with_skips", "failed"},
        "interrupted": {"running"},
        "failed": {"queued"},
        "completed": set(),
        "completed_with_skips": set(),
        "cancelled": set(),
    }
    assert set(runs.RUN_TRANSITIONS) == set(RUN_STATUSES)
    assert {k: set(v) for k, v in runs.RUN_TRANSITIONS.items()} == expected
    assert set(runs.RUN_TERMINAL_STATUSES) == {"completed", "completed_with_skips", "failed", "cancelled"}
    assert "interrupted" not in runs.RUN_TERMINAL_STATUSES  # the user resumes it


def test_every_listed_transition_is_accepted_and_every_unlisted_refused(db_session):
    db = db_session
    uid = _uid(db)
    run = runs.create_run(
        db, user_id=uid, workflow_key="weekly_review", steps=[WEEKLY_STEPS[0]], template_version_hash=TEMPLATE
    )
    for source in RUN_STATUSES:
        for target in RUN_STATUSES:
            _set_run_status(db, run.id, source)
            expected = target in runs.RUN_TRANSITIONS[source]
            changed = runs.transition(db, run.id, target, expected_from=(source,))
            assert changed is expected, (source, target, changed)
            db.expire_all()
            assert db.get(WorkflowRun, run.id).status == (target if expected else source)
    # an unknown target is an error, not a silent no-op
    with pytest.raises(ValueError):
        runs.transition(db, run.id, "exploded")


# ---------------------------------------------------------------------------
# Controls: pause / resume / cancel / retry are checked transitions
# ---------------------------------------------------------------------------


def test_pause_resume_cancel_are_checked_transitions(db_session):
    db = db_session
    uid = _uid(db)
    run = runs.create_run(
        db, user_id=uid, workflow_key="weekly_review", steps=WEEKLY_STEPS, template_version_hash=TEMPLATE
    )
    run_id = run.id

    # queued: pause and resume are refused; cancel is queued -> cancelled (A-21)
    with pytest.raises(runs.RunTransitionError) as exc:
        runs.pause(db, uid, run_id)
    assert exc.value.status_code == 409
    with pytest.raises(runs.RunTransitionError):
        runs.resume(db, uid, run_id, dispatch=False)
    assert runs.get_run(db, run_id).status == "queued"

    _set_run_status(db, run_id, "running")
    paused = runs.pause(db, uid, run_id)
    assert paused.status == "paused"
    # paused: cancel is refused (only running/queued -> cancelled), resume is allowed
    with pytest.raises(runs.RunTransitionError):
        runs.cancel(db, uid, run_id)
    assert runs.get_run(db, run_id).status == "paused"
    resumed = runs.resume(db, uid, run_id, dispatch=False)
    assert resumed.status == "running"

    cancelled = runs.cancel(db, uid, run_id)
    assert cancelled.status == "cancelled"
    assert cancelled.lease_owner is None and cancelled.lease_until is None
    # cancelled is terminal: nothing may leave it
    for target in RUN_STATUSES:
        assert runs.transition(db, run_id, target) is False
    with pytest.raises(runs.RunTransitionError):
        runs.resume(db, uid, run_id, dispatch=False)
    with pytest.raises(runs.RunTransitionError):
        runs.pause(db, uid, run_id)


def test_retry_is_failed_to_queued_and_resets_only_undone_steps(db_session):
    db = db_session
    uid = _uid(db)
    run = runs.create_run(
        db,
        user_id=uid,
        workflow_key="weekly_review",
        steps=[
            WEEKLY_STEPS[0],
            WEEKLY_STEPS[1],
            {"tool": "weekly.review", "inputs": {}},
            WEEKLY_STEPS[2],
        ],
        template_version_hash=TEMPLATE,
    )
    steps = _steps_of(db, run.id)
    # done, failed, pending, skipped
    steps[0].status = "done"
    steps[0].verified_json = json.dumps({"expected": 1, "observed": 1, "ok": True})
    steps[0].finished_at = runs.utcnow()
    steps[1].status = "failed"
    steps[1].finished_at = runs.utcnow()
    steps[3].status = "skipped"
    steps[3].finished_at = runs.utcnow()
    db.commit()
    _set_run_status(db, run.id, "failed", error_code="handler_error", progress=3)

    requeued = runs.retry(db, uid, run.id, dispatch=False)
    assert requeued.status == "queued"
    assert requeued.error_code is None
    assert requeued.progress == 1  # only the done step counts as finished now
    after = _steps_of(db, run.id)
    assert [s.status for s in after] == ["done", "pending", "pending", "pending"]
    assert after[0].verified_json is not None  # a done step keeps its recorded verify
    assert after[1].result_json is None and after[1].verified_json is None
    # retry of a non-failed run is refused
    with pytest.raises(runs.RunTransitionError):
        runs.retry(db, uid, run.id, dispatch=False)


def test_complete_run_is_atomic_two_step_verifying_chain(db_session):
    db = db_session
    uid = _uid(db)
    run = runs.create_run(
        db, user_id=uid, workflow_key="weekly_review", steps=[WEEKLY_STEPS[0]], template_version_hash=TEMPLATE
    )
    _set_run_status(db, run.id, "running")
    assert runs.complete_run(db, run.id, "completed") is True
    db.expire_all()
    assert db.get(WorkflowRun, run.id).status == "completed"
    # cannot complete a run that is not running
    assert runs.complete_run(db, run.id, "completed") is False
    with pytest.raises(ValueError):
        runs.complete_run(db, run.id, "cancelled")


# ---------------------------------------------------------------------------
# Run creation and plan limits
# ---------------------------------------------------------------------------


def test_create_run_builds_pending_steps_with_unique_idempotency_keys(db_session):
    db = db_session
    uid = _uid(db)
    run = runs.create_run(
        db, user_id=uid, workflow_key="weekly_review", steps=WEEKLY_STEPS, template_version_hash=TEMPLATE,
        params={"week": "current"},
    )
    assert run.status == "queued" and run.trigger == "user"
    assert run.step_count == 3 and run.progress == 0 and run.tool_calls == 0
    assert run.lease_owner is None and run.lease_until is None
    steps = _steps_of(db, run.id)
    assert [s.ordinal for s in steps] == [1, 2, 3]
    assert [s.tool for s in steps] == [s["tool"] for s in WEEKLY_STEPS]
    assert all(s.status == "pending" for s in steps)
    assert all(len(s.idempotency_key) == 64 and len(s.inputs_hash) == 64 for s in steps)
    assert len({s.idempotency_key for s in steps}) == 3
    assert all(s.template_version_hash == TEMPLATE for s in steps)
    # the idempotency key is unique per user: a second run with the same plan has
    # its own keys (run_id is part of the key material) and inserts cleanly.
    run2 = runs.create_run(
        db, user_id=uid, workflow_key="weekly_review", steps=WEEKLY_STEPS, template_version_hash=TEMPLATE
    )
    keys2 = {s.idempotency_key for s in _steps_of(db, run2.id)}
    assert len(keys2) == 3 and keys2.isdisjoint({s.idempotency_key for s in steps})
    plan = json.loads(run.plan_json)
    assert [p["tool"] for p in plan] == [s["tool"] for s in WEEKLY_STEPS]
    assert [p["level"] for p in plan] == [0, 0, 1]


def test_create_run_rejects_invalid_plans_and_step_limit(db_session):
    db = db_session
    uid = _uid(db)
    before = db.query(WorkflowRun).count()
    with pytest.raises(ValueError):
        runs.create_run(db, user_id=uid, workflow_key="unknown_workflow", steps=[WEEKLY_STEPS[0]])
    with pytest.raises(ValueError):
        runs.create_run(db, user_id=uid, workflow_key="weekly_review", steps=[])
    with pytest.raises(ValueError):
        runs.create_run(
            db, user_id=uid, workflow_key="weekly_review", steps=[{"tool": "notes.delete", "inputs": {}}]
        )
    with pytest.raises(ValueError):
        runs.create_run(
            db,
            user_id=uid,
            workflow_key="weekly_review",
            steps=[{"tool": "weekly.draft_next", "inputs": {"level": 3}}],  # extra key rejected
        )
    with pytest.raises(ValueError):
        runs.create_run(
            db, user_id=uid, workflow_key="weekly_review", trigger="event", request_text="hi",
            steps=[WEEKLY_STEPS[0]],
        )
    # 13 steps exceeds the 12-step limit: refused and nothing is created
    thirteen = [{"tool": "weekly.review", "inputs": {}} for _ in range(13)]
    with pytest.raises(runs.RunLimitError):
        runs.create_run(db, user_id=uid, workflow_key="weekly_review", steps=thirteen)
    assert db.query(WorkflowRun).count() == before
    # 12 steps is allowed
    twelve = [{"tool": "weekly.review", "inputs": {}} for _ in range(runs.MAX_STEPS)]
    run = runs.create_run(db, user_id=uid, workflow_key="weekly_review", steps=twelve)
    assert runs.get_run(db, run.id).step_count == 12
    assert db.query(WorkflowStep).filter(WorkflowStep.run_id == run.id).count() == 12


# ---------------------------------------------------------------------------
# Executor: normal run, choke point, approvals, verify rule, retries
# ---------------------------------------------------------------------------


def test_execute_run_completes_weekly_plan_with_verified_steps(db_session):
    db = db_session
    uid = _uid(db)
    _rule(db, "weekly_review", 1)
    run = runs.create_run(
        db, user_id=uid, workflow_key="weekly_review", steps=WEEKLY_STEPS, template_version_hash=TEMPLATE
    )
    report = executor.execute_run(db, run.id)
    assert report["status"] == "completed" and report["error_code"] is None
    assert report["progress"] == 3 and report["step_count"] == 3 and report["tool_calls"] == 3
    assert [s["status"] for s in report["steps"]] == ["done", "done", "done"]
    assert all(s["verified_ok"] is True for s in report["steps"])
    assert all(s["audit_ids"] for s in report["steps"])
    run_row = runs.get_run(db, run.id)
    assert run_row.status == "completed" and run_row.progress == 3 and run_row.tool_calls == 3
    assert run_row.lease_owner is None and run_row.lease_until is None
    audits = _audits_of(db, run.id)
    assert len(audits) == 3
    assert all(a.decision == "allowed" and a.outcome == "ok" for a in audits)
    assert audit.verify_chain(db, uid)["ok"] is True
    # re-invoking the executor on a finished run starts nothing
    again = executor.execute_run(db, run.id)
    assert again["status"] == "completed" and again["tool_calls"] == 3
    assert len(_audits_of(db, run.id)) == 3


def test_executor_invokes_tools_only_through_policy_invoke_tool(db_session, monkeypatch):
    db = db_session
    uid = _uid(db)
    _rule(db, "weekly_review", 1)
    run = runs.create_run(
        db, user_id=uid, workflow_key="weekly_review", steps=WEEKLY_STEPS, template_version_hash=TEMPLATE
    )
    calls: list[tuple[str, int | None, int | None]] = []
    original = policy.invoke_tool

    def spy(session, ctx, name, inputs=None):
        calls.append((name, ctx.run_id, ctx.step_id))
        return original(session, ctx, name, inputs)

    monkeypatch.setattr(policy, "invoke_tool", spy)
    report = executor.execute_run(db, run.id)
    assert report["status"] == "completed"
    assert [c[0] for c in calls] == [s["tool"] for s in WEEKLY_STEPS]
    assert all(c[1] == run.id and c[2] is not None for c in calls)
    # the executor module references no tool handler directly
    assert not [n for n in dir(executor) if n.startswith("handle_")]
    source = (APP_DIR / "services" / "autonomy" / "executor.py").read_text()
    assert "tools." not in source and "handle_" not in source


def test_l2_step_awaits_approval_then_runs_once_with_matching_approval(db_session):
    db = db_session
    uid = _uid(db)
    _rule(db, "missed_task_recovery", 2)
    today = local_today()
    task = Task(user_id=uid, title="L2 approval probe", due_date=today, status="Not started")
    db.add(task)
    db.commit()
    target = (today + timedelta(days=2)).isoformat()
    run = runs.create_run(
        db,
        user_id=uid,
        workflow_key="missed_task_recovery",
        steps=[{"tool": "tasks.reschedule", "inputs": {"task_id": task.id, "due_date": target}}],
        template_version_hash=TEMPLATE,
    )
    report = executor.execute_run(db, run.id)
    assert report["status"] == "awaiting_approval"
    run_row = runs.get_run(db, run.id)
    assert run_row.status == "awaiting_approval" and run_row.lease_until is None and run_row.lease_owner is None
    step = _steps_of(db, run.id)[0]
    assert step.status == "awaiting_approval"
    pending = db.query(Approval).filter_by(run_id=run.id, status="pending").all()
    assert len(pending) == 1
    approval = pending[0]
    assert approval.inputs_hash == step.inputs_hash and approval.inputs_json is not None
    # Gate 8: 0 L2 executions without an approval — the task is untouched, only needs_approval audited
    db.expire_all()
    assert db.get(Task, task.id).due_date == today
    assert [(a.decision, a.outcome) for a in _audits_of(db, run.id)] == [("needs_approval", None)]

    policy.approve_approval(db, uid, approval_id=approval.id, inputs_hash=approval.inputs_hash)
    assert runs.resume(db, uid, run.id, dispatch=False).status == "running"
    report2 = executor.execute_run(db, run.id)
    assert report2["status"] == "completed"
    db.expire_all()
    assert db.get(Task, task.id).due_date == date.fromisoformat(target)
    step = _steps_of(db, run.id)[0]
    assert step.status == "done" and json.loads(step.verified_json)["ok"] is True
    assert step.attempts == 1
    allowed = [a for a in _audits_of(db, run.id) if a.outcome == "ok"]
    assert len(allowed) == 1 and allowed[0].decision == "allowed"
    assert allowed[0].inputs_hash == approval.inputs_hash  # Gate 8: same inputs_hash as the approval
    refs = json.loads(allowed[0].refs_json)
    assert refs["approval_id"] == approval.id and refs["decided_by"] == "user"
    # A-16: approvals.inputs_json is cleared at terminal status; inputs_hash is kept
    approval_row = db.get(Approval, approval.id)
    assert approval_row.status == "approved"
    assert approval_row.inputs_json is None and approval_row.inputs_hash == approval.inputs_hash


def test_rejected_approval_skips_step_and_run_completes_with_skips(db_session):
    db = db_session
    uid = _uid(db)
    _rule(db, "missed_task_recovery", 2)
    today = local_today()
    task = Task(user_id=uid, title="Rejected probe", due_date=today, status="Not started")
    db.add(task)
    db.commit()
    run = runs.create_run(
        db,
        user_id=uid,
        workflow_key="missed_task_recovery",
        steps=[
            {"tool": "tasks.overdue", "inputs": {"limit": 10}},
            {"tool": "tasks.reschedule", "inputs": {"task_id": task.id, "due_date": (today + timedelta(days=1)).isoformat()}},
        ],
        template_version_hash=TEMPLATE,
    )
    report = executor.execute_run(db, run.id)
    assert report["status"] == "awaiting_approval"
    approval = db.query(Approval).filter_by(run_id=run.id, status="pending").one()
    policy.reject_approval(db, uid, approval_id=approval.id, inputs_hash=approval.inputs_hash)
    db.expire_all()
    assert [s.status for s in _steps_of(db, run.id)] == ["done", "skipped"]
    assert runs.resume(db, uid, run.id, dispatch=False).status == "running"
    final = executor.execute_run(db, run.id)
    assert final["status"] == "completed_with_skips"
    assert final["error_code"] is None
    assert [s["status"] for s in final["steps"]] == ["done", "skipped"]
    assert all(a.outcome != "ok" or a.decision != "allowed" for a in _audits_of(db, run.id) if a.tool == "tasks.reschedule")
    db.expire_all()
    assert db.get(Task, task.id).due_date == today  # never executed
    assert db.get(Approval, approval.id).status == "rejected"
    assert db.get(Approval, approval.id).inputs_json is None  # A-16 terminal clear


def test_verify_failure_rolls_back_and_never_reports_completed(db_session, monkeypatch):
    db = db_session
    uid = _uid(db)
    _rule(db, "missed_task_recovery", 2)
    today = local_today()
    task = Task(user_id=uid, title="Verify failure probe", due_date=today, status="Not started")
    db.add(task)
    db.commit()
    target = (today + timedelta(days=2)).isoformat()
    run = runs.create_run(
        db,
        user_id=uid,
        workflow_key="missed_task_recovery",
        steps=[{"tool": "tasks.reschedule", "inputs": {"task_id": task.id, "due_date": target}}],
        template_version_hash=TEMPLATE,
    )
    assert executor.execute_run(db, run.id)["status"] == "awaiting_approval"
    approval = db.query(Approval).filter_by(run_id=run.id, status="pending").one()
    policy.approve_approval(db, uid, approval_id=approval.id, inputs_hash=approval.inputs_hash)
    runs.resume(db, uid, run.id, dispatch=False)

    spec = registry.get("tasks.reschedule")
    assert spec is not None

    def failing_verify(session, ctx, payload, result):
        return {"expected": {"due_date": target}, "observed": {"due_date": today.isoformat()}, "ok": False}

    monkeypatch.setitem(registry.TOOL_BY_NAME, "tasks.reschedule", dataclasses.replace(spec, verify=failing_verify))
    report = executor.execute_run(db, run.id)
    assert report["status"] == "failed" and report["error_code"] == "verify_failed"
    assert report["steps"][0]["status"] == "failed" and report["steps"][0]["verified_ok"] is False
    db.expire_all()
    assert db.get(Task, task.id).due_date == today  # rolled back; no side effect kept
    step = _steps_of(db, run.id)[0]
    assert step.status == "failed" and json.loads(step.verified_json)["ok"] is False
    failed_audit = [a for a in _audits_of(db, run.id) if a.outcome == "failed"]
    assert len(failed_audit) == 1 and json.loads(failed_audit[0].refs_json)["reason"] == "verify_failed"
    assert audit.verify_chain(db, uid)["ok"] is True


def test_failed_run_retry_reruns_only_steps_not_done(db_session, monkeypatch):
    db = db_session
    uid = _uid(db)
    _rule(db, "weekly_review", 1)
    run = runs.create_run(
        db, user_id=uid, workflow_key="weekly_review", steps=WEEKLY_STEPS, template_version_hash=TEMPLATE
    )
    counts = {"weekly.review": 0, "analytics.summary": 0, "weekly.draft_next": 0}
    originals = {name: policy._HANDLERS[name] for name in counts}

    def make_spy(name, original):
        def spy(session, ctx, payload):
            counts[name] += 1
            if name == "analytics.summary" and counts[name] == 1:
                raise RuntimeError("transient failure on first attempt")
            return original(session, ctx, payload)

        return spy

    for name, original in originals.items():
        monkeypatch.setitem(policy._HANDLERS, name, make_spy(name, original))

    first = executor.execute_run(db, run.id)
    assert first["status"] == "failed" and first["error_code"] == "handler_error"
    assert [s["status"] for s in first["steps"]] == ["done", "failed", "pending"]
    assert counts == {"weekly.review": 1, "analytics.summary": 1, "weekly.draft_next": 0}
    first_audits = [(a.tool, a.decision, a.outcome) for a in _audits_of(db, run.id)]
    assert first_audits[0] == ("weekly.review", "allowed", "ok")
    assert first_audits[-1][0] == "analytics.summary" and first_audits[-1][2] == "failed"

    requeued = runs.retry(db, uid, run.id, dispatch=False)
    assert requeued.status == "queued" and requeued.error_code is None
    assert [s.status for s in _steps_of(db, run.id)] == ["done", "pending", "pending"]

    second = executor.execute_run(db, run.id)
    assert second["status"] == "completed"
    assert [s["status"] for s in second["steps"]] == ["done", "done", "done"]
    # the done step ran once only; the failed step retried once; the pending step ran once
    assert counts == {"weekly.review": 1, "analytics.summary": 2, "weekly.draft_next": 1}
    # attempt counts: done step 1 ran once, the failed step retried once (2 attempts), step 3 once
    steps = _steps_of(db, run.id)
    assert [s.attempts for s in steps] == [1, 2, 1]
    tool_outcomes = [(a.tool, a.decision, a.outcome) for a in _audits_of(db, run.id)]
    assert tool_outcomes.count(("weekly.review", "allowed", "ok")) == 1
    assert tool_outcomes.count(("analytics.summary", "allowed", "ok")) == 1
    assert tool_outcomes.count(("analytics.summary", "allowed", "failed")) == 1
    assert len(tool_outcomes) == 4


# ---------------------------------------------------------------------------
# Pause / cancel between steps (Gate 5: cancel takes effect before the next step)
# ---------------------------------------------------------------------------


def test_pause_between_steps_then_resume_completes_without_repeating(db_session):
    db = db_session
    uid = _uid(db)
    _rule(db, "weekly_review", 1)
    run = runs.create_run(
        db, user_id=uid, workflow_key="weekly_review", steps=WEEKLY_STEPS, template_version_hash=TEMPLATE
    )

    def hook(session, event, step, run_row):
        if event == "after_step" and step.ordinal == 1:
            runs.pause(session, uid, run.id)

    executor._step_hook = hook
    report = executor.execute_run(db, run.id)
    executor._step_hook = None
    assert report["status"] == "paused"
    run_row = runs.get_run(db, run.id)
    assert run_row.status == "paused"
    assert run_row.lease_owner is None and run_row.lease_until is None
    assert [s.status for s in _steps_of(db, run.id)] == ["done", "pending", "pending"]
    assert run_row.tool_calls == 1 and run_row.progress == 1
    assert len(_audits_of(db, run.id)) == 1

    assert runs.resume(db, uid, run.id, dispatch=False).status == "running"
    final = executor.execute_run(db, run.id)
    assert final["status"] == "completed"
    assert [s["status"] for s in final["steps"]] == ["done", "done", "done"]
    assert runs.get_run(db, run.id).tool_calls == 3
    assert len(_audits_of(db, run.id)) == 3
    assert _steps_of(db, run.id)[0].attempts == 1  # the done step was not executed again


@pytest.mark.parametrize("cancel_after", [1, 2])
def test_cancel_takes_effect_before_the_next_step(db_session, cancel_after):
    db = db_session
    uid = _uid(db)
    _rule(db, "weekly_review", 1)
    run = runs.create_run(
        db, user_id=uid, workflow_key="weekly_review", steps=WEEKLY_STEPS, template_version_hash=TEMPLATE
    )

    def hook(session, event, step, run_row):
        if event == "after_step" and step.ordinal == cancel_after:
            runs.cancel(session, uid, run.id)

    executor._step_hook = hook
    report = executor.execute_run(db, run.id)
    executor._step_hook = None
    assert report["status"] == "cancelled"
    run_row = runs.get_run(db, run.id)
    assert run_row.status == "cancelled"
    assert run_row.tool_calls == cancel_after
    statuses = [s.status for s in _steps_of(db, run.id)]
    assert statuses[:cancel_after] == ["done"] * cancel_after
    assert statuses[cancel_after:] == ["pending"] * (3 - cancel_after)
    assert len(_audits_of(db, run.id)) == cancel_after
    assert all(a.decision == "allowed" and a.outcome == "ok" for a in _audits_of(db, run.id))


def test_cancel_while_a_step_is_in_flight_lets_it_complete_and_verify(db_session):
    db = db_session
    uid = _uid(db)
    _rule(db, "weekly_review", 1)
    run = runs.create_run(
        db, user_id=uid, workflow_key="weekly_review", steps=WEEKLY_STEPS, template_version_hash=TEMPLATE
    )

    def hook(session, event, step, run_row):
        if event == "step_running" and step.ordinal == 1:
            runs.cancel(session, uid, run.id)

    executor._step_hook = hook
    report = executor.execute_run(db, run.id)
    executor._step_hook = None
    assert report["status"] == "cancelled"
    steps = _steps_of(db, run.id)
    assert steps[0].status == "done" and json.loads(steps[0].verified_json)["ok"] is True
    assert [s.status for s in steps[1:]] == ["pending", "pending"]
    assert runs.get_run(db, run.id).tool_calls == 1
    audits = _audits_of(db, run.id)
    assert [(a.tool, a.decision, a.outcome) for a in audits] == [("weekly.review", "allowed", "ok")]


def test_one_active_run_per_user_leaves_a_second_run_queued(db_session):
    db = db_session
    uid = _uid(db)
    _rule(db, "missed_task_recovery", 2)
    _rule(db, "weekly_review", 1)
    today = local_today()
    task = Task(user_id=uid, title="Active slot probe", due_date=today, status="Not started")
    db.add(task)
    db.commit()
    run_a = runs.create_run(
        db,
        user_id=uid,
        workflow_key="missed_task_recovery",
        steps=[{"tool": "tasks.reschedule", "inputs": {"task_id": task.id, "due_date": (today + timedelta(days=1)).isoformat()}}],
        template_version_hash=TEMPLATE,
    )
    assert executor.execute_run(db, run_a.id)["status"] == "awaiting_approval"  # active

    run_b = runs.create_run(
        db, user_id=uid, workflow_key="weekly_review", steps=WEEKLY_STEPS, template_version_hash=TEMPLATE
    )
    report_b = executor.execute_run(db, run_b.id)
    assert report_b["status"] == "queued" and report_b["deferred"] is True
    assert report_b["reason"] == "queued_behind_active_run"
    assert runs.get_run(db, run_b.id).status == "queued"
    assert all(s.status == "pending" for s in _steps_of(db, run_b.id))
    assert _audits_of(db, run_b.id) == []

    # finish A -> B may now claim the single active slot
    assert _approve_pending(db, uid, run_a.id)
    runs.resume(db, uid, run_a.id, dispatch=False)
    assert executor.execute_run(db, run_a.id)["status"] == "completed"
    report_b2 = executor.execute_run(db, run_b.id)
    assert report_b2["status"] == "completed"
    assert [s["status"] for s in report_b2["steps"]] == ["done", "done", "done"]


# ---------------------------------------------------------------------------
# Limits: 12 steps, 25 tool calls, loop detection
# ---------------------------------------------------------------------------


def test_step_limit_fails_an_over_limit_run_with_step_limit(db_session):
    db = db_session
    uid = _uid(db)
    _rule(db, "weekly_review", 1)
    twelve = [{"tool": "weekly.review", "inputs": {}} for _ in range(runs.MAX_STEPS)]
    run = runs.create_run(db, user_id=uid, workflow_key="weekly_review", steps=twelve)
    # simulate a plan that grew past the limit after creation (13th step row)
    spec = registry.get("weekly.review")
    payload = spec.input_model.model_validate({})
    review_inputs_hash = registry.inputs_hash(payload)
    db.add(
        WorkflowStep(
            user_id=uid,
            run_id=run.id,
            ordinal=13,
            tool="weekly.review",
            level=0,
            inputs_json=registry.canonical_inputs(payload),
            inputs_hash=review_inputs_hash,
            template_version_hash=TEMPLATE,
            idempotency_key=audit.sha256_hex(audit.canonical_json([TEMPLATE, run.id, 13, "weekly.review", review_inputs_hash])),
            status="pending",
        )
    )
    row = db.get(WorkflowRun, run.id)
    row.step_count = 13
    db.commit()

    report = executor.execute_run(db, run.id)
    assert report["status"] == "failed" and report["error_code"] == "step_limit"
    assert all(s["status"] == "pending" for s in report["steps"])  # nothing executed
    assert runs.get_run(db, run.id).tool_calls == 0
    limit_rows = [a for a in _audits_of(db, run.id) if a.decision == "limit"]
    assert len(limit_rows) == 1
    assert json.loads(limit_rows[0].refs_json)["reason"] == "step_limit"
    assert json.loads(limit_rows[0].refs_json)["limit"] == 12


def test_tool_call_limit_25_stops_the_run_before_the_26th_call(db_session):
    db = db_session
    uid = _uid(db)
    _rule(db, "weekly_review", 1)
    run = runs.create_run(
        db, user_id=uid, workflow_key="weekly_review", steps=WEEKLY_STEPS, template_version_hash=TEMPLATE
    )
    # 24 calls already used: the next step may still run (25th), the one after fails
    assert runs.increment_tool_calls(db, run.id, 24) == 24
    report = executor.execute_run(db, run.id)
    assert report["status"] == "failed" and report["error_code"] == "tool_call_limit"
    run_row = runs.get_run(db, run.id)
    assert run_row.tool_calls == 25  # the 25th call ran, the 26th did not
    steps = _steps_of(db, run.id)
    assert steps[0].status == "done" and steps[1].status == "failed" and steps[2].status == "pending"
    assert json.loads(steps[1].result_json)["error_code"] == "tool_call_limit"
    limit_rows = [a for a in _audits_of(db, run.id) if a.decision == "limit"]
    assert len(limit_rows) == 1 and json.loads(limit_rows[0].refs_json)["reason"] == "tool_call_limit"
    assert len(_audits_of(db, run.id)) == 2  # 1 allowed/ok (step 1) + 1 limit row


def test_loop_detection_third_identical_call_fails_run_with_loop_detected(db_session, monkeypatch):
    db = db_session
    uid = _uid(db)
    identical = [{"tool": "tasks.overdue", "inputs": {"limit": 10}} for _ in range(3)]
    run = runs.create_run(
        db, user_id=uid, workflow_key="missed_task_recovery", steps=identical, template_version_hash=TEMPLATE
    )
    keys = [s.idempotency_key for s in _steps_of(db, run.id)]
    assert len(set(keys)) == 3  # ordinals make each step's key unique
    calls: list[int] = []
    original = policy._HANDLERS["tasks.overdue"]
    monkeypatch.setitem(policy._HANDLERS, "tasks.overdue", lambda s, c, p: (calls.append(1), original(s, c, p))[1])

    report = executor.execute_run(db, run.id)
    assert report["status"] == "failed" and report["error_code"] == "loop_detected"
    assert len(calls) == 2  # the third identical call never reached a handler
    steps = _steps_of(db, run.id)
    assert [s.status for s in steps] == ["done", "done", "failed"]
    assert json.loads(steps[2].result_json)["error_code"] == "loop_detected"
    limit_rows = [a for a in _audits_of(db, run.id) if a.decision == "limit"]
    assert len(limit_rows) == 1
    assert json.loads(limit_rows[0].refs_json)["reason"] == "loop_detected"
    assert limit_rows[0].step_id == steps[2].id
    assert audit.verify_chain(db, uid)["ok"] is True


# ---------------------------------------------------------------------------
# Dispatch: existing kb job executor, no second queue / kb_jobs row
# ---------------------------------------------------------------------------


def test_dispatch_submits_to_existing_kb_job_executor_and_creates_no_kb_jobs_row(db_session, monkeypatch):
    from app.services.kb import jobs

    db = db_session
    uid = _uid(db)
    before = db.query(KbJob).count()
    captured: dict = {}

    class FakeExecutor:
        def submit(self, fn, *args):
            captured["fn"] = fn
            captured["args"] = args
            return "future"

    monkeypatch.setattr(jobs, "sync_mode", lambda: False)
    monkeypatch.setattr(jobs, "get_executor", lambda: FakeExecutor())
    assert executor.dispatch_run(4242) == "submitted"
    assert captured["fn"] is executor.run_in_new_session
    assert captured["args"] == (4242,)
    # no KbJob row is created by a run (workflow_runs is the source of truth)
    run = runs.create_run(
        db, user_id=uid, workflow_key="weekly_review", steps=WEEKLY_STEPS, template_version_hash=TEMPLATE
    )
    executor.dispatch_run(run.id)
    assert db.query(KbJob).count() == before


def test_dispatch_runs_inline_in_sync_mode_on_the_given_session(db_session):
    from app.services.kb import jobs

    db = db_session
    uid = _uid(db)
    _rule(db, "weekly_review", 1)
    assert jobs.sync_mode() is True  # pytest is always sync mode
    run = runs.create_run(
        db, user_id=uid, workflow_key="weekly_review", steps=WEEKLY_STEPS, template_version_hash=TEMPLATE
    )
    before = db.query(KbJob).count()
    assert executor.dispatch_run(run.id, db=db) == "inline"
    assert runs.get_run(db, run.id).status == "completed"
    assert db.query(KbJob).count() == before


def test_event_driven_retry_backoff_schedule_and_manual_retry_is_immediate():
    assert executor.EVENT_RETRY_BACKOFF_MINUTES == (1, 5, 30)
    assert executor.EVENT_RETRY_BACKOFF_SECONDS == (60, 300, 1800)
    assert [executor.event_retry_delay_seconds(n) for n in (1, 2, 3)] == [60, 300, 1800]
    assert executor.event_retry_delay_seconds(4) is None
    assert executor.event_retry_delay_seconds(0) is None


# ---------------------------------------------------------------------------
# A-14 persistence contention
# ---------------------------------------------------------------------------


def test_a14_contention_second_thread_holds_lock_step_retries_once(tmp_path, monkeypatch):
    """A second thread holds BEGIN IMMEDIATE for ~2 s; the step succeeds after the
    retry with one action_audit row and no second side effect (A-14, R14)."""
    engine = create_engine(
        f"sqlite:///{tmp_path}/runs_contention.db",
        connect_args={"check_same_thread": False, "timeout": 0.3},
    )
    Base.metadata.create_all(bind=engine)
    Session = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    setup = Session()
    owner = User(name="owner", email="owner@test.local", password_hash="x", role="student")
    setup.add(owner)
    setup.flush()
    uid = owner.id
    setup.add(AutomationRule(user_id=uid, scope="workflow:missed_task_recovery", enabled=True, max_level=2))
    today = local_today()
    task = Task(user_id=uid, title="Contention probe", due_date=today, status="Not started")
    setup.add(task)
    setup.flush()
    target = (today + timedelta(days=1)).isoformat()
    run = runs.create_run(
        setup,
        user_id=uid,
        workflow_key="missed_task_recovery",
        steps=[{"tool": "tasks.reschedule", "inputs": {"task_id": task.id, "due_date": target}}],
        template_version_hash=TEMPLATE,
    )
    step = setup.query(WorkflowStep).filter_by(run_id=run.id).one()
    now_epoch = int(datetime.now(timezone.utc).timestamp())
    setup.add(
        Approval(
            user_id=uid,
            run_id=run.id,
            step_id=step.id,
            tool="tasks.reschedule",
            level=2,
            inputs_hash=step.inputs_hash,
            inputs_json=None,
            status="approved",
            decided_by="user",
            decided_at=datetime.now(timezone.utc).replace(tzinfo=None),
            expires_at=now_epoch + 3600,
        )
    )
    setup.commit()
    run_id, step_id, task_id = int(run.id), int(step.id), int(task.id)
    setup.close()

    calls: list[int] = []
    original = policy._HANDLERS["tasks.reschedule"]
    monkeypatch.setitem(
        policy._HANDLERS,
        "tasks.reschedule",
        lambda s, c, p: (calls.append(int(p.task_id)), original(s, c, p))[1],
    )

    started = threading.Event()
    holder_error: list[BaseException] = []

    def holder() -> None:
        session = Session()
        try:
            session.execute(text("BEGIN IMMEDIATE"))
            started.set()
            time.sleep(2.0)
            session.commit()
        except BaseException as exc:  # noqa: BLE001
            holder_error.append(exc)
        finally:
            session.close()

    thread = threading.Thread(target=holder)
    thread.start()
    assert started.wait(timeout=10)
    main = Session()
    began = time.monotonic()
    report = executor.execute_run(main, run_id)
    elapsed = time.monotonic() - began
    thread.join(timeout=30)
    assert holder_error == []

    assert report["status"] == "completed"
    assert elapsed >= 2.0, "the idempotent unit should have waited for the lock and retried"
    main.expire_all()
    assert main.get(Task, task_id).due_date == date.fromisoformat(target)
    step_row = main.get(WorkflowStep, step_id)
    assert step_row.status == "done" and int(step_row.attempts) == 1
    audits = (
        main.query(ActionAudit)
        .filter(ActionAudit.user_id == uid)
        .order_by(ActionAudit.seq.asc())
        .all()
    )
    assert [(a.tool, a.decision, a.outcome) for a in audits] == [("tasks.reschedule", "allowed", "ok")]
    assert calls == [task_id]  # exactly one side effect, no duplicate
    chain = audit.verify_chain(main, uid)
    assert chain["ok"] is True and chain["checked"] == 1
    main.close()


# ---------------------------------------------------------------------------
# A-13: only runs.py writes workflow_runs.status
# ---------------------------------------------------------------------------


def _status_write_offenders(source: str, filename: str = "<string>") -> list[str]:
    """Find writes to ``workflow_runs`` rows / status in a source string (A-13)."""
    offenders: list[str] = []
    try:
        tree = ast.parse(source, filename=filename)
    except SyntaxError:
        return offenders
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            func = node.func
            fname = func.id if isinstance(func, ast.Name) else (func.attr if isinstance(func, ast.Attribute) else None)
            if fname == "WorkflowRun":
                offenders.append(f"line {node.lineno}: WorkflowRun(...) constructor")
            if fname == "update" and node.args and isinstance(node.args[0], ast.Name) and node.args[0].id == "WorkflowRun":
                offenders.append(f"line {node.lineno}: update(WorkflowRun)")
            elif fname == "update" and "WorkflowRun" in ast.unparse(node):
                offenders.append(f"line {node.lineno}: query(WorkflowRun).update(...)")
            if fname == "setattr" and len(node.args) >= 2:
                base, attr = node.args[0], node.args[1]
                if (
                    isinstance(base, ast.Name)
                    and base.id.lower() in _RUN_LIKE_VARS
                    and isinstance(attr, ast.Constant)
                    and attr.value == "status"
                ):
                    offenders.append(f"line {node.lineno}: setattr({base.id}, 'status', ...)")
        if isinstance(node, (ast.Assign, ast.AnnAssign)):
            targets = node.targets if isinstance(node, ast.Assign) else [node.target]
            for target in targets:
                if isinstance(target, ast.Attribute) and target.attr == "status":
                    base = target.value
                    if isinstance(base, ast.Name) and base.id.lower() in _RUN_LIKE_VARS:
                        offenders.append(f"line {target.lineno}: {base.id}.status = ...")
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            low = node.value.lower()
            if re.search(r"\b(update|insert\s+into|delete\s+from)\s+workflow_runs\b", low):
                offenders.append(f"line {node.lineno}: raw SQL write to workflow_runs")
    return offenders


def test_a13_only_runs_py_writes_workflow_runs_status():
    runs_path = APP_DIR / "services" / "autonomy" / "runs.py"
    assert runs_path.is_file()
    offenders: dict[str, list[str]] = {}
    for path in sorted(APP_DIR.rglob("*.py")):
        if path == runs_path:
            continue
        found = _status_write_offenders(path.read_text(), str(path))
        if found:
            offenders[str(path.relative_to(APP_DIR))] = found
    assert offenders == {}, offenders
    # positive controls: the scanner detects every write shape a future caller could use
    controls = [
        'run.status = "completed"',
        'workflow_run.status = "failed"',
        'db.execute(update(WorkflowRun).where(WorkflowRun.id == 1).values(status="failed"))',
        'db.query(WorkflowRun).filter(WorkflowRun.id == 1).update({"status": "failed"})',
        "db.execute(text(\"UPDATE workflow_runs SET status = 'failed'\"))",
        'WorkflowRun(user_id=1, workflow_key="weekly_review", trigger="user", status="queued")',
        'setattr(run, "status", "cancelled")',
    ]
    for sample in controls:
        assert _status_write_offenders(sample), sample
    # and runs.py really is the writer: the checked conditional UPDATE lives there
    runs_source = runs_path.read_text()
    assert "def _update_status(" in runs_source and "WorkflowRun.status.in_" in runs_source
    assert '{"status": to_status, "updated_at"' in runs_source or "to_status, allowed_from" in runs_source


# ---------------------------------------------------------------------------
# F5: write_unit never rolls back a caller-owned transaction (started=False)
# ---------------------------------------------------------------------------


def test_f5_runs_write_unit_does_not_roll_back_caller_owned_transaction(db_session):
    from sqlalchemy.exc import OperationalError

    db = db_session
    uid = _uid(db)
    # the caller owns the transaction: BEGIN IMMEDIATE + a flushed pending row
    db.execute(text("BEGIN IMMEDIATE"))
    task = Task(user_id=uid, title="F5 caller work", due_date=local_today(), status="Not started")
    db.add(task)
    db.flush()
    raw = db.connection().connection.dbapi_connection
    assert raw.in_transaction is True

    def boom():
        raise OperationalError("INSERT INTO workflow_runs", {}, Exception("boom"))

    with pytest.raises(OperationalError):
        runs.write_unit(db, boom)  # started=False: must re-raise without rolling back

    # F5: the caller's pending work and its transaction are intact
    assert db.connection().connection.dbapi_connection.in_transaction is True
    assert db.query(Task).filter_by(id=task.id).one().title == "F5 caller work"
    db.rollback()

    # started=True keeps the unit's own rollback behaviour
    def boom_own():
        raise RuntimeError("unit failure")

    with pytest.raises(RuntimeError):
        runs.write_unit(db, boom_own)
    assert db.connection().connection.dbapi_connection.in_transaction is False
