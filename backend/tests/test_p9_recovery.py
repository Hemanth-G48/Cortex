"""Phase 9 P9-C: startup recovery, interruption matrix and idempotency (PHASE9 §2.5; A-12; Gates 5/9).

Focused tests only; the real ``backend/student_os.db`` is never opened. The
interruption matrix builds fresh SQLite files under pytest's ``tmp_path`` so the
uninterrupted run and the interrupted-then-resumed run start from identical
seeded state and their final states can be compared exactly.

Covered:
- interruption after every step index of every workflow (crash mid-step with the
  step left ``running`` and crash after the step committed): the resumed final
  state equals the uninterrupted final state in 100% of cases (Gate 5);
- startup recovery marks expired-lease ``running`` runs ``interrupted`` and never
  starts steps or resumes by itself;
- a live lease blocks the previous attempt (``lease_live``): recovery does not
  run beside it and fails the in-flight step with ``error_code=lease_live``;
- a ``running`` step whose verify shows the effect present becomes ``done`` with
  the recorded result; effect absent returns it to ``pending``;
- the idempotency key prevents a duplicate for a done step (replay, no handler);
- L2 resume is never automatic: without a valid approval the run asks again;
  with a valid approved approval for the same inputs_hash it resumes and runs;
- recovery is callable with no arguments (the app lifespan call the integrator adds).
"""

from __future__ import annotations

import json
from datetime import date, timedelta
from typing import Any

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

import app.models  # noqa: F401
from app.config import settings
from app.database import Base
from app.models import (
    DailyScheduleItem,
    IntelState,
    KbDocument,
    KbDocumentTag,
    KbTag,
    LearningPlan,
    LearningTask,
    SubjectProfile,
    Task,
    Topic,
    User,
)
from app.models.kb.autonomy import ActionAudit, Approval, AutomationRule, WorkflowRun, WorkflowStep
from app.services.autonomy import audit, executor, policy, registry, runs
from app.services.kb.day_window import local_today

TEMPLATE = "r" * 64

#: Step count of the representative plan per workflow (kept in sync by the matrix test).
WORKFLOW_STEP_COUNTS = {
    "daily_startup": 4,
    "missed_task_recovery": 4,
    "adaptive_study_planning": 5,
    "exam_preparation": 4,
    "weekly_review": 3,
    "second_brain_research": 7,
}


class SimulatedCrash(BaseException):
    """Simulates the worker process dying mid-run (must not be swallowed by the executor)."""


@pytest.fixture(autouse=True)
def _no_outbound(monkeypatch):
    """No outbound model/Google call in any P9-C recovery test (KB_LOCAL_ONLY + AI_ENABLED off)."""
    monkeypatch.setattr(settings, "AI_ENABLED", False)
    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", True)
    monkeypatch.setattr(settings, "AUTOMATION_MAX_LEVEL", 2)
    monkeypatch.setattr(executor, "_step_hook", None)
    yield
    executor._step_hook = None


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _owner_id(db) -> int:
    return db.query(User).order_by(User.id).first().id


def _rule(db, workflow_key: str, max_level: int) -> None:
    db.add(
        AutomationRule(
            user_id=_owner_id(db),
            scope=f"workflow:{workflow_key}",
            enabled=True,
            max_level=max_level,
        )
    )
    db.commit()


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
    approved = []
    for row in rows:
        policy.approve_approval(db, uid, approval_id=int(row.id), inputs_hash=row.inputs_hash)
        approved.append(int(row.id))
    return approved


def _crashing_hook(event_name: str, ordinal: int):
    def hook(db, event, step, run):
        if event == event_name and int(step.ordinal) == ordinal:
            raise SimulatedCrash(f"crash at {event_name} of step {ordinal}")

    return hook


def _drive(db, uid: int, run_id: int, *, crash_event: str | None = None, crash_ordinal: int | None = None, max_rounds: int = 40) -> dict:
    """Drive a run, approving pending approvals; optionally crash at one boundary."""
    executor._step_hook = _crashing_hook(crash_event, crash_ordinal) if crash_event else None
    try:
        for _ in range(max_rounds):
            try:
                report = executor.execute_run(db, run_id)
            except SimulatedCrash as exc:
                return {"crashed": True, "at": str(exc)}
            if report["status"] == "awaiting_approval":
                pending = _approve_pending(db, uid, run_id)
                assert pending, "run at awaiting_approval without a pending approval"
                runs.resume(db, uid, run_id, dispatch=False)
                continue
            return {"crashed": False, "report": report}
        raise AssertionError("run did not settle")
    finally:
        executor._step_hook = None


# ---------------------------------------------------------------------------
# Representative plan per workflow + identical seeding for fresh DBs
# ---------------------------------------------------------------------------


def _fresh_db(tmp_path, name: str):
    """Fresh file SQLite DB with one owner row (identical starting point per scenario)."""
    engine = create_engine(
        f"sqlite:///{tmp_path / (name + '.db')}",
        connect_args={"check_same_thread": False, "timeout": 30},
    )
    Base.metadata.create_all(bind=engine)
    Session = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    db = Session()
    db.add(User(name="owner", email="owner@test.local", password_hash="x", role="student"))
    db.commit()
    return db, engine


