"""Phase 9 P9-C: workflow run status machine, leases, controls and startup recovery.

PHASE9 §2.5; amendments A-12 (lease renewed per step; a live lease blocks a second
attempt), A-13 (``runs.py`` is the SOLE writer of ``workflow_runs.status`` and of
the other ``workflow_runs`` columns), A-14 rule 6 (status changes use a checked
conditional ``UPDATE ... WHERE status IN (allowed sources)``, never an upsert) and
A-16 (``approvals.inputs_json`` is cleared to NULL at a terminal run status).

State machine (exactly §2.5)::

    queued -> planning -> (awaiting_approval <-> running) -> verifying
           -> completed | completed_with_skips | failed
    planning -> interrupted       (startup recovery; A-24 crash-window edge)
    planning -> cancelled         (A-24: cancel a run stuck in planning)
    running <-> paused
    running -> cancelled          (cooperative: checked between steps)
    queued -> cancelled           (A-21: queued event runs cancelled when a rule is disabled)
    failed -> queued              (retry: only steps not done run again)
    running -> interrupted        (startup recovery)
    interrupted -> running        (user Resume; L2 steps ask again unless approved)

Interrupted runs are never resumed automatically. ``recover_on_startup`` marks
crashed runs (``running`` with an expired/absent lease, and stale ``planning``
runs with no live lease) as ``interrupted`` and
resolves the step that was in flight: its verify function decides whether the
effect is present (step ``done`` with the recorded result) or absent (step back
to ``pending``). A lease still in the future means a previous worker may be
alive: recovery does not start that run's steps; it records ``error_code =
lease_live`` and fails the in-flight step with ``error_code=lease_live`` instead
of running beside it. A stale ``planning`` run (crashed between
``claim_planning`` and ``planning -> running``) has no lease and is marked
``interrupted`` with ``error_code=planning_interrupted`` and its lease cleared
(A-24), freeing the user's single-run slot and leaving the run resumable or
cancellable.

Terminal statuses (A-16 clearing, ``RUN_TERMINAL_STATUSES``): ``completed``,
``completed_with_skips``, ``failed`` and ``cancelled``. ``interrupted`` is not
terminal: the user resumes it.

Limits: 12 steps and 25 tool calls per run; loop threshold 3 identical
``(tool, inputs_hash)`` calls (enforced by ``executor.py``; the constants live
here because run creation validates the step count).

No model call is made here and no transaction is held across an ``invoke_tool``
call (the executor invokes tools outside any transaction owned by this module).
"""

from __future__ import annotations

import json
import os
import threading
import time
import uuid
from datetime import datetime, timedelta
from typing import Any, Callable, Iterable, Mapping

from sqlalchemy import or_, update
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.models.kb.autonomy import WorkflowRun, WorkflowStep
from app.services.autonomy import audit, policy, registry

# ---------------------------------------------------------------------------
# Frozen vocabulary and transition table (§2.5)
# ---------------------------------------------------------------------------

#: Terminal run statuses. ``approvals.inputs_json`` is cleared when a run reaches one (A-16).
#: ``interrupted`` is NOT terminal: the user resumes it (Resume in the Automation Centre).
RUN_TERMINAL_STATUSES: tuple[str, ...] = (
    "completed",
    "completed_with_skips",
    "failed",
    "cancelled",
)

#: Non-terminal, non-queued statuses that occupy the user's single active-run slot (concurrency 1).
RUN_ACTIVE_STATUSES: tuple[str, ...] = (
    "planning",
    "awaiting_approval",
    "running",
    "paused",
    "verifying",
)

#: Allowed status transitions (§2.5). Every edge below is listed in §2.5; the
#: only reverse edge added is ``interrupted -> running`` for the user Resume of an
#: interrupted run (the brief: "The user sees interrupted runs with Resume").
#: A-21 adds ``queued -> cancelled`` so disabling a rule cancels queued event
#: runs directly (``cancel_queued`` / ``cancel``), leaving done/dead history.
#: A-24 adds the ``planning`` crash-window exits: ``planning -> interrupted``
#: (startup recovery between ``claim_planning`` and ``planning -> running``) and
#: ``planning -> cancelled`` (the user can cancel a run stuck in planning).
RUN_TRANSITIONS: dict[str, tuple[str, ...]] = {
    "queued": ("planning", "cancelled"),
    "planning": ("awaiting_approval", "running", "cancelled", "interrupted"),
    "awaiting_approval": ("running",),
    "running": ("paused", "awaiting_approval", "verifying", "cancelled", "interrupted"),
    "paused": ("running",),
    "verifying": ("completed", "completed_with_skips", "failed"),
    "interrupted": ("running",),
    "failed": ("queued",),
    "completed": (),
    "completed_with_skips": (),
    "cancelled": (),
}

#: Reverse index: target status -> the statuses it may legally come from.
RUN_SOURCE_STATUSES: dict[str, tuple[str, ...]] = {
    target: tuple(source for source, dests in RUN_TRANSITIONS.items() if target in dests)
    for target in RUN_TRANSITIONS
}

