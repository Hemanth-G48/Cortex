"""Phase 9 P9-C: workflow run executor.

Runs a plan step by step (PHASE9 §2.5, §2.8 step 7; A-12, A-13, A-14, decision 8):

* every tool invocation goes only through ``policy.invoke_tool`` — the executor
  never calls a tool handler directly and never decides a permission level;
* execution is submitted to the existing kb job executor
  (``services/kb/jobs.get_executor``). ``workflow_runs`` stays the source of
  truth; there is no second queue and no ``kb_jobs`` row is created;
* every ``workflow_runs`` write (status, lease, progress, tool_calls, error_code)
  goes through ``runs.py`` (A-13). Handlers return results and never set status;
* each step runs in its own short transaction (policy's unit transaction holds
  the idempotency lookup, the side effect, the ``action_audit`` append and the
  step status) and the executor holds no transaction across an ``invoke_tool``
  call (A-14 rule 2);
* the lease is renewed at every step boundary (A-12). A live lease held by a
  different worker defers this attempt instead of running beside it;
* one active run per user (concurrency 1): ``runs.claim_planning`` leaves a
  queued run queued while another run of the user is active;
* limits: 12 steps and 25 tool calls per run; loop detection fails the run with
  ``loop_detected`` when the same ``(tool, inputs_hash)`` would be called a
  third time in one run;
* final rule: the run is ``completed`` only when every mutating step (level >= 1)
  is ``done`` and carries a read-back verify with ``ok: true``; otherwise
  ``completed_with_skips`` (a skipped/rejected or unverified step) or ``failed``.
  Success is never reported without a verify result.

Retry backoff: a failed event-driven run retries 3 times with 1, 5 and 30 minute
waits (``EVENT_RETRY_BACKOFF_SECONDS`` / ``event_retry_delay_seconds``). Manual
retry uses ``runs.retry`` and is immediate. The due-time bookkeeping for events
lives with the event inbox (P9-D ``automation_events.next_attempt_at``).

``_step_hook`` is a test seam only (production leaves it None): it is called at
step boundaries so interruption after any step index, mid-step crashes, pause
and cancel between steps can be simulated deterministically.
"""

from __future__ import annotations

import json
import logging
from datetime import datetime
from typing import Any, Callable, Iterable, Mapping

from sqlalchemy import update
from sqlalchemy.orm import Session

from app.models.kb.autonomy import ActionAudit, WorkflowRun, WorkflowStep
from app.services.autonomy import audit, policy, registry, runs

logger = logging.getLogger(__name__)

MAX_STEPS = runs.MAX_STEPS
MAX_TOOL_CALLS = runs.MAX_TOOL_CALLS
LOOP_THRESHOLD = runs.LOOP_THRESHOLD

#: Backoff before an event-driven retry: 1, 5 and 30 minutes (PHASE9 §2.5).
EVENT_RETRY_BACKOFF_MINUTES: tuple[int, ...] = (1, 5, 30)
EVENT_RETRY_BACKOFF_SECONDS: tuple[int, ...] = tuple(m * 60 for m in EVENT_RETRY_BACKOFF_MINUTES)
MAX_EVENT_RETRY_ATTEMPTS = 3

#: Test seam only: ``hook(db, event, step, run)``; events are "before_step",
#: "step_running" and "after_step". Production leaves this None.
_step_hook: Callable[[Session, str, WorkflowStep, WorkflowRun], None] | None = None


def _call_hook(db: Session, event: str, step: WorkflowStep, run: WorkflowRun | None) -> None:
    hook = _step_hook
    if hook is not None and run is not None:
        hook(db, event, step, run)


def event_retry_delay_seconds(attempt: int) -> int | None:
    """Wait before event-driven retry ``attempt`` (1..3): 60, 300, 1800 seconds.

    Returns None when no retry is allowed (an event-driven run gets 3 attempts;
    manual retry via ``runs.retry`` is immediate and uses no backoff).
    """
    if not isinstance(attempt, int) or attempt < 1 or attempt > MAX_EVENT_RETRY_ATTEMPTS:
        return None
    return EVENT_RETRY_BACKOFF_SECONDS[attempt - 1]