def _seed_workflow(db, workflow_key: str) -> list[dict[str, Any]]:
    """Seed the data a representative plan of ``workflow_key`` needs; return its steps.

    The plans are fixed templates of registry tools that belong to the workflow's
    composition (``registry.TOOLS[*].workflows``). P9-E owns the real workflow
    templates; P9-C exercises the executor/recovery paths with these compositions.
    """
    uid = _owner_id(db)
    today = local_today()
    if workflow_key == "daily_startup":
        _rule(db, workflow_key, 2)
        db.add(Task(user_id=uid, title="Day plan fixture task", due_date=today, status="Not started", priority_tag="High"))
        db.commit()
        return [
            {"tool": "context.bundle", "inputs": {}},
            {"tool": "recommendations.list", "inputs": {"limit": 3}},
            {"tool": "plan.propose_day", "inputs": {"date": today.isoformat()}},
            {"tool": "plan.apply_day", "inputs": {"date": today.isoformat()}},
        ]
    if workflow_key == "missed_task_recovery":
        _rule(db, workflow_key, 2)
        overdue = Task(
            user_id=uid,
            title="Overdue recovery fixture",
            due_date=today - timedelta(days=2),
            status="Not started",
            priority_tag="High",
        )
        db.add(overdue)
        db.commit()
        return [
            {"tool": "tasks.overdue", "inputs": {"limit": 20}},
            {
                "tool": "study.rank_topics",
                "inputs": {
                    "items": [
                        {
                            "key": "Overdue recovery fixture",
                            "priority": "High",
                            "due_date": (today - timedelta(days=2)).isoformat(),
                            "state": "learning",
                            "confidence": 0.4,
                        }
                    ]
                },
            },
            {"tool": "tasks.propose_reschedule", "inputs": {"task_ids": [overdue.id], "horizon_days": 7}},
            {"tool": "tasks.reschedule", "inputs": {"task_id": overdue.id, "due_date": (today + timedelta(days=1)).isoformat()}},
        ]
    if workflow_key == "adaptive_study_planning":
        from app.services.kb import roadmap_schedule

        _rule(db, workflow_key, 2)
        plan = LearningPlan(user_id=uid, goal="Adaptive fixture plan", status="generated", plan_json="{}")
        db.add(plan)
        db.flush()
        db.add(LearningTask(plan_id=plan.id, user_id=uid, phase=1, sort_order=0, title="Adaptive task one", est_time="30 min", done=False))
        db.commit()
        roadmap_schedule.build_schedule(db, plan)
        db.commit()
        # a second task changes the roadmap so the rebuild is a real proposal
        db.add(LearningTask(plan_id=plan.id, user_id=uid, phase=1, sort_order=1, title="Adaptive task two", est_time="30 min", done=False))
        db.commit()
        return [
            {"tool": "learner.states", "inputs": {}},
            {"tool": "revision.queue", "inputs": {"on": today.isoformat()}},
            {"tool": "study.rank_topics", "inputs": {"items": [{"key": "Topic A", "state": "learning", "confidence": 0.4}]}},
            {"tool": "plan.propose_study", "inputs": {"plan_id": plan.id}},
            {"tool": "plan.accept_study", "inputs": {"plan_id": plan.id}},
        ]
    if workflow_key == "exam_preparation":
        _rule(db, workflow_key, 2)
        subject_id = 88
        db.add(
            SubjectProfile(
                user_id=uid,
                curriculum_subject_id=subject_id,
                status="confirmed",
                parsed_json=json.dumps({"title": "Compilers", "units": [{"title": "U1", "deadlines": ["2030-02-01"]}]}),
            )
        )
        db.add(Topic(user_id=uid, subject_id=subject_id, name="Parsing", normalized_name="parsing", status="confirmed", difficulty="H"))
        db.commit()
        return [
            {"tool": "exam.readiness", "inputs": {"subject_id": subject_id}},
            {"tool": "exam.prep_draft", "inputs": {"subject_id": subject_id}},
            {"tool": "exam.materialize_tasks", "inputs": {"subject_id": subject_id}},
            {"tool": "exam.progress", "inputs": {"subject_id": subject_id}},
        ]
    if workflow_key == "weekly_review":
        _rule(db, workflow_key, 1)
        return [
            {"tool": "weekly.review", "inputs": {}},
            {"tool": "analytics.summary", "inputs": {}},
            {"tool": "weekly.draft_next", "inputs": {}},
        ]
    if workflow_key == "second_brain_research":
        from app.services.kb.pipeline import re_chunk

        _rule(db, workflow_key, 2)
        doc = KbDocument(
            user_id=uid,
            title="Quantum notes",
            doc_type="md",
            status="unchanged",
            extracted_text="quantum entanglement notes",
            char_count=27,
        )
        db.add(doc)
        db.commit()
        re_chunk(db, doc)
        db.commit()
        return [
            {"tool": "notes.search", "inputs": {"query": "quantum", "limit": 5, "mode": "keyword"}},
            {"tool": "notes.explain", "inputs": {"document_id": doc.id}},
            {"tool": "notes.contributions", "inputs": {"document_id": doc.id}},
            {"tool": "notes.draft_summary", "inputs": {"document_ids": [doc.id]}},
            {
                "tool": "notes.create_summary",
                "inputs": {
                    "title": "Summary: Quantum notes",
                    "content": "Entanglement summary content.",
                    "source_document_ids": [doc.id],
                },
            },
            {"tool": "notes.suggest_links", "inputs": {"document_id": doc.id, "limit": 5}},
            {"tool": "notes.tag", "inputs": {"document_id": doc.id, "tags": ["research"]}},
        ]
    raise AssertionError(f"no representative plan for {workflow_key}")


def _normalise_audit_refs(refs: dict[str, Any] | None) -> dict[str, Any] | None:
    """Drop wall-clock values (approval expires_at epoch) that differ between two runs."""
    if not isinstance(refs, dict):
        return refs
    out = dict(refs)
    out.pop("expires_at", None)
    return out


_VOLATILE_RESULT_KEYS = {
    "generated_at",
    "computed_at",
    "as_of",
    "retrieved_at",
    "created_at",
    "updated_at",
    "started_at",
    "finished_at",
}