#: Lease time-to-live; renewed at every step boundary (A-12).
LEASE_TTL_SECONDS = 300

#: Run limits (PHASE9 §2.5, owner decision 8): 12 steps and 25 tool calls per run;
#: loop detection fires when the same (tool, inputs_hash) would be called a third time.
MAX_STEPS = 12
MAX_TOOL_CALLS = 25
LOOP_THRESHOLD = 3

#: A-14 retry waits for a locked SQLite unit: 3 retries with 0.2 / 0.8 / 3.2 s waits
#: (4 attempts in total, matching the report's "3 attempts, waits 0.2 s, 0.8 s, 3.2 s").
RETRY_DELAYS: tuple[float, ...] = policy.RETRY_DELAYS

#: Audit actor for tool invocations made by the executor of a run, by run trigger.
_TRIGGER_ACTORS: dict[str, str] = {
    "user": "planner",
    "event": "event",
    "schedule": "scheduler",
}

_UNSET = object()


# ---------------------------------------------------------------------------
# Errors
# ---------------------------------------------------------------------------


class RunTransitionError(Exception):
    """A requested run status transition is not allowed from the run's current status."""

    status_code = 409

    def __init__(
        self,
        run_id: int | None,
        from_status: str | None,
        to_status: str | None,
        reason: str = "transition_not_allowed",
    ) -> None:
        super().__init__(f"run {run_id}: cannot transition {from_status!r} -> {to_status!r} ({reason})")
        self.run_id = run_id
        self.from_status = from_status
        self.to_status = to_status
        self.reason = reason


class RunLimitError(ValueError):
    """A run's plan exceeds an execution limit (for example more than 12 steps)."""


# ---------------------------------------------------------------------------
# Small helpers
# ---------------------------------------------------------------------------


def utcnow() -> datetime:
    """Naive UTC now, matching the rest of the backend (SQLite-friendly)."""
    return audit.utcnow()


def actor_for_trigger(trigger: str | None) -> str:
    """Audit actor recorded for tools invoked by this run (closed vocabulary)."""
    return _TRIGGER_ACTORS.get(str(trigger or ""), "planner")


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


def _is_locked(exc: OperationalError) -> bool:
    return "database is locked" in f"{exc} {getattr(exc, 'orig', '')}".lower()


def _retry_locked(fn: Callable[[], Any], delays: tuple[float, ...] = RETRY_DELAYS) -> Any:
    """Retry the whole idempotent unit on ``OperationalError: database is locked`` only (A-14)."""
    last: OperationalError | None = None
    for attempt in range(len(delays) + 1):
        try:
            return fn()
        except OperationalError as exc:
            if not _is_locked(exc):
                raise
            last = exc
            if attempt < len(delays):
                time.sleep(delays[attempt])
    assert last is not None
    raise last


def write_unit(db: Session, fn: Callable[[], Any]) -> Any:
    """Run ``fn`` as one short ``BEGIN IMMEDIATE`` write unit, retried on lock (A-14).

    ``fn`` must be all-or-nothing and idempotent (an ``invoke_tool`` unit holds the
    idempotency lookup, the side effect, the audit append and the step status; the
    run-level units here are single conditional updates). Rolls back on any error
    and commits once when it opened the transaction. When a caller-owned
    transaction is already open (``started=False``) this joins it without
    committing, rolling back or retrying: an error propagates so the owner decides
    (F5).
    """

    def attempt() -> Any:
        started = audit.begin_immediate(db)
        try:
            value = fn()
            if started:
                db.commit()
            return value
        except Exception:
            if started:
                db.rollback()
            raise

    if audit._in_transaction(db):
        # Caller owns the transaction: no rollback and no retry here (F5).
        return attempt()
    return _retry_locked(attempt)


# ---------------------------------------------------------------------------
# Conditional status updates (the only place workflow_runs.status is written)
# ---------------------------------------------------------------------------


def _update_status(
    db: Session,
    run_id: int,
    to_status: str,
    allowed_from: Iterable[str],
    *,
    user_id: int | None = None,
    now: datetime | None = None,
    error_code: Any = _UNSET,
    clear_lease: bool = False,
) -> int:
    """Conditional ``UPDATE workflow_runs SET status=... WHERE status IN (...)``.

    Returns the row count (1 when the transition happened). Never an upsert: a
    transition must be checked (A-14 rule 6).
    """
    values: dict[str, Any] = {"status": to_status, "updated_at": now or utcnow()}
    if error_code is not _UNSET:
        values["error_code"] = error_code
    if clear_lease:
        values["lease_owner"] = None
        values["lease_until"] = None
    stmt = (
        update(WorkflowRun)
        .where(WorkflowRun.id == run_id, WorkflowRun.status.in_(tuple(allowed_from)))
        .values(**values)
        .execution_options(synchronize_session=False)
    )
    if user_id is not None:
        stmt = stmt.where(WorkflowRun.user_id == user_id)
    result = db.execute(stmt)
    return int(result.rowcount or 0)


def _allowed_sources(to_status: str, expected_from: Iterable[str] | None = None) -> tuple[str, ...]:
    sources = RUN_SOURCE_STATUSES.get(to_status, ())
    if expected_from is None:
        return sources
    wanted = set(expected_from)
    return tuple(source for source in sources if source in wanted)