# ---------------------------------------------------------------------------
# Small helpers
# ---------------------------------------------------------------------------


def _json(value: Any) -> str | None:
    if value is None:
        return None
    return json.dumps(value, sort_keys=True, default=str, ensure_ascii=False)


def _json_loads(raw: Any) -> Any:
    if not isinstance(raw, str):
        return raw
    try:
        return json.loads(raw)
    except (ValueError, TypeError):
        return None


def _load_steps(db: Session, run_id: int) -> list[WorkflowStep]:
    return (
        db.query(WorkflowStep)
        .filter(WorkflowStep.run_id == run_id)
        .order_by(WorkflowStep.ordinal.asc(), WorkflowStep.id.asc())
        .populate_existing()
        .all()
    )


def _reload_step(db: Session, step_id: int) -> WorkflowStep | None:
    return (
        db.query(WorkflowStep)
        .filter(WorkflowStep.id == step_id)
        .populate_existing()
        .first()
    )


def _next_step(db: Session, run_id: int) -> WorkflowStep | None:
    """First step (by ordinal) that is not done, skipped or compensated."""
    finished = ("done", "skipped", "compensated")
    for step in _load_steps(db, run_id):
        if step.status not in finished:
            return step
    return None


def _verified_ok(step: WorkflowStep) -> bool:
    parsed = _json_loads(step.verified_json)
    return isinstance(parsed, dict) and bool(parsed.get("ok"))


def _step_error_code(step: WorkflowStep) -> str | None:
    result = _json_loads(step.result_json)
    if isinstance(result, dict) and result.get("error_code"):
        return str(result["error_code"])
    verified = _json_loads(step.verified_json)
    if isinstance(verified, dict) and not bool(verified.get("ok")):
        return "verify_failed"
    return None


def _step_inputs(step: WorkflowStep) -> dict[str, Any]:
    parsed = _json_loads(step.inputs_json)
    return dict(parsed) if isinstance(parsed, dict) else {}


def _ctx_for(run: WorkflowRun, step: WorkflowStep) -> policy.ToolContext:
    return policy.ToolContext(
        user_id=int(run.user_id),
        workflow_key=run.workflow_key,
        actor=runs.actor_for_trigger(run.trigger),
        run_id=int(run.id),
        step_id=int(step.id),
        ordinal=int(step.ordinal),
        template_version_hash=step.template_version_hash,
    )


def _prior_identical_calls(db: Session, run_id: int, step: WorkflowStep) -> int:
    """Prior invocations of the same ``(tool, inputs_hash)`` in this run."""
    rows = (
        db.query(WorkflowStep.status, WorkflowStep.attempts)
        .filter(
            WorkflowStep.run_id == run_id,
            WorkflowStep.id != step.id,
            WorkflowStep.tool == step.tool,
            WorkflowStep.inputs_hash == step.inputs_hash,
        )
        .all()
    )
    return sum(
        1
        for status, attempts in rows
        if int(attempts or 0) > 0 or status in ("done", "failed", "running")
    )


# ---------------------------------------------------------------------------
# Step status writes (workflow_steps only; workflow_runs is runs.py's job)
# ---------------------------------------------------------------------------


def _mark_step_running(db: Session, step: WorkflowStep, *, now: datetime) -> bool:
    """``pending|awaiting_approval -> running`` at the step boundary.

    Its own short transaction, so a crash leaves the step ``running`` for startup
    recovery to verify (effect present -> done; absent -> pending).
    """
    started_at = step.started_at or now

    def fn() -> int:
        result = db.execute(
            update(WorkflowStep)
            .where(
                WorkflowStep.id == step.id,
                WorkflowStep.status.in_(("pending", "awaiting_approval")),
            )
            .values(status="running", started_at=started_at, finished_at=None)
            .execution_options(synchronize_session=False)
        )
        return int(result.rowcount or 0)

    return runs.write_unit(db, fn) == 1