def _scrub_volatile(value: Any) -> Any:
    """Drop wall-clock fields (also inside JSON text) so two runs can be compared exactly."""
    if isinstance(value, dict):
        return {k: _scrub_volatile(v) for k, v in value.items() if k not in _VOLATILE_RESULT_KEYS}
    if isinstance(value, list):
        return [_scrub_volatile(v) for v in value]
    if isinstance(value, str) and value.lstrip().startswith(("{", "[")):
        try:
            parsed = json.loads(value)
        except ValueError:
            return value
        return _scrub_volatile(parsed)
    return value


def _snapshot(db) -> dict[str, Any]:
    """Canonical final state: run row, steps, approvals, audit, and app tables touched."""
    run = db.query(WorkflowRun).order_by(WorkflowRun.id.asc()).first()
    steps = (
        db.query(WorkflowStep)
        .filter(WorkflowStep.run_id == run.id)
        .order_by(WorkflowStep.ordinal.asc())
        .all()
    )
    snapshot = {
        "run": {
            "status": run.status,
            "error_code": run.error_code,
            "progress": int(run.progress or 0),
            "step_count": int(run.step_count or 0),
            "tool_calls": int(run.tool_calls or 0),
            "lease_owner": run.lease_owner,
            "lease_until": run.lease_until.isoformat() if run.lease_until else None,
        },
        "steps": [
            {
                "ordinal": int(s.ordinal),
                "tool": s.tool,
                "level": int(s.level or 0),
                "status": s.status,
                "attempts": int(s.attempts or 0),
                "verified": _scrub_volatile(json.loads(s.verified_json)) if s.verified_json else None,
                "result": _scrub_volatile(json.loads(s.result_json)) if s.result_json else None,
            }
            for s in steps
        ],
        "approvals": [
            {
                "run_id": a.run_id,
                "step_id": a.step_id,
                "tool": a.tool,
                "level": int(a.level),
                "status": a.status,
                "decided_by": a.decided_by,
                "inputs_hash": a.inputs_hash,
                "inputs_json": a.inputs_json,  # NULL after terminal status (A-16)
            }
            for a in db.query(Approval).order_by(Approval.id.asc()).all()
        ],
        "audit": [
            {
                "tool": a.tool,
                "level": a.level,
                "actor": a.actor,
                "decision": a.decision,
                "outcome": a.outcome,
                "inputs_hash": a.inputs_hash,
                "refs": _normalise_audit_refs(json.loads(a.refs_json) if a.refs_json else None),
            }
            for a in db.query(ActionAudit).order_by(ActionAudit.seq.asc()).all()
        ],
        "tasks": sorted(
            (t.id, t.title, t.status, str(t.due_date) if t.due_date else None, t.priority_tag)
            for t in db.query(Task).all()
        ),
        "schedule_items": sorted(
            (
                i.id,
                str(i.date),
                i.time_range,
                i.activity,
                i.source_type,
                i.source_id,
                bool(i.done),
                bool(i.locked),
            )
            for i in db.query(DailyScheduleItem).all()
        ),
        "plans": sorted((p.id, _scrub_volatile(p.schedule_json)) for p in db.query(LearningPlan).all()),
        "learning_tasks": sorted((lt.id, lt.title, bool(lt.done), lt.plan_id) for lt in db.query(LearningTask).all()),
        "documents": sorted((d.id, d.title, d.status, d.doc_type) for d in db.query(KbDocument).all()),
        "document_tags": sorted((dt.id, dt.document_id, dt.tag_id, dt.provenance) for dt in db.query(KbDocumentTag).all()),
        "tags": sorted((t.id, t.name) for t in db.query(KbTag).all()),
        "intel_states": sorted((s.kind, s.item_key, s.status, s.fingerprint) for s in db.query(IntelState).all()),
    }
    return json.loads(json.dumps(snapshot, sort_keys=True, default=str))


def _snapshot_diff(resumed: Any, baseline: Any, path: str = "snapshot") -> list[str]:
    """Human-readable list of differing paths between two snapshots (first 20 kept on failure)."""
    out: list[str] = []
    if isinstance(resumed, dict) and isinstance(baseline, dict):
        for key in sorted(set(resumed) | set(baseline)):
            if key not in resumed:
                out.append(f"{path}.{key}: missing in resumed")
            elif key not in baseline:
                out.append(f"{path}.{key}: missing in baseline")
            else:
                out.extend(_snapshot_diff(resumed[key], baseline[key], f"{path}.{key}"))
    elif isinstance(resumed, list) and isinstance(baseline, list):
        if len(resumed) != len(baseline):
            out.append(f"{path}: length {len(resumed)} != {len(baseline)}")
        for index, (left, right) in enumerate(zip(resumed, baseline)):
            out.extend(_snapshot_diff(left, right, f"{path}[{index}]"))
    elif resumed != baseline:
        out.append(f"{path}: {resumed!r} != {baseline!r}")
    return out


def _baseline(tmp_path, workflow_key: str) -> tuple[dict[str, Any], str]:
    db, _engine = _fresh_db(tmp_path, f"{workflow_key}-baseline")
    steps = _seed_workflow(db, workflow_key)
    uid = _owner_id(db)
    run = runs.create_run(
        db, user_id=uid, workflow_key=workflow_key, steps=steps, template_version_hash=TEMPLATE
    )
    outcome = _drive(db, uid, run.id)
    assert outcome["crashed"] is False, outcome
    report = outcome["report"]
    assert report["status"] in ("completed", "completed_with_skips"), report
    assert len(report["steps"]) == WORKFLOW_STEP_COUNTS[workflow_key]
    assert all(s["verified_ok"] is True for s in report["steps"] if s["status"] == "done"), report
    snapshot = _snapshot(db)
    db.close()
    return snapshot, report["status"]