def _run_user_id(db: Session, run_id: int) -> int | None:
    row = db.query(WorkflowRun.user_id).filter(WorkflowRun.id == run_id).first()
    return int(row[0]) if row is not None and row[0] is not None else None


def transition(
    db: Session,
    run_id: int,
    to_status: str,
    *,
    user_id: int | None = None,
    expected_from: Iterable[str] | None = None,
    now: datetime | None = None,
    error_code: Any = _UNSET,
    clear_lease: bool = False,
) -> bool:
    """Atomically transition ``run_id`` to ``to_status`` when the table allows it.

    ``expected_from`` narrows the legal source statuses (for example ``("running",)``
    for cancel). Returns True when exactly one row changed. A terminal target
    clears ``approvals.inputs_json`` for the run while keeping ``inputs_hash`` (A-16).
    """
    if to_status not in RUN_TRANSITIONS:
        raise ValueError(f"unknown run status: {to_status!r}")
    allowed_from = _allowed_sources(to_status, expected_from)
    if not allowed_from:
        return False
    now = now or utcnow()

    def fn() -> int:
        return _update_status(
            db,
            run_id,
            to_status,
            allowed_from,
            user_id=user_id,
            now=now,
            error_code=error_code,
            clear_lease=clear_lease,
        )

    count = write_unit(db, fn)
    if count == 1 and to_status in RUN_TERMINAL_STATUSES:
        uid = user_id if user_id is not None else _run_user_id(db, run_id)
        if uid is not None:
            policy.clear_run_approval_inputs(db, uid, run_id)  # A-16
    return count == 1


def complete_run(
    db: Session,
    run_id: int,
    final_status: str,
    *,
    user_id: int | None = None,
    error_code: Any = _UNSET,
    now: datetime | None = None,
) -> bool:
    """``running -> verifying -> <final_status>`` as one atomic unit (§2.5).

    Both conditional updates run in one short transaction, so a crash leaves the
    run ``running`` (with its lease) for startup recovery instead of stuck in the
    intermediate ``verifying`` status. Clears approvals inputs at the terminal
    status (A-16) and the lease.
    """
    if final_status not in ("completed", "completed_with_skips", "failed"):
        raise ValueError(f"not a verification outcome: {final_status!r}")
    now = now or utcnow()

    def fn() -> bool:
        first = _update_status(db, run_id, "verifying", ("running",), user_id=user_id, now=now)
        if first != 1:
            return False
        second = _update_status(
            db,
            run_id,
            final_status,
            ("verifying",),
            user_id=user_id,
            now=now,
            error_code=error_code,
            clear_lease=True,
        )
        return second == 1

    ok = bool(write_unit(db, fn))
    if ok:
        uid = user_id if user_id is not None else _run_user_id(db, run_id)
        if uid is not None:
            policy.clear_run_approval_inputs(db, uid, run_id)  # A-16
    return ok


def claim_planning(db: Session, run_id: int, *, user_id: int | None = None, now: datetime | None = None) -> bool:
    """Claim a queued run for execution: ``queued -> planning`` under concurrency 1.

    One active run per user (PHASE9 §2.5): when another run of the same user is
    already active (planning, awaiting_approval, running, paused, verifying) the
    queued run stays ``queued`` and this returns False. The check and the
    conditional update are one ``BEGIN IMMEDIATE`` unit, so two workers cannot
    both claim two runs of the same user.
    """
    now = now or utcnow()

    def fn() -> bool:
        run = (
            db.query(WorkflowRun)
            .filter(WorkflowRun.id == run_id)
            .populate_existing()
            .first()
        )
        if run is None or run.status != "queued":
            return False
        if user_id is not None and int(run.user_id) != int(user_id):
            return False
        other = (
            db.query(WorkflowRun.id)
            .filter(
                WorkflowRun.user_id == run.user_id,
                WorkflowRun.id != run_id,
                WorkflowRun.status.in_(RUN_ACTIVE_STATUSES),
            )
            .first()
        )
        if other is not None:
            return False
        count = _update_status(db, run_id, "planning", ("queued",), user_id=run.user_id, now=now)
        return count == 1

    return bool(write_unit(db, fn))


# ---------------------------------------------------------------------------
# Leases (A-12): renewed at each step boundary by the executor
# ---------------------------------------------------------------------------


def new_lease_owner(prefix: str = "worker") -> str:
    """Unique lease owner token for one execution attempt."""
    return f"{prefix}:{os.getpid()}:{threading.get_ident()}:{uuid.uuid4().hex[:8]}"


def lease_is_live(run: WorkflowRun, now: datetime | None = None) -> bool:
    """True when the run's lease ends in the future: a previous worker may be alive."""
    return run is not None and run.lease_until is not None and run.lease_until > (now or utcnow())