def _mark_step_failed(
    db: Session,
    step: WorkflowStep,
    *,
    error_code: str,
    decision: str | None = None,
    now: datetime,
) -> bool:
    """Fail a step that policy did not fail (denied/invalid/limit, loop or call limit)."""
    data: dict[str, Any] = {"error_code": error_code}
    if decision is not None:
        data["decision"] = decision

    def fn() -> int:
        result = db.execute(
            update(WorkflowStep)
            .where(
                WorkflowStep.id == step.id,
                WorkflowStep.status.in_(("pending", "awaiting_approval", "running")),
            )
            .values(status="failed", finished_at=now, result_json=_json(data))
            .execution_options(synchronize_session=False)
        )
        return int(result.rowcount or 0)

    return runs.write_unit(db, fn) == 1


# ---------------------------------------------------------------------------
# Final report
# ---------------------------------------------------------------------------


def _step_report(db: Session, run: WorkflowRun, step: WorkflowStep) -> dict[str, Any]:
    verified = _json_loads(step.verified_json)
    audit_ids = [
        int(audit_id)
        for (audit_id,) in db.query(ActionAudit.id)
        .filter(ActionAudit.run_id == run.id, ActionAudit.step_id == step.id)
        .order_by(ActionAudit.seq.asc(), ActionAudit.id.asc())
        .all()
    ]
    return {
        "step_id": int(step.id),
        "ordinal": int(step.ordinal),
        "tool": step.tool,
        "level": int(step.level or 0),
        "status": step.status,
        "attempts": int(step.attempts or 0),
        "verified_ok": _verified_ok(step),
        "verified": verified if isinstance(verified, dict) else None,
        "audit_ids": audit_ids,
    }


def _report(
    db: Session,
    run: WorkflowRun | None,
    *,
    deferred: bool = False,
    reason: str | None = None,
) -> dict[str, Any]:
    """Final (or stop-point) report: run state plus every step with its evidence ids."""
    if run is None:
        return {
            "run_id": None,
            "workflow_key": None,
            "status": None,
            "error_code": None,
            "progress": 0,
            "step_count": 0,
            "tool_calls": 0,
            "deferred": bool(deferred),
            "reason": reason,
            "steps": [],
        }
    steps = _load_steps(db, int(run.id))
    return {
        "run_id": int(run.id),
        "workflow_key": run.workflow_key,
        "status": run.status,
        "error_code": run.error_code,
        "progress": int(run.progress or 0),
        "step_count": int(run.step_count or 0),
        "tool_calls": int(run.tool_calls or 0),
        "deferred": bool(deferred),
        "reason": reason,
        "steps": [_step_report(db, run, step) for step in steps],
    }


# ---------------------------------------------------------------------------
# Limit failures (Gate 8 audit vocabulary: decision "limit")
# ---------------------------------------------------------------------------


def _append_limit_audit(
    db: Session,
    run: WorkflowRun,
    step: WorkflowStep | None,
    *,
    reason: str,
    now: datetime,
    extra: Mapping[str, Any] | None = None,
) -> int | None:
    """Append one ``action_audit`` row with decision=limit for a run limit (ids only)."""
    if step is None:
        return None
    spec = registry.get(step.tool)
    ctx = _ctx_for(run, step)
    refs: dict[str, Any] = {"reason": reason}
    if extra:
        refs.update(dict(extra))

    def fn() -> int:
        row = audit.append(
            db,
            user_id=int(run.user_id),
            actor=ctx.actor,
            tool=step.tool,
            decision="limit",
            outcome=None,
            run_id=int(run.id),
            step_id=int(step.id),
            level=int(spec.level) if spec is not None else None,
            inputs_hash=step.inputs_hash,
            refs=refs,
            now=now,
        )
        return int(row.id)

    try:
        return int(runs.write_unit(db, fn))
    except Exception:  # noqa: BLE001 - auditing a limit must not hide the run failure
        logger.exception("could not append action_audit limit row for run %s", run.id)
        return None