def _interrupted(
    tmp_path, workflow_key: str, crash_event: str, crash_ordinal: int
) -> tuple[dict[str, Any], str, dict[str, list[int]]]:
    db, _engine = _fresh_db(tmp_path, f"{workflow_key}-{crash_event}-{crash_ordinal}")
    steps = _seed_workflow(db, workflow_key)
    uid = _owner_id(db)
    run = runs.create_run(
        db, user_id=uid, workflow_key=workflow_key, steps=steps, template_version_hash=TEMPLATE
    )
    outcome = _drive(db, uid, run.id, crash_event=crash_event, crash_ordinal=crash_ordinal)
    assert outcome["crashed"] is True, outcome

    crashed_run = runs.get_run(db, run.id)
    assert crashed_run.status == "running"
    assert crashed_run.lease_until is not None
    crashed_step = next(s for s in _steps_of(db, run.id) if int(s.ordinal) == crash_ordinal)
    if crash_event == "step_running":
        assert crashed_step.status == "running"
        assert crashed_run.error_code is None

    # simulate the lease passing and a restart: recovery -> interrupted
    audits_before = len(_audits_of(db, run.id))
    calls_before = int(crashed_run.tool_calls or 0)
    summary = runs.recover_on_startup(db, now=crashed_run.lease_until + timedelta(seconds=1))
    assert run.id in summary["interrupted"]
    assert run.id not in summary["lease_live"]
    if crash_event == "step_running":
        assert crashed_step.id in summary["steps_reset"]
    recovered = runs.get_run(db, run.id)
    assert recovered.status == "interrupted"
    assert recovered.lease_owner is None and recovered.lease_until is None
    # recovery never runs steps by itself: no new audit row, no tool call, no running step
    assert len(_audits_of(db, run.id)) == audits_before
    assert int(recovered.tool_calls or 0) == calls_before
    assert all(s.status != "running" for s in _steps_of(db, run.id))

    # the user resumes (never automatic); then the run reaches its final state
    resumed = runs.resume(db, uid, run.id, dispatch=False)
    assert resumed.status == "running"
    final = _drive(db, uid, run.id)
    assert final["crashed"] is False, final
    snapshot = _snapshot(db)
    db.close()
    return snapshot, final["report"]["status"], summary


# ---------------------------------------------------------------------------
# Gate 5 interruption matrix: workflow x step index x crash point
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("crash_event", ["step_running", "after_step"])
@pytest.mark.parametrize("workflow_key", sorted(WORKFLOW_STEP_COUNTS))
def test_interruption_matrix_resumed_final_state_equals_uninterrupted(tmp_path, workflow_key, crash_event):
    """Interrupt at every step index; the resumed final state equals the uninterrupted one."""
    baseline_snapshot, baseline_status = _baseline(tmp_path, workflow_key)
    assert baseline_status == "completed"
    step_count = WORKFLOW_STEP_COUNTS[workflow_key]
    assert len(baseline_snapshot["steps"]) == step_count

    checked: list[int] = []
    for ordinal in range(1, step_count + 1):
        resumed_snapshot, resumed_status, _summary = _interrupted(tmp_path, workflow_key, crash_event, ordinal)
        assert resumed_status == baseline_status, (workflow_key, crash_event, ordinal)
        diff = _snapshot_diff(resumed_snapshot, baseline_snapshot)
        assert diff == [], (
            f"final state differs after interruption at {workflow_key} {crash_event} step {ordinal}: {diff[:20]}"
        )
        checked.append(ordinal)
    assert checked == list(range(1, step_count + 1))


# ---------------------------------------------------------------------------
# Targeted recovery semantics (in-memory db_session fixture)
# ---------------------------------------------------------------------------


def _weekly_run(db, uid: int) -> int:
    _rule(db, "weekly_review", 1)
    run = runs.create_run(
        db,
        user_id=uid,
        workflow_key="weekly_review",
        steps=[
            {"tool": "weekly.review", "inputs": {}},
            {"tool": "analytics.summary", "inputs": {}},
            {"tool": "weekly.draft_next", "inputs": {}},
        ],
        template_version_hash=TEMPLATE,
    )
    return run.id


def _seed_running_step(db, run_id: int, ordinal: int, *, status: str = "running", result_json: str | None = None) -> WorkflowStep:
    _set = db.get(WorkflowStep, _steps_of(db, run_id)[ordinal - 1].id)
    _set.status = status
    _set.started_at = runs.utcnow()
    if result_json is not None:
        _set.result_json = result_json
    db.commit()
    return _set


def test_recover_on_startup_marks_expired_lease_interrupted_and_never_starts_steps(db_session):
    db = db_session
    uid = _owner_id(db)
    run_id = _weekly_run(db, uid)
    outcome = _drive(db, uid, run_id, crash_event="after_step", crash_ordinal=1)
    assert outcome["crashed"] is True
    run_row = runs.get_run(db, run_id)
    assert run_row.status == "running" and run_row.lease_until is not None
    assert [s.status for s in _steps_of(db, run_id)] == ["done", "pending", "pending"]
    assert run_row.tool_calls == 1 and len(_audits_of(db, run_id)) == 1

    summary = runs.recover_on_startup(db, now=run_row.lease_until + timedelta(seconds=1))
    assert summary == {
        "interrupted": [run_id],
        "lease_live": [],
        "steps_done": [],
        "steps_reset": [],
        "steps_failed": [],
    }
    db.expire_all()
    recovered = runs.get_run(db, run_id)
    assert recovered.status == "interrupted"
    assert recovered.lease_owner is None and recovered.lease_until is None
    # no step was started or re-run by recovery; the interrupted run stays interrupted
    assert [s.status for s in _steps_of(db, run_id)] == ["done", "pending", "pending"]
    assert recovered.tool_calls == 1 and len(_audits_of(db, run_id)) == 1
    # a paused or queued run is not touched by recovery
    paused = runs.create_run(
        db, user_id=uid, workflow_key="weekly_review", steps=[{"tool": "weekly.review", "inputs": {}}]
    )
    row = db.get(WorkflowRun, paused.id)
    row.status = "paused"
    db.commit()
    assert runs.recover_on_startup(db, now=runs.utcnow())["interrupted"] == []
    db.expire_all()
    assert db.get(WorkflowRun, paused.id).status == "paused"
    assert db.get(WorkflowRun, run_id).status == "interrupted"
    # second startup: nothing left to recover
    assert runs.recover_on_startup(db, now=runs.utcnow())["interrupted"] == []