def acquire_lease(
    db: Session,
    run_id: int,
    *,
    owner: str,
    now: datetime | None = None,
    ttl_seconds: int = LEASE_TTL_SECONDS,
) -> bool:
    """Take the run lease when the run is ``running`` and the lease is free, expired or ours."""
    now = now or utcnow()
    owner = str(owner)[:120]
    values = {
        "lease_owner": owner,
        "lease_until": now + timedelta(seconds=ttl_seconds),
        "updated_at": now,
    }

    def fn() -> int:
        result = db.execute(
            update(WorkflowRun)
            .where(
                WorkflowRun.id == run_id,
                WorkflowRun.status == "running",
                or_(
                    WorkflowRun.lease_until.is_(None),
                    WorkflowRun.lease_until <= now,
                    WorkflowRun.lease_owner == owner,
                ),
            )
            .values(**values)
            .execution_options(synchronize_session=False)
        )
        return int(result.rowcount or 0)

    return write_unit(db, fn) == 1


def renew_lease(
    db: Session,
    run_id: int,
    *,
    owner: str,
    now: datetime | None = None,
    ttl_seconds: int = LEASE_TTL_SECONDS,
) -> bool:
    """Renew the lease at a step boundary; False when the run or the lease is no longer ours."""
    now = now or utcnow()
    values = {"lease_until": now + timedelta(seconds=ttl_seconds), "updated_at": now}

    def fn() -> int:
        result = db.execute(
            update(WorkflowRun)
            .where(
                WorkflowRun.id == run_id,
                WorkflowRun.status == "running",
                WorkflowRun.lease_owner == owner,
            )
            .values(**values)
            .execution_options(synchronize_session=False)
        )
        return int(result.rowcount or 0)

    return write_unit(db, fn) == 1


def release_lease(db: Session, run_id: int, *, owner: str, now: datetime | None = None) -> bool:
    """Release the lease held by ``owner`` (no-op for any other owner's lease)."""
    now = now or utcnow()

    def fn() -> int:
        result = db.execute(
            update(WorkflowRun)
            .where(WorkflowRun.id == run_id, WorkflowRun.lease_owner == owner)
            .values(lease_owner=None, lease_until=None, updated_at=now)
            .execution_options(synchronize_session=False)
        )
        return int(result.rowcount or 0)

    return write_unit(db, fn) == 1


# ---------------------------------------------------------------------------
# Other workflow_runs metadata writes (all run-row writes stay in this module)
# ---------------------------------------------------------------------------


def set_error_code(
    db: Session,
    run_id: int,
    error_code: str | None,
    *,
    statuses: Iterable[str] | None = None,
    now: datetime | None = None,
) -> bool:
    """Set ``error_code`` (optionally only while the run is in ``statuses``)."""
    now = now or utcnow()

    def fn() -> int:
        stmt = update(WorkflowRun).where(WorkflowRun.id == run_id)
        if statuses is not None:
            stmt = stmt.where(WorkflowRun.status.in_(tuple(statuses)))
        result = db.execute(
            stmt.values(error_code=error_code, updated_at=now).execution_options(synchronize_session=False)
        )
        return int(result.rowcount or 0)

    return write_unit(db, fn) == 1


def set_progress(db: Session, run_id: int, progress: int, *, now: datetime | None = None) -> bool:
    """Set the run's ``progress`` (count of finished steps out of ``step_count``)."""
    now = now or utcnow()

    def fn() -> int:
        result = db.execute(
            update(WorkflowRun)
            .where(WorkflowRun.id == run_id)
            .values(progress=int(progress), updated_at=now)
            .execution_options(synchronize_session=False)
        )
        return int(result.rowcount or 0)

    return write_unit(db, fn) == 1


def count_finished_steps(db: Session, run_id: int) -> int:
    """Number of steps in a finished state: done, skipped, failed or compensated."""
    rows = (
        db.query(WorkflowStep.status)
        .filter(WorkflowStep.run_id == run_id)
        .all()
    )
    finished = {"done", "skipped", "failed", "compensated"}
    return sum(1 for (status,) in rows if status in finished)


def refresh_progress(db: Session, run_id: int, *, now: datetime | None = None) -> int:
    """Recompute and store ``progress`` from the step rows; returns the new value."""
    progress = count_finished_steps(db, run_id)
    set_progress(db, run_id, progress, now=now)
    return progress


def increment_tool_calls(db: Session, run_id: int, delta: int = 1, *, now: datetime | None = None) -> int:
    """Increment the per-run tool-call counter and return the new value."""
    now = now or utcnow()
    delta = int(delta)

    def fn() -> int:
        result = db.execute(
            update(WorkflowRun)
            .where(WorkflowRun.id == run_id)
            .values(tool_calls=WorkflowRun.tool_calls + delta, updated_at=now)
            .execution_options(synchronize_session=False)
        )
        return int(result.rowcount or 0)

    write_unit(db, fn)
    row = db.query(WorkflowRun.tool_calls).filter(WorkflowRun.id == run_id).first()
    return int(row[0]) if row is not None and row[0] is not None else 0


# ---------------------------------------------------------------------------
# Run lookup and creation
# ---------------------------------------------------------------------------