def _limit_fail(
    db: Session, run: WorkflowRun, step: WorkflowStep, reason: str, now: datetime
) -> dict[str, Any]:
    _append_limit_audit(db, run, step, reason=reason, now=now)
    if step.status not in ("done", "skipped", "failed", "compensated"):
        _mark_step_failed(db, step, error_code=reason, decision="limit", now=now)
        runs.refresh_progress(db, int(run.id), now=now)
    return _finish_failed(db, int(run.id), int(run.user_id), reason, now)


# ---------------------------------------------------------------------------
# Finalisation: verifying -> completed | completed_with_skips | failed
# ---------------------------------------------------------------------------


def _final_verdict(steps: Iterable[WorkflowStep]) -> tuple[str, str | None]:
    """Decide the terminal status from the step rows (never success without verify).

    * any failed step -> ``failed`` with its error code;
    * any mutating step (level >= 1) that is not ``done`` with ``verified.ok``
      -> ``completed_with_skips`` (``verify_incomplete``);
    * any step not done/skipped -> ``completed_with_skips`` (``step_not_done``);
    * any skipped step (for example a rejected approval) -> ``completed_with_skips``;
    * otherwise -> ``completed``.
    """
    step_list = list(steps)
    for step in step_list:
        if step.status == "failed":
            return "failed", (_step_error_code(step) or "step_failed")
    mutating = [s for s in step_list if int(s.level or 0) >= 1]
    for step in mutating:
        # A rejected (skipped) mutating step is a recorded skip, not an unverified success.
        if step.status == "skipped":
            continue
        if step.status != "done" or not _verified_ok(step):
            return "completed_with_skips", "verify_incomplete"
    for step in step_list:
        if step.status not in ("done", "skipped"):
            return "completed_with_skips", "step_not_done"
    if any(s.status == "skipped" for s in step_list):
        return "completed_with_skips", None
    return "completed", None


def _finish(db: Session, run_id: int, now: datetime) -> dict[str, Any]:
    """Complete the step loop: run -> verifying -> terminal, then report."""
    run = runs.get_run(db, run_id)
    if run is None:
        return _report(db, None)
    steps = _load_steps(db, run_id)
    verdict, error_code = _final_verdict(steps)
    ok = runs.complete_run(
        db, run_id, verdict, user_id=int(run.user_id), error_code=error_code, now=now
    )
    if not ok:
        # status changed concurrently (for example cancelled): report the actual state
        return _report(db, runs.get_run(db, run_id))
    runs.refresh_progress(db, run_id, now=now)
    return _report(db, runs.get_run(db, run_id))


def _finish_failed(db: Session, run_id: int, user_id: int, error_code: str, now: datetime) -> dict[str, Any]:
    ok = runs.complete_run(db, run_id, "failed", user_id=user_id, error_code=error_code, now=now)
    if not ok:
        return _report(db, runs.get_run(db, run_id))
    runs.refresh_progress(db, run_id, now=now)
    return _report(db, runs.get_run(db, run_id))


# ---------------------------------------------------------------------------
# Execution loop
# ---------------------------------------------------------------------------


def _boundary_stop(
    db: Session, run: WorkflowRun | None, owner: str, now: datetime
) -> dict[str, Any] | None:
    """Check the run at a step boundary; returns a report when the executor must stop."""
    if run is None:
        return _report(db, None, reason="missing")
    if run.status == "paused":
        # Cooperative pause: release our lease, then look again. If the owner
        # resumed the run while we were stopping, reacquire and keep going.
        runs.release_lease(db, int(run.id), owner=owner, now=now)
        reloaded = runs.get_run(db, int(run.id)) or run
        if reloaded.status == "running":
            if runs.acquire_lease(db, int(run.id), owner=owner, now=now):
                return None
            return _report(db, reloaded, deferred=True, reason="lease_live")
        return _report(db, reloaded)
    if run.status != "running":
        # cancelled (checked before every step), awaiting_approval, interrupted,
        # or a terminal status: start nothing further.
        return _report(db, run)
    if run.lease_owner != owner:
        return _report(db, run, deferred=True, reason="lease_lost")
    return None