def test_live_lease_blocks_the_old_attempt_and_fails_step_with_lease_live(db_session):
    db = db_session
    uid = _owner_id(db)
    run_id = _weekly_run(db, uid)
    outcome = _drive(db, uid, run_id, crash_event="step_running", crash_ordinal=1)
    assert outcome["crashed"] is True
    run_row = runs.get_run(db, run_id)
    assert run_row.status == "running"
    step1 = _steps_of(db, run_id)[0]
    assert step1.status == "running"

    # lease still in the future: a previous worker may be alive -> recovery does not
    # interrupt and does not start steps; it fails the in-flight step with lease_live
    live = runs.recover_on_startup(db, now=runs.utcnow())
    assert live["lease_live"] == [run_id] and live["interrupted"] == []
    assert live["steps_failed"] == [step1.id]
    db.expire_all()
    run_row = runs.get_run(db, run_id)
    assert run_row.status == "running"  # not interrupted
    assert run_row.error_code == "lease_live"
    assert run_row.lease_until is not None  # lease untouched
    step1 = db.get(WorkflowStep, step1.id)
    assert step1.status == "failed"
    assert json.loads(step1.result_json)["error_code"] == "lease_live"
    # nothing ran beside the live lease: no audit row, no attempt, no side effect
    assert _audits_of(db, run_id) == []
    assert step1.attempts == 0
    assert runs.get_run(db, run_id).tool_calls == 0
    with pytest.raises(runs.RunTransitionError):
        runs.resume(db, uid, run_id, dispatch=False)  # still running: no resume while live

    # the lease passes: a later recovery interrupts the run and lifts the guard
    later = run_row.lease_until + timedelta(seconds=1)
    expired = runs.recover_on_startup(db, now=later)
    assert expired["interrupted"] == [run_id]
    assert step1.id in expired["steps_reset"]
    db.expire_all()
    run_row = runs.get_run(db, run_id)
    assert run_row.status == "interrupted" and run_row.error_code is None
    step1 = db.get(WorkflowStep, step1.id)
    assert step1.status == "pending" and step1.result_json is None and step1.verified_json is None

    # user resume + drive finishes normally, once, with no duplicate side effect
    assert runs.resume(db, uid, run_id, dispatch=False).status == "running"
    final = _drive(db, uid, run_id)
    assert final["crashed"] is False and final["report"]["status"] == "completed"
    assert all(s["status"] == "done" for s in final["report"]["steps"])
    assert all(s.attempts == 1 for s in _steps_of(db, run_id))
    audits = _audits_of(db, run_id)
    assert len(audits) == 3 and all(a.decision == "allowed" and a.outcome == "ok" for a in audits)


def test_running_step_verify_present_marks_done_with_recorded_result_and_no_duplicate(db_session, monkeypatch):
    """A crashed in-flight step whose effect is present is marked done with the recorded
    result; the idempotency key prevents a duplicate for the done step."""
    db = db_session
    uid = _owner_id(db)
    _rule(db, "missed_task_recovery", 2)
    today = local_today()
    task = Task(user_id=uid, title="Recovered reschedule", due_date=today, status="Not started")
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
    step = _steps_of(db, run.id)[0]
    recorded = {
        "task_id": task.id,
        "title": task.title,
        "previous_due_date": today.isoformat(),
        "due_date": target,
    }
    # simulate: the step was in flight, the effect is present, and the row is left running
    _seed_running_step(db, run.id, 1, result_json=json.dumps(recorded))
    task.due_date = date.fromisoformat(target)  # the effect is present on read-back
    row = db.get(WorkflowRun, run.id)
    row.status = "running"
    row.lease_until = runs.utcnow() - timedelta(minutes=5)  # expired lease
    db.commit()

    summary = runs.recover_on_startup(db)
    assert summary["interrupted"] == [run.id]
    assert summary["steps_done"] == [step.id] and summary["steps_reset"] == []
    db.expire_all()
    recovered = db.get(WorkflowStep, step.id)
    assert recovered.status == "done"
    assert json.loads(recovered.result_json) == recorded  # recorded result kept
    assert json.loads(recovered.verified_json)["ok"] is True
    assert recovered.finished_at is not None
    assert db.get(WorkflowRun, run.id).status == "interrupted"

    # idempotency: invoking the done step again replays the stored result, no handler
    calls: list[int] = []
    original = policy._HANDLERS["tasks.reschedule"]
    monkeypatch.setitem(
        policy._HANDLERS, "tasks.reschedule", lambda s, c, p: (calls.append(int(p.task_id)), original(s, c, p))[1]
    )
    run_row = runs.get_run(db, run.id)
    ctx = executor._ctx_for(run_row, recovered)
    replayed = policy.invoke_tool(db, ctx, "tasks.reschedule", {"task_id": task.id, "due_date": target})
    assert replayed.decision == "allowed" and replayed.ok is True and replayed.replay is True
    assert replayed.result["due_date"] == target
    assert calls == []  # no second side effect
    db.expire_all()
    assert db.get(Task, task.id).due_date == date.fromisoformat(target)
    assert [a.decision for a in _audits_of(db, run.id)].count("allowed") == 1
    assert json.loads(_audits_of(db, run.id)[0].refs_json)["idempotent_replay"] is True

    # resume to completion: the done step is not executed again
    assert runs.resume(db, uid, run.id, dispatch=False).status == "running"
    report = executor.execute_run(db, run.id)
    assert report["status"] == "completed"
    assert calls == []
    assert db.get(WorkflowStep, step.id).attempts == 0  # recovery marked it done without a new attempt
    assert audit.verify_chain(db, uid)["ok"] is True