def get_run(db: Session, run_id: int, *, user_id: int | None = None) -> WorkflowRun | None:
    """Load a run, refreshing any instance already in the session's identity map."""
    query = db.query(WorkflowRun).filter(WorkflowRun.id == run_id)
    if user_id is not None:
        query = query.filter(WorkflowRun.user_id == user_id)
    return query.populate_existing().first()


def create_run(
    db: Session,
    *,
    user_id: int,
    workflow_key: str,
    steps: Iterable[Mapping[str, Any]],
    template_version_hash: str | None = None,
    trigger: str = "user",
    request_text: str | None = None,
    params: Mapping[str, Any] | None = None,
    plan: list[dict[str, Any]] | None = None,
    now: datetime | None = None,
) -> WorkflowRun:
    """Create a queued run and its ``workflow_steps`` rows from a fixed plan.

    ``steps`` is an ordered list of ``{"tool": <registry name>, "inputs": {...}}``.
    Each input mapping is validated against the tool's Pydantic model (extra keys
    rejected), the ``inputs_hash`` is the approval binding and the idempotency key
    is ``sha256(template_version_hash, run_id, ordinal, tool, inputs_hash)``
    (§2.2, A-11). The plan is a template, never model output: only registry tools
    are accepted and a plan with more than 12 steps is refused (``RunLimitError``).
    """
    if workflow_key not in registry.WORKFLOW_KEYS:
        raise ValueError(f"unknown workflow_key: {workflow_key!r}")
    if trigger not in ("user", "event", "schedule"):
        raise ValueError(f"unknown run trigger: {trigger!r}")
    if trigger != "user" and request_text:
        raise ValueError("request_text is stored only for user-triggered runs")
    step_list = list(steps)
    if not step_list:
        raise ValueError("a run needs at least one step")
    if len(step_list) > MAX_STEPS:
        raise RunLimitError(f"a run may have at most {MAX_STEPS} steps (got {len(step_list)})")
    template_version_hash = template_version_hash or audit.sha256_hex(f"{workflow_key}:1")
    now = now or utcnow()

    prepared: list[tuple[int, registry.ToolSpec, Any]] = []
    for ordinal, item in enumerate(step_list, start=1):
        if not isinstance(item, Mapping):
            raise ValueError(f"step {ordinal}: expected a mapping with 'tool' and 'inputs'")
        tool_name = item.get("tool")
        spec = registry.get(str(tool_name)) if tool_name is not None else None
        if spec is None:
            raise ValueError(f"step {ordinal}: unknown tool {tool_name!r}")
        inputs = item.get("inputs")
        if inputs is None:
            raw_inputs: dict[str, Any] = {}
        elif isinstance(inputs, Mapping):
            raw_inputs = dict(inputs)
        else:
            raise ValueError(f"step {ordinal}: inputs must be a mapping")
        payload = spec.input_model.model_validate(raw_inputs)
        prepared.append((ordinal, spec, payload))

    def fn() -> int:
        run = WorkflowRun(
            user_id=user_id,
            workflow_key=workflow_key,
            trigger=trigger,
            request_text=(request_text if trigger == "user" else None),
            status="queued",
            params_json=_json(dict(params)) if params is not None else None,
            plan_json=_json(plan) if plan is not None else None,
            progress=0,
            step_count=len(prepared),
            tool_calls=0,
            created_at=now,
            updated_at=now,
        )
        db.add(run)
        db.flush()
        summaries: list[dict[str, Any]] = []
        for ordinal, spec, payload in prepared:
            inputs_hash_value = registry.inputs_hash(payload)
            ctx = policy.ToolContext(
                user_id=user_id,
                workflow_key=workflow_key,
                run_id=int(run.id),
                ordinal=ordinal,
                template_version_hash=template_version_hash,
            )
            idempotency_key = spec.idempotency_key(ctx, spec.name, inputs_hash_value)
            db.add(
                WorkflowStep(
                    user_id=user_id,
                    run_id=int(run.id),
                    ordinal=ordinal,
                    tool=spec.name,
                    level=int(spec.level),
                    inputs_json=registry.canonical_inputs(payload),
                    inputs_hash=inputs_hash_value,
                    template_version_hash=template_version_hash,
                    idempotency_key=idempotency_key,
                    status="pending",
                )
            )
            summaries.append(
                {
                    "ordinal": ordinal,
                    "tool": spec.name,
                    "level": int(spec.level),
                    "inputs_hash": inputs_hash_value,
                }
            )
        if plan is None:
            run.plan_json = _json(summaries)
        db.flush()
        return int(run.id)

    run_id = int(write_unit(db, fn))
    created = get_run(db, run_id)
    assert created is not None
    return created


# ---------------------------------------------------------------------------
# Run controls (each is a checked status transition)
# ---------------------------------------------------------------------------


def _require_run(db: Session, user_id: int, run_id: int) -> WorkflowRun:
    run = get_run(db, run_id, user_id=user_id)
    if run is None:
        raise RunTransitionError(run_id, None, None, reason="not_found")
    return run