def _execute_running(db: Session, run_id: int, owner: str) -> dict[str, Any]:
    while True:
        now = runs.utcnow()
        run = runs.get_run(db, run_id)
        stop = _boundary_stop(db, run, owner, now)
        if stop is not None:
            return stop
        assert run is not None

        # The lease is renewed at every step boundary (A-12).
        if not runs.renew_lease(db, run_id, owner=owner, now=runs.utcnow()):
            return _report(db, runs.get_run(db, run_id), deferred=True, reason="lease_lost")
        run = runs.get_run(db, run_id)
        stop = _boundary_stop(db, run, owner, runs.utcnow())
        if stop is not None:
            return stop
        assert run is not None

        step = _next_step(db, run_id)
        if step is None:
            return _finish(db, run_id, runs.utcnow())
        if step.status == "failed":
            # A step already failed before this attempt (for example lease_live): fail the run.
            return _finish_failed(
                db, run_id, int(run.user_id), (_step_error_code(step) or "step_failed"), runs.utcnow()
            )
        if step.status == "running":
            # Defensive: an in-flight step from a worker that is not this execution.
            return _finish_failed(db, run_id, int(run.user_id), "step_unresolved", runs.utcnow())

        # Limits (12 steps validated at planning; 25 tool calls; loop threshold 3).
        if int(run.tool_calls or 0) >= MAX_TOOL_CALLS:
            return _limit_fail(db, run, step, "tool_call_limit", runs.utcnow())
        if _prior_identical_calls(db, run_id, step) >= LOOP_THRESHOLD - 1:
            return _limit_fail(db, run, step, "loop_detected", runs.utcnow())

        _call_hook(db, "before_step", step, run)
        run = runs.get_run(db, run_id) or run
        stop = _boundary_stop(db, run, owner, runs.utcnow())
        if stop is not None:
            return stop

        if not _mark_step_running(db, step, now=runs.utcnow()):
            # The step changed under us (for example already done): re-evaluate.
            continue
        step = _reload_step(db, step.id) or step
        _call_hook(db, "step_running", step, runs.get_run(db, run_id) or run)

        ctx = _ctx_for(run, step)
        inputs = _step_inputs(step)
        result = policy.invoke_tool(db, ctx, step.tool, inputs)
        runs.increment_tool_calls(db, run_id, 1, now=runs.utcnow())
        runs.refresh_progress(db, run_id)

        if result.decision == "needs_approval":
            # running <-> awaiting_approval: stop; resume() is called after approval.
            runs.transition(
                db, run_id, "awaiting_approval", expected_from=("running",), clear_lease=True
            )
            return _report(db, runs.get_run(db, run_id))

        if result.decision == "allowed" and result.ok:
            done_step = _reload_step(db, step.id)
            _call_hook(
                db,
                "after_step",
                done_step if done_step is not None else step,
                runs.get_run(db, run_id) or run,
            )
            continue

        # Denied / invalid / limit decision or handler_error / verify_failed: the run fails.
        error_code = result.reason or "step_failed"
        current_step = _reload_step(db, step.id) or step
        if current_step.status != "failed":
            _mark_step_failed(
                db, current_step, error_code=error_code, decision=result.decision, now=runs.utcnow()
            )
            runs.refresh_progress(db, run_id)
        return _finish_failed(db, run_id, int(run.user_id), error_code, runs.utcnow())