def test_running_step_verify_absent_returns_to_pending(db_session, monkeypatch):
    """A crashed in-flight step whose effect is absent returns to pending and can run."""
    db = db_session
    uid = _owner_id(db)
    _rule(db, "missed_task_recovery", 2)
    today = local_today()
    task = Task(user_id=uid, title="Absent effect probe", due_date=today, status="Not started")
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
    step = _steps_of(db, run.id)[0]
    _seed_running_step(db, run.id, 1, result_json=None)
    row = db.get(WorkflowRun, run.id)
    row.status = "running"
    row.lease_until = runs.utcnow() - timedelta(minutes=5)
    db.commit()

    summary = runs.recover_on_startup(db)
    assert summary["interrupted"] == [run.id]
    assert summary["steps_reset"] == [step.id] and summary["steps_done"] == []
    db.expire_all()
    reset = db.get(WorkflowStep, step.id)
    assert reset.status == "pending"
    assert reset.started_at is None and reset.finished_at is None
    assert reset.result_json is None and reset.verified_json is None
    assert db.get(Task, task.id).due_date == today  # no effect

    calls: list[str] = []
    original = policy._HANDLERS["tasks.reschedule"]
    monkeypatch.setitem(
        policy._HANDLERS, "tasks.reschedule", lambda s, c, p: (calls.append("run"), original(s, c, p))[1]
    )
    assert runs.resume(db, uid, run.id, dispatch=False).status == "running"
    report = _drive(db, uid, run.id)["report"]
    assert report["status"] == "completed"
    # resume asks for approval again (no automatic L2 resume), then runs once
    assert calls == ["run"]
    assert db.get(Task, task.id).due_date == date.fromisoformat(target)


def test_l2_resume_without_valid_approval_asks_again(db_session):
    db = db_session
    uid = _owner_id(db)
    _rule(db, "missed_task_recovery", 2)
    today = local_today()
    task = Task(user_id=uid, title="L2 asks again probe", due_date=today, status="Not started")
    db.add(task)
    db.commit()
    target = (today + timedelta(days=1)).isoformat()
    run = runs.create_run(
        db,
        user_id=uid,
        workflow_key="missed_task_recovery",
        steps=[{"tool": "tasks.reschedule", "inputs": {"task_id": task.id, "due_date": target}}],
        template_version_hash=TEMPLATE,
    )
    # crash while the L2 step is in flight, before any approval exists
    outcome = _drive(db, uid, run.id, crash_event="step_running", crash_ordinal=1)
    assert outcome["crashed"] is True
    assert db.query(Approval).filter_by(run_id=run.id).count() == 0
    run_row = runs.get_run(db, run.id)
    runs.recover_on_startup(db, now=run_row.lease_until + timedelta(seconds=1))
    assert runs.get_run(db, run.id).status == "interrupted"

    assert runs.resume(db, uid, run.id, dispatch=False).status == "running"
    asked = executor.execute_run(db, run.id)
    # resume is never automatic for L2: it asks again instead of executing
    assert asked["status"] == "awaiting_approval"
    assert db.get(Task, task.id).due_date == today
    pending = db.query(Approval).filter(Approval.run_id == run.id, Approval.status == "pending").all()
    assert len(pending) == 1
    step = _steps_of(db, run.id)[0]
    assert step.status == "awaiting_approval"
    assert pending[0].inputs_hash == step.inputs_hash
    assert [(a.decision, a.outcome) for a in _audits_of(db, run.id)] == [("needs_approval", None)]