def pause(db: Session, user_id: int, run_id: int, *, now: datetime | None = None) -> WorkflowRun:
    """Pause a running run: ``running -> paused`` (cooperative; a step in flight completes)."""
    run = _require_run(db, user_id, run_id)
    if not transition(db, run_id, "paused", user_id=user_id, expected_from=("running",), now=now):
        raise RunTransitionError(run_id, run.status, "paused")
    paused = get_run(db, run_id, user_id=user_id)
    assert paused is not None
    return paused


def resume(
    db: Session,
    user_id: int,
    run_id: int,
    *,
    now: datetime | None = None,
    dispatch: bool = True,
) -> WorkflowRun:
    """Resume a paused, interrupted or awaiting-approval run: ``-> running``.

    Resume is never automatic for L2 steps: the executor invokes the next step
    through ``policy.invoke_tool``, which runs an L2 step only when an approved,
    unexpired approval for the same run + step + inputs_hash exists; anything else
    creates/reuses a pending approval and the run stops at ``awaiting_approval``.
    """
    run = _require_run(db, user_id, run_id)
    source = run.status
    if source not in ("paused", "interrupted", "awaiting_approval"):
        raise RunTransitionError(run_id, source, "running", reason="resume_not_allowed")
    if not transition(
        db,
        run_id,
        "running",
        user_id=user_id,
        expected_from=(source,),
        now=now,
        error_code=None,
        clear_lease=(source == "interrupted"),
    ):
        raise RunTransitionError(run_id, source, "running")
    resumed = get_run(db, run_id, user_id=user_id)
    assert resumed is not None
    if dispatch:
        from app.services.autonomy import executor  # local import: executor depends on runs

        executor.dispatch_run(run_id, db=db)
        resumed = get_run(db, run_id, user_id=user_id) or resumed
    return resumed


def cancel(db: Session, user_id: int, run_id: int, *, now: datetime | None = None) -> WorkflowRun:
    """Cancel a running, queued or planning run: ``running -> cancelled``,
    ``queued -> cancelled`` or ``planning -> cancelled``.

    A-21: queued event-triggered runs are cancelled directly when their rule is
    disabled (no claim, no executor); a running run is cancelled cooperatively —
    a step already in flight completes and is verified, and the executor
    observes the cancelled status at the next step boundary and starts nothing
    further. A-24 allows cancelling a run stuck in ``planning`` (the crash window
    between ``claim_planning`` and ``planning -> running``). Every other source
    status is refused with ``RunTransitionError``.
    """
    run = _require_run(db, user_id, run_id)
    if not transition(
        db,
        run_id,
        "cancelled",
        user_id=user_id,
        expected_from=("running", "queued", "planning"),
        now=now,
        clear_lease=True,
    ):
        raise RunTransitionError(run_id, run.status, "cancelled")
    cancelled = get_run(db, run_id, user_id=user_id)
    assert cancelled is not None
    return cancelled


def cancel_queued(db: Session, user_id: int, run_id: int, *, now: datetime | None = None) -> WorkflowRun:
    """Cancel a queued run: ``queued -> cancelled`` (A-21 public helper).

    Uses one conditional ``UPDATE ... WHERE status = 'queued'`` (A-14 rule 6)
    through :func:`transition`; it never claims the run, never touches an
    active run's slot and does not write the status in any other module (A-13).
    Raises ``RunTransitionError`` when the run is not ``queued``.
    """
    run = _require_run(db, user_id, run_id)
    if not transition(
        db,
        run_id,
        "cancelled",
        user_id=user_id,
        expected_from=("queued",),
        now=now,
        clear_lease=True,
    ):
        raise RunTransitionError(run_id, run.status, "cancelled")
    cancelled = get_run(db, run_id, user_id=user_id)
    assert cancelled is not None
    return cancelled


def retry(
    db: Session,
    user_id: int,
    run_id: int,
    *,
    now: datetime | None = None,
    dispatch: bool = True,
) -> WorkflowRun:
    """Retry a failed run: ``failed -> queued``; only steps not done run again.

    Failed and skipped steps go back to ``pending`` in the same transaction as the
    status change, so a crash cannot leave a queued run with stuck failed steps.
    Manual retry is immediate (no backoff); the event-driven backoff helper lives
    in ``executor.event_retry_delay_seconds``.
    """
    now = now or utcnow()
    run = _require_run(db, user_id, run_id)
    if run.status != "failed":
        raise RunTransitionError(run_id, run.status, "queued", reason="retry_not_allowed")

    def fn() -> bool:
        count = _update_status(db, run_id, "queued", ("failed",), user_id=user_id, now=now, error_code=None)
        if count != 1:
            return False
        db.execute(
            update(WorkflowStep)
            .where(
                WorkflowStep.run_id == run_id,
                WorkflowStep.user_id == user_id,
                WorkflowStep.status.in_(("failed", "skipped")),
            )
            .values(
                status="pending",
                started_at=None,
                finished_at=None,
                result_json=None,
                verified_json=None,
            )
            .execution_options(synchronize_session=False)
        )
        return True

    if not write_unit(db, fn):
        raise RunTransitionError(run_id, run.status, "queued")
    refresh_progress(db, run_id, now=now)
    queued = get_run(db, run_id, user_id=user_id)
    assert queued is not None
    if dispatch:
        from app.services.autonomy import executor  # local import: executor depends on runs

        executor.dispatch_run(run_id, db=db)
        queued = get_run(db, run_id, user_id=user_id) or queued
    return queued