def execute_run(
    db: Session,
    run_id: int,
    *,
    owner: str | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Drive one run until it stops; returns the final (or stop-point) report.

    Stop points: terminal status, ``awaiting_approval`` (an L2+ step needs an
    approval), ``paused``/``cancelled`` (cooperative, checked between steps),
    ``interrupted``, or deferred because another active run of the user holds the
    slot or another worker holds a live lease.
    """
    now = now or runs.utcnow()
    run = runs.get_run(db, run_id)
    if run is None:
        raise LookupError(f"workflow run not found: {run_id}")
    owner = owner or runs.new_lease_owner()

    # queued -> planning (one active run per user; a busy user leaves the run queued)
    if run.status == "queued":
        if not runs.claim_planning(db, run_id, now=now):
            return _report(db, runs.get_run(db, run_id), deferred=True, reason="queued_behind_active_run")
        run = runs.get_run(db, run_id)
        assert run is not None

    # planning -> running, after validating the plan against the run limits
    if run.status == "planning":
        steps = _load_steps(db, run_id)
        plan_error: str | None = None
        if not steps:
            plan_error = "empty_plan"
        elif len(steps) > MAX_STEPS:
            plan_error = "step_limit"
        if plan_error is not None:
            if not runs.transition(db, run_id, "running", expected_from=("planning",), now=now):
                return _report(db, runs.get_run(db, run_id))
            if plan_error == "step_limit":
                _append_limit_audit(
                    db,
                    run,
                    steps[MAX_STEPS],
                    reason="step_limit",
                    now=now,
                    extra={"step_count": len(steps), "limit": MAX_STEPS},
                )
            return _finish_failed(db, run_id, int(run.user_id), plan_error, now)
        if not runs.transition(db, run_id, "running", expected_from=("planning",), now=now):
            return _report(db, runs.get_run(db, run_id))
        run = runs.get_run(db, run_id)
        assert run is not None

    if run.status != "running":
        return _report(db, run)

    # A live lease owned by another worker: do not run beside it (A-12).
    if runs.lease_is_live(run, now) and run.lease_owner != owner:
        return _report(db, run, deferred=True, reason="lease_live")

    if not runs.acquire_lease(db, run_id, owner=owner, now=now):
        return _report(db, runs.get_run(db, run_id), deferred=True, reason="lease_busy")

    return _execute_running(db, run_id, owner)


# ---------------------------------------------------------------------------
# Dispatch to the existing kb job executor (§2.5: no second queue)
# ---------------------------------------------------------------------------


def run_in_new_session(run_id: int) -> dict[str, Any] | None:
    """Worker body: open the app session factory, execute the run, close."""
    from app.database import SessionLocal  # local import: keep engine out of module import

    db = SessionLocal()
    try:
        return execute_run(db, run_id)
    except Exception:  # noqa: BLE001 - a worker thread must never crash silently
        logger.exception("workflow run %s crashed in the job executor", run_id)
        return None
    finally:
        db.close()


def dispatch_run(run_id: int, *, db: Session | None = None) -> str:
    """Submit a run to the existing kb job executor, or inline in sync/test mode.

    Mirrors ``services/kb/jobs._dispatch``: under pytest / ``KB_JOBS_SYNC`` the
    run executes inline (on ``db`` when supplied, so tests using the in-memory
    session stay hermetic); otherwise it is submitted to
    ``services/kb/jobs.get_executor()`` with a fresh session per worker.
    """
    from app.services.kb import jobs

    if jobs.sync_mode():
        if db is not None:
            execute_run(db, run_id)
        else:
            run_in_new_session(run_id)
        return "inline"
    jobs.get_executor().submit(run_in_new_session, run_id)
    return "submitted"


__all__ = [
    "EVENT_RETRY_BACKOFF_MINUTES",
    "EVENT_RETRY_BACKOFF_SECONDS",
    "LOOP_THRESHOLD",
    "MAX_EVENT_RETRY_ATTEMPTS",
    "MAX_STEPS",
    "MAX_TOOL_CALLS",
    "dispatch_run",
    "event_retry_delay_seconds",
    "execute_run",
    "run_in_new_session",
]