def test_l2_resume_with_valid_approval_runs_once_without_asking_again(db_session):
    db = db_session
    uid = _owner_id(db)
    _rule(db, "missed_task_recovery", 2)
    today = local_today()
    task = Task(user_id=uid, title="L2 approved resume probe", due_date=today, status="Not started")
    db.add(task)
    db.commit()
    target = (today + timedelta(days=1)).isoformat()
    run = runs.create_run(
        db,
        user_id=uid,
        workflow_key="missed_task_recovery",
        steps=[{"tool": "tasks.reschedule", "inputs": {"task_id": task.id, "due_date": target}}],
        template_version_hash=TEMPLATE,
    )
    # reach awaiting_approval and approve
    first = executor.execute_run(db, run.id)
    assert first["status"] == "awaiting_approval"
    approval = db.query(Approval).filter_by(run_id=run.id, status="pending").one()
    policy.approve_approval(db, uid, approval_id=approval.id, inputs_hash=approval.inputs_hash)
    assert runs.resume(db, uid, run.id, dispatch=False).status == "running"

    # crash while the approved step is in flight (step marked running)
    calls: list[str] = []
    original = policy._HANDLERS["tasks.reschedule"]
    policy._HANDLERS["tasks.reschedule"] = lambda s, c, p: (calls.append("run"), original(s, c, p))[1]
    try:
        executor._step_hook = _crashing_hook("step_running", 1)
        with pytest.raises(SimulatedCrash):
            executor.execute_run(db, run.id)
        executor._step_hook = None
        run_row = runs.get_run(db, run.id)
        assert run_row.status == "running" and run_row.lease_until is not None
        assert _steps_of(db, run.id)[0].status == "running"
        runs.recover_on_startup(db, now=run_row.lease_until + timedelta(seconds=1))
        db.expire_all()
        assert runs.get_run(db, run.id).status == "interrupted"
        assert _steps_of(db, run.id)[0].status == "pending"  # effect absent -> pending
        assert db.get(Approval, approval.id).status == "approved"  # approval kept

        # the approved step has a valid approval with the same inputs_hash: resume runs it
        assert runs.resume(db, uid, run.id, dispatch=False).status == "running"
        final = executor.execute_run(db, run.id)
    finally:
        policy._HANDLERS["tasks.reschedule"] = original
        executor._step_hook = None

    assert final["status"] == "completed"
    assert calls == ["run"]  # one handler execution, no re-prompt, no duplicate
    db.expire_all()
    assert db.get(Task, task.id).due_date == date.fromisoformat(target)
    approvals = db.query(Approval).filter_by(run_id=run.id).all()
    assert len(approvals) == 1 and approvals[0].status == "approved"
    assert approvals[0].inputs_json is None  # A-16 at terminal status
    allowed = [a for a in _audits_of(db, run.id) if a.outcome == "ok"]
    assert len(allowed) == 1
    assert allowed[0].inputs_hash == approvals[0].inputs_hash
    assert json.loads(allowed[0].refs_json)["approval_id"] == approvals[0].id
    assert audit.verify_chain(db, uid)["ok"] is True


def test_lease_is_renewed_at_each_step_boundary_and_released_at_terminal(db_session):
    db = db_session
    uid = _owner_id(db)
    run_id = _weekly_run(db, uid)
    observed: list[tuple[str, int, str | None, object]] = []

    def hook(session, event, step, run_row):
        current = runs.get_run(session, run_id)
        observed.append((event, int(step.ordinal), current.lease_owner, current.lease_until))

    executor._step_hook = hook
    report = executor.execute_run(db, run_id)
    executor._step_hook = None
    assert report["status"] == "completed"
    before = [o for o in observed if o[0] == "before_step"]
    after = [o for o in observed if o[0] == "after_step"]
    assert [o[1] for o in before] == [1, 2, 3] and [o[1] for o in after] == [1, 2, 3]
    assert all(o[2] for o in observed), "every boundary carries a lease owner"
    leases = [o[3] for o in observed if o[0] in ("before_step", "after_step")]
    assert all(lease is not None for lease in leases)
    # the lease end moves forward with each renewal at a boundary (A-12)
    assert leases == sorted(leases)
    assert leases[-1] > leases[0]
    final = runs.get_run(db, run_id)
    assert final.status == "completed" and final.lease_owner is None and final.lease_until is None


def _core_state(db) -> dict[str, Any]:
    """Data-table state a run can change (the tables L2 compensations restore)."""
    snapshot = _snapshot(db)
    return {
        key: snapshot[key]
        for key in (
            "tasks",
            "schedule_items",
            "plans",
            "learning_tasks",
            "documents",
            "document_tags",
            "tags",
        )
    }


@pytest.mark.parametrize(
    "workflow_key",
    # weekly_review's registered composition is L0/L1 only: it has no L2 step to compensate.
    sorted(k for k in WORKFLOW_STEP_COUNTS if k != "weekly_review"),
)
def test_gate9_l2_compensation_through_executor_paths_restores_prestate(tmp_path, workflow_key):
    """Every L2 step a run executed carries a verified result whose declared
    compensation (policy.compensate) restores the state that existed before the
    L2 steps ran (Gate 9, exercised through the executor's own results)."""
    db, _engine = _fresh_db(tmp_path, f"comp-{workflow_key}")
    steps_spec = _seed_workflow(db, workflow_key)
    uid = _owner_id(db)
    run = runs.create_run(db, user_id=uid, workflow_key=workflow_key, steps=steps_spec, template_version_hash=TEMPLATE)

    pre_l2: dict[str, Any] = {}

    def capture(session, event, step, run_row):
        if event == "before_step" and int(step.level or 0) >= 2 and "state" not in pre_l2:
            pre_l2["state"] = _core_state(session)

    executor._step_hook = capture
    try:
        for _ in range(20):
            report = executor.execute_run(db, run.id)
            if report["status"] == "awaiting_approval":
                assert _approve_pending(db, uid, run.id)
                runs.resume(db, uid, run.id, dispatch=False)
                continue
            break
    finally:
        executor._step_hook = None
    assert report["status"] == "completed"
    assert pre_l2, "the plan has at least one L2 step"

    run_row = runs.get_run(db, run.id)
    l2_steps = [s for s in _steps_of(db, run.id) if int(s.level or 0) >= 2]
    assert l2_steps == sorted(l2_steps, key=lambda s: int(s.ordinal))
    assert all(s.status == "done" and json.loads(s.verified_json)["ok"] is True for s in l2_steps)

    # compensate in reverse ordinal order (last side effect undone first), through policy
    for step in sorted(l2_steps, key=lambda s: -int(s.ordinal)):
        ctx = executor._ctx_for(run_row, step)
        inputs = json.loads(step.inputs_json)
        result = json.loads(step.result_json)
        comp = policy.compensate(db, ctx, step.tool, inputs, result)
        assert comp["ok"] is True and comp["compensated"] is True, (workflow_key, step.tool, comp)

    db.expire_all()
    for step in _steps_of(db, run.id):
        if int(step.level or 0) >= 2:
            assert step.status == "compensated"
    after = _core_state(db)
    diff = _snapshot_diff(after, pre_l2["state"])
    assert diff == [], (workflow_key, diff[:20])
    assert audit.verify_chain(db, uid)["ok"] is True
    db.close()