def start_run(db: Session, run_id: int, *, user_id: int | None = None, dispatch: bool = True) -> WorkflowRun:
    """Submit a queued run to the executor (the existing kb job executor)."""
    run = get_run(db, run_id, user_id=user_id)
    if run is None:
        raise LookupError(f"workflow run not found: {run_id}")
    if dispatch:
        from app.services.autonomy import executor  # local import: executor depends on runs

        executor.dispatch_run(run_id, db=db)
        run = get_run(db, run_id, user_id=user_id) or run
    return run


# ---------------------------------------------------------------------------
# Startup recovery (A-12; called once from the app lifespan after the watcher)
# ---------------------------------------------------------------------------


def _steps_with_status(db: Session, run_id: int, status: str) -> list[WorkflowStep]:
    return (
        db.query(WorkflowStep)
        .filter(WorkflowStep.run_id == run_id, WorkflowStep.status == status)
        .order_by(WorkflowStep.ordinal.asc(), WorkflowStep.id.asc())
        .populate_existing()
        .all()
    )


def _write_step(db: Session, step_id: int, **values: Any) -> bool:
    def fn() -> int:
        result = db.execute(
            update(WorkflowStep)
            .where(WorkflowStep.id == step_id)
            .values(**values)
            .execution_options(synchronize_session=False)
        )
        return int(result.rowcount or 0)

    return write_unit(db, fn) == 1


def _verify_running_step(db: Session, run: WorkflowRun, step: WorkflowStep) -> dict[str, Any]:
    """Call the step tool's verify function read-back for a step that was in flight."""
    spec = registry.get(step.tool)
    payload = None
    if spec is not None:
        try:
            payload = spec.input_model.model_validate(_json_loads(step.inputs_json) or {})
        except Exception:  # noqa: BLE001 - malformed stored input cannot verify
            payload = None
    if spec is None or payload is None:
        return {"expected": None, "observed": {"verify_unavailable": True}, "ok": False}
    recorded_result = _json_loads(step.result_json)
    ctx = policy.ToolContext(
        user_id=run.user_id,
        workflow_key=run.workflow_key,
        actor=actor_for_trigger(run.trigger),
        run_id=run.id,
        step_id=step.id,
        ordinal=step.ordinal,
        template_version_hash=step.template_version_hash,
    )
    try:
        raw = spec.verify(db, ctx, payload, recorded_result) or {}
    except Exception as exc:  # noqa: BLE001 - a verify failure is never a success
        return {"expected": None, "observed": {"verify_error": type(exc).__name__}, "ok": False}
    return {
        "expected": raw.get("expected"),
        "observed": raw.get("observed"),
        "ok": bool(raw.get("ok")),
    }


def _resolve_running_step(db: Session, run: WorkflowRun, step: WorkflowStep, now: datetime) -> str:
    """Resolve a ``running`` step after an interruption.

    Call the tool's verify function (read-back). Effect present -> ``done`` with the
    recorded result (``result_json`` untouched); effect absent -> back to
    ``pending`` so a resume runs it again (the idempotency key prevents a
    duplicate for done steps).

    The side effect, the result and the step status are one atomic unit, so a
    step left ``running`` with no recorded result never committed its effect;
    verify functions validate a recorded result against read-back state and some
    are vacuously ok over an empty result (for example a search over no items).
    A step with no recorded result therefore never counts as verified-present.
    """
    recorded = _json_loads(step.result_json)
    verified = _verify_running_step(db, run, step)
    if verified["ok"] and recorded is not None:
        _write_step(
            db,
            int(step.id),
            status="done",
            finished_at=now,
            verified_json=_json(verified),
        )
        return "done"
    _write_step(
        db,
        int(step.id),
        status="pending",
        started_at=None,
        finished_at=None,
        result_json=None,
        verified_json=None,
    )
    return "pending"


def _fail_running_step_live_lease(db: Session, step: WorkflowStep, now: datetime) -> None:
    """Fail an in-flight step when the lease is still live (previous worker may be alive)."""
    existing = _json_loads(step.result_json)
    data: dict[str, Any] = dict(existing) if isinstance(existing, dict) else {}
    data["error_code"] = "lease_live"
    _write_step(
        db,
        int(step.id),
        status="failed",
        finished_at=now,
        result_json=_json(data),
    )


def _steps_failed_lease_live(db: Session, run_id: int) -> list[WorkflowStep]:
    """Steps failed only by a recovery ``lease_live`` guard (they return to pending)."""
    rows = (
        db.query(WorkflowStep)
        .filter(WorkflowStep.run_id == run_id, WorkflowStep.status == "failed")
        .order_by(WorkflowStep.ordinal.asc(), WorkflowStep.id.asc())
        .populate_existing()
        .all()
    )
    out: list[WorkflowStep] = []
    for step in rows:
        data = _json_loads(step.result_json)
        if isinstance(data, dict) and data.get("error_code") == "lease_live":
            out.append(step)
    return out