def test_recover_on_startup_callable_without_arguments(tmp_path, monkeypatch):
    """The app lifespan calls ``runs.recover_on_startup()`` with no arguments (integrator, A-18)."""
    import app.database as database_module

    db, _engine = _fresh_db(tmp_path, "noargs")
    uid = _owner_id(db)
    _rule(db, "weekly_review", 1)
    run = runs.create_run(
        db, user_id=uid, workflow_key="weekly_review", steps=[{"tool": "weekly.review", "inputs": {}}]
    )
    row = db.get(WorkflowRun, run.id)
    row.status = "running"
    row.lease_until = runs.utcnow() - timedelta(minutes=1)
    db.commit()
    run_id = run.id
    db.close()

    Session = sessionmaker(autocommit=False, autoflush=False, bind=_engine)
    monkeypatch.setattr(database_module, "SessionLocal", Session)
    summary = runs.recover_on_startup()
    assert summary["interrupted"] == [run_id]
    check = Session()
    try:
        assert check.get(WorkflowRun, run_id).status == "interrupted"
    finally:
        check.close()


# ---------------------------------------------------------------------------
# F2 (A-24): crash between claim_planning and planning -> running
# ---------------------------------------------------------------------------


def _stuck_planning_run(db, uid: int):
    return runs.create_run(
        db,
        user_id=uid,
        workflow_key="weekly_review",
        steps=[
            {"tool": "weekly.review", "inputs": {}},
            {"tool": "analytics.summary", "inputs": {}},
            {"tool": "weekly.draft_next", "inputs": {}},
        ],
        template_version_hash=TEMPLATE,
    )


def test_f2_crash_between_claim_planning_and_planning_to_running_is_recovered(db_session, monkeypatch):
    """F2/A-24: a crash after ``claim_planning`` and before ``planning -> running``
    must not wedge the single-run slot: startup recovery marks the stale planning
    run interrupted (error_code=planning_interrupted, lease cleared), the next
    queued run can start, and the recovered run can be resumed (or cancelled)."""
    db = db_session
    uid = _owner_id(db)
    _rule(db, "weekly_review", 1)
    r1 = _stuck_planning_run(db, uid)

    original_transition = runs.transition

    def crashing_transition(*args, **kwargs):
        if len(args) >= 3 and args[2] == "running" and kwargs.get("expected_from") == ("planning",):
            raise SimulatedCrash("crash between claim_planning and planning->running")
        return original_transition(*args, **kwargs)

    monkeypatch.setattr(runs, "transition", crashing_transition)
    with pytest.raises(SimulatedCrash):
        executor.execute_run(db, r1.id)
    monkeypatch.setattr(runs, "transition", original_transition)

    db.expire_all()
    stuck = runs.get_run(db, r1.id)
    assert stuck.status == "planning", "the crash window left the run in planning"
    assert stuck.lease_owner is None and stuck.lease_until is None

    # while stuck in planning the user's single-run slot is jammed
    r2 = _stuck_planning_run(db, uid)
    assert runs.claim_planning(db, r2.id) is False
    assert runs.get_run(db, r2.id).status == "queued"

    # startup recovery marks the stale planning run interrupted
    summary = runs.recover_on_startup(db, now=runs.utcnow())
    assert summary["interrupted"] == [r1.id]
    db.expire_all()
    recovered = runs.get_run(db, r1.id)
    assert recovered.status == "interrupted"
    assert recovered.error_code == "planning_interrupted"
    assert recovered.lease_owner is None and recovered.lease_until is None
    # no step was started by planning or recovery
    assert [s.status for s in _steps_of(db, r1.id)] == ["pending", "pending", "pending"]

    # the next queued run can start (slot freed)
    report = executor.execute_run(db, r2.id)
    assert report["status"] == "completed"
    assert runs.get_run(db, r2.id).status == "completed"

    # the recovered run can be resumed, then cancelled through the running edge
    resumed = runs.resume(db, uid, r1.id, dispatch=False)
    assert resumed.status == "running" and resumed.error_code is None
    cancelled = runs.cancel(db, uid, r1.id)
    assert cancelled.status == "cancelled"


def test_f2_a24_cancel_is_allowed_from_planning_and_a_live_lease_is_left_alone(db_session):
    """A-24 allows cancelling a run stuck in planning; a planning row with a live
    lease is not marked interrupted by recovery."""
    db = db_session
    uid = _owner_id(db)
    _rule(db, "weekly_review", 1)

    # cancel from planning is allowed and frees the slot
    planned = _stuck_planning_run(db, uid)
    assert runs.claim_planning(db, planned.id) is True
    cancelled = runs.cancel(db, uid, planned.id)
    assert cancelled.status == "cancelled"
    following = _stuck_planning_run(db, uid)
    assert runs.claim_planning(db, following.id) is True
    assert runs.cancel(db, uid, following.id).status == "cancelled"

    # a planning row with a live lease is not stale and is not interrupted
    live = _stuck_planning_run(db, uid)
    assert runs.claim_planning(db, live.id) is True
    row = db.get(WorkflowRun, live.id)
    row.lease_owner = "worker:live"
    row.lease_until = runs.utcnow() + timedelta(minutes=5)
    db.commit()
    summary = runs.recover_on_startup(db, now=runs.utcnow())
    assert live.id not in summary["interrupted"]
    db.expire_all()
    kept = runs.get_run(db, live.id)
    assert kept.status == "planning"
    assert kept.lease_owner == "worker:live" and kept.lease_until is not None