def _recover_run(db: Session, run_id: int, now: datetime, summary: dict[str, list[int]]) -> None:
    run = get_run(db, run_id)
    if run is None:
        return
    if run.status == "planning":
        # A-24: the crash window between claim_planning (queued -> planning) and
        # planning -> running. The run holds no lease; a stale planning row is
        # marked interrupted with error_code=planning_interrupted and its lease
        # cleared, freeing the user's single-run slot. A live lease (never set
        # by planning itself) is left alone.
        if lease_is_live(run, now):
            return
        if transition(
            db,
            run_id,
            "interrupted",
            expected_from=("planning",),
            now=now,
            error_code="planning_interrupted",
            clear_lease=True,
        ):
            summary["interrupted"].append(run_id)
        return
    if run.status != "running":
        return

    if lease_is_live(run, now):
        # A lease in the future means a previous worker may be alive. Recovery does
        # NOT start this run's steps and fails the in-flight step with
        # error_code=lease_live instead of running beside it (A-12).
        set_error_code(db, run_id, "lease_live", statuses=("running",), now=now)
        for step in _steps_with_status(db, run_id, "running"):
            _fail_running_step_live_lease(db, step, now)
            summary["steps_failed"].append(int(step.id))
        summary["lease_live"].append(run_id)
        return

    # Lease passed (or absent): mark the run interrupted (clears the lease and any
    # lease_live guard recorded while the lease was live).
    if not transition(
        db,
        run_id,
        "interrupted",
        expected_from=("running",),
        now=now,
        error_code=None,
        clear_lease=True,
    ):
        return
    summary["interrupted"].append(run_id)
    current = get_run(db, run_id) or run
    for step in _steps_with_status(db, run_id, "running"):
        outcome = _resolve_running_step(db, current, step, now)
        if outcome == "done":
            summary["steps_done"].append(int(step.id))
        else:
            summary["steps_reset"].append(int(step.id))
    # A step that an earlier recovery failed only because a lease was live goes back
    # to pending once that lease has passed (the guard is lifted only after the
    # previous worker can no longer be alive).
    for step in _steps_failed_lease_live(db, run_id):
        _write_step(
            db,
            int(step.id),
            status="pending",
            started_at=None,
            finished_at=None,
            result_json=None,
            verified_json=None,
        )
        summary["steps_reset"].append(int(step.id))
    refresh_progress(db, run_id, now=now)


def recover_on_startup(
    db: Session | None = None,
    *,
    now: datetime | None = None,
    session_factory: Callable[[], Session] | None = None,
) -> dict[str, list[int]]:
    """Startup recovery for crashed runs (A-12; PHASE9 §2.5; A-24 planning window).

    Called once from the app lifespan after the watcher starts (the integrator
    wires the call into ``main.py``, A-18). Recovers ``running`` runs with an
    expired/absent lease and stale ``planning`` runs (no live lease) as
    ``interrupted`` (planning sets ``error_code=planning_interrupted``). Never
    starts a run's steps and never resumes an interrupted run automatically: the
    user sees interrupted runs with Resume, and L2 steps ask again unless a
    valid approval exists.

    Returns ``{interrupted, lease_live, steps_done, steps_reset, steps_failed}``
    with run ids / step ids, for logs and tests.
    """
    now = now or utcnow()
    own = db is None
    if own:
        if session_factory is None:
            from app.database import SessionLocal  # local import: avoid engine at import time

            session_factory = SessionLocal
        db = session_factory()
    summary: dict[str, list[int]] = {
        "interrupted": [],
        "lease_live": [],
        "steps_done": [],
        "steps_reset": [],
        "steps_failed": [],
    }
    try:
        run_ids = [
            int(rid)
            for (rid,) in db.query(WorkflowRun.id)
            .filter(WorkflowRun.status.in_(("running", "planning")))
            .order_by(WorkflowRun.id.asc())
            .all()
        ]
        for run_id in run_ids:
            _recover_run(db, run_id, now, summary)
        return summary
    finally:
        if own:
            db.close()


__all__ = [
    "LEASE_TTL_SECONDS",
    "LOOP_THRESHOLD",
    "MAX_STEPS",
    "MAX_TOOL_CALLS",
    "RETRY_DELAYS",
    "RUN_ACTIVE_STATUSES",
    "RUN_SOURCE_STATUSES",
    "RUN_TERMINAL_STATUSES",
    "RUN_TRANSITIONS",
    "RunLimitError",
    "RunTransitionError",
    "acquire_lease",
    "actor_for_trigger",
    "cancel",
    "cancel_queued",
    "claim_planning",
    "complete_run",
    "count_finished_steps",
    "create_run",
    "get_run",
    "increment_tool_calls",
    "lease_is_live",
    "new_lease_owner",
    "pause",
    "recover_on_startup",
    "refresh_progress",
    "release_lease",
    "renew_lease",
    "resume",
    "retry",
    "set_error_code",
    "set_progress",
    "start_run",
    "transition",
    "utcnow",
    "write_unit",
]
