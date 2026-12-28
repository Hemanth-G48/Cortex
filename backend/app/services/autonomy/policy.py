"""Phase 9 P9-B policy choke point: ``invoke_tool`` and the A-2 approval transitions.

``invoke_tool(db, ctx, name, inputs)`` is the ONLY call path to tool handlers
(PHASE9 §2.0 principle 2, §2.3). Order of gates:

1. Tool name must be in ``registry``; else ``denied`` (audited).
2. Inputs validated against the tool's Pydantic model; extra keys rejected;
   else ``invalid`` (audited). A level can never be supplied in the inputs.
3. Effective cap = min(tool's declared level, per-workflow cap, owner's stored
   ``automation_rules.max_level`` for the scope (absent row = 0), operator
   ceiling ``settings.AUTOMATION_MAX_LEVEL`` read per call, A-6). CAP-BELOW-LEVEL
   RULE (owner default, flagged ambiguity): when any cap is below the tool's
   declared level the call is DENIED -- a declared L2+ tool is never executed
   unapproved at L1.
4. L2 or higher: a matching approval (same user, run, step, tool, inputs_hash,
   status=approved, expires_at in the future). Otherwise create or reuse one
   pending approval, return ``needs_approval``, audit it; no handler runs.
5. L3: rule enabled, tool on the L3 allow-list, per-day limit not used up
   (``limits_json['l3_per_day']``, default 5), compensation declared; else
   ``denied`` / ``limit``.
6. Idempotency: a ``workflow_steps`` row with the same idempotency_key that is
   ``done`` returns its stored result, no second side effect. A done step is
   replayed before gates 4/5 so a completed step never creates new approvals.
7. The handler runs inside one short ``BEGIN IMMEDIATE`` transaction (retried
   with 0.2/0.8/3.2 s waits on "database is locked" only, A-14) together with
   the ``action_audit`` append.
8. The tool's verify function (read-back) runs inside that transaction; its
   ``{expected, observed, ok}`` is recorded as ``verified_json``. A step is
   marked ``done`` only when verify is ok; a verify failure rolls the side
   effect back and the step is recorded ``failed``.

Approval transitions (A-2, called by the P9-F routes):
* ``approve_approval`` / ``reject_approval``: ONE conditional UPDATE
  ``WHERE id AND user_id AND status='pending' AND inputs_hash AND expires_at >
  now_epoch``; row count 1 grants / rejects, row count 0 re-reads the row to
  name the refusal (not_found, not_pending, hash_mismatch, expired), writes an
  action_audit row with decision=denied and raises ``ApprovalRefused`` (409).
  Reject sets the bound step to ``skipped``. No code path auto-approves L2.
* ``expire_stale_approvals`` (A-10, scheduler tick): conditional pending ->
  expired, audited; never approves.
* ``clear_run_approval_inputs`` (A-16): NULLs approvals.inputs_json for a run
  at terminal status, keeping inputs_hash.

Privacy (§2.12, A-16): ``action_audit`` refs hold ids, counts and
closed-vocabulary markers only; approvals.inputs_json is the owner preview and
is never copied into audit/events; no note bodies in audit rows.
"""

from __future__ import annotations

import json
import time
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from typing import Any, Callable, Mapping

from pydantic import BaseModel, ValidationError
from sqlalchemy import update
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.config import settings
from app.models.kb.autonomy import (
    AUDIT_ACTORS,
    ActionAudit,
    Approval,
    AutomationRule,
    WorkflowStep,
)
from app.services.autonomy import audit, registry
from app.services.autonomy.tools import (
    context as tools_context,
    notes as tools_notes,
    planning as tools_planning,
    recommendations as tools_recommendations,
    study as tools_study,
    tasks as tools_tasks,
    weekly as tools_weekly,
)

# ---------------------------------------------------------------------------
# Frozen constants
# ---------------------------------------------------------------------------

#: Default approval validity: 24 hours (decision 3); expires_at integer UTC epoch seconds.
APPROVAL_TTL_SECONDS = 24 * 3600

#: Default L3 per-day limit per tool; override per rule in limits_json["l3_per_day"].
L3_DEFAULT_PER_DAY = 5

#: The ONLY tools that may be L3 (decision 2): regenerate today's unlocked undone
#: planner rows; dismiss a recommendation. L3 is off by default (ceiling 2).
L3_ALLOWED_TOOLS = frozenset(registry.L3_CANDIDATE_TOOLS)

#: Backoff waits for a locked SQLite unit (A-14: 3 attempts, 0.2/0.8/3.2 s).
RETRY_DELAYS: tuple[float, ...] = (0.2, 0.8, 3.2)

#: Owner-only routes (A-7): exact (method, path) pairs, never prefix matching.
#: Frozen by P9-B; P9-F confirms equality with the router table in test_p9_routes.py.
#: - rules PUT, approve, reject: API surface §2.10.
#: - retry: BOTH routes that re-trigger execution (run retry §2.10 run control
#:   and event dead-letter retry §2.10 events) -- recorded resolution of the
#:   "retry" ambiguity in p9-INDEX gap 3.
#: - ceiling read: GET /api/automation/ceiling exposes AUTOMATION_MAX_LEVEL
#:   read-only (A-6/decision 19: config value, NO write route, no DB row; the
#:   ceiling-read entry named by §3.4/A-7; P9-F confirms with the orchestrator).
OWNER_ONLY_ROUTES: tuple[tuple[str, str], ...] = (
    ("PUT", "/api/automation/rules/{scope}"),
    ("POST", "/api/automation/approvals/{id}/approve"),
    ("POST", "/api/automation/approvals/{id}/reject"),
    ("POST", "/api/automation/runs/{id}/retry"),
    ("POST", "/api/automation/events/{id}/retry"),
    ("GET", "/api/automation/ceiling"),
)

#: Tokens a registered tool name or registry entry must never equal/reference.
OWNER_ROUTE_TOKENS = frozenset({"rules", "approve", "reject", "retry", "ceiling", "approvals"})

#: The handler dispatch table: the ONLY place the tools' handle_* functions are referenced.
_HANDLERS: dict[str, Callable[..., dict]] = {
    "context.bundle": tools_context.handle_context_bundle,
    "recommendations.list": tools_recommendations.handle_recommendations_list,
    "recommendations.dismiss": tools_recommendations.handle_recommendations_dismiss,
    "plan.propose_day": tools_planning.handle_plan_propose_day,
    "plan.apply_day": tools_planning.handle_plan_apply_day,
    "plan.regenerate_day": tools_planning.handle_plan_regenerate_day,
    "tasks.overdue": tools_tasks.handle_tasks_overdue,
    "tasks.propose_reschedule": tools_tasks.handle_tasks_propose_reschedule,
    "tasks.reschedule": tools_tasks.handle_tasks_reschedule,
    "study.rank_topics": tools_study.handle_study_rank_topics,
    "learner.states": tools_study.handle_learner_states,
    "revision.queue": tools_study.handle_revision_queue,
    "plan.propose_study": tools_study.handle_plan_propose_study,
    "plan.accept_study": tools_study.handle_plan_accept_study,
    "exam.readiness": tools_study.handle_exam_readiness,
    "exam.prep_draft": tools_study.handle_exam_prep_draft,
    "exam.materialize_tasks": tools_study.handle_exam_materialize_tasks,
    "exam.progress": tools_study.handle_exam_progress,
    "weekly.review": tools_weekly.handle_weekly_review,
    "analytics.summary": tools_weekly.handle_analytics_summary,
    "weekly.draft_next": tools_weekly.handle_weekly_draft_next,
    "notes.search": tools_notes.handle_notes_search,
    "notes.explain": tools_notes.handle_notes_explain,
    "notes.contributions": tools_notes.handle_notes_contributions,
    "notes.draft_summary": tools_notes.handle_notes_draft_summary,
    "notes.create_summary": tools_notes.handle_notes_create_summary,
    "notes.suggest_links": tools_notes.handle_notes_suggest_links,
    "notes.tag": tools_notes.handle_notes_tag,
}


# ---------------------------------------------------------------------------
# Context and result shapes (the contract P9-C/P9-D/P9-E build against)
# ---------------------------------------------------------------------------


@dataclass
class ToolContext:
    """Caller context for one tool invocation (never supplies a level).

    ``scope`` selects the ``automation_rules`` row that caps the level:
    ``workflow:<key>`` for a workflow run, ``event:<type>`` for an event
    dispatch. Derived from ``workflow_key`` (preferred) or ``event_type`` when
    ``scope`` is omitted; an explicit scope always wins.

    Run-bound calls (P9-C executor) pass ``run_id``, ``step_id``, ``ordinal``
    and ``template_version_hash`` so the idempotency key, approvals and the
    ``workflow_steps`` status/result/verified updates apply. Ad-hoc L0/L1 calls
    may leave them None.
    """

    user_id: int
    workflow_key: str | None = None
    event_type: str | None = None
    scope: str | None = None
    actor: str = "planner"
    run_id: int | None = None
    step_id: int | None = None
    ordinal: int = 0
    template_version_hash: str | None = None
    now: datetime | None = None

    def __post_init__(self) -> None:
        if self.actor not in AUDIT_ACTORS:
            raise ValueError(f"unknown audit actor: {self.actor!r}")
        if self.scope is None:
            if self.workflow_key:
                self.scope = f"workflow:{self.workflow_key}"
            elif self.event_type:
                self.scope = f"event:{self.event_type}"
            else:
                raise ValueError("ToolContext requires scope, workflow_key or event_type")
        if self.workflow_key is None and str(self.scope).startswith("workflow:"):
            self.workflow_key = str(self.scope).split(":", 1)[1]
        if self.event_type is None and str(self.scope).startswith("event:"):
            self.event_type = str(self.scope).split(":", 1)[1]


@dataclass
class InvocationResult:
    """Outcome of one ``invoke_tool`` call.

    ``decision`` mirrors the ``action_audit.decision`` vocabulary:
    allowed | needs_approval | denied | invalid | limit. ``ok`` is True only
    when a handler ran (or a done step was replayed) AND verify succeeded.
    ``result`` is the handler result (or the stored step result on replay);
    ``verified`` is ``{expected, observed, ok}``.
    """

    tool: str
    decision: str
    ok: bool
    outcome: str | None = None
    level: int | None = None
    cap: int | None = None
    approval_id: int | None = None
    approval_status: str | None = None
    inputs_hash: str | None = None
    idempotency_key: str | None = None
    reason: str | None = None
    error_class: str | None = None
    result: Any = None
    verified: dict | None = None
    audit_id: int | None = None
    replay: bool = False
    step_id: int | None = None

    def as_dict(self) -> dict:
        return asdict(self)


class ApprovalRefused(Exception):
    """A-2 refusal: routes map this to HTTP 409 with ``detail.reason``."""

    status_code = 409

    def __init__(self, reason: str, approval_id: int | None = None) -> None:
        super().__init__(reason)
        self.reason = reason
        self.approval_id = approval_id


# ---------------------------------------------------------------------------
# Small helpers
# ---------------------------------------------------------------------------


def _epoch(now: datetime) -> int:
    if now.tzinfo is None:
        return int(now.replace(tzinfo=timezone.utc).timestamp())
    return int(now.timestamp())


def _now_for(ctx: ToolContext) -> datetime:
    return ctx.now or audit.utcnow()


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
    """Retry the whole idempotent unit on ``database is locked`` only (A-14)."""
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


class _FlushOnlySession:
    """Session proxy handed to tool handlers: ``commit()`` becomes ``flush()``.

    Existing services sometimes call ``db.commit()`` internally (``plan_day``,
    ``roadmap_schedule`` savepoints, ...). Suppressing commit lets the policys'
    unit transaction keep the side effect, the ``action_audit`` row and the
    step update together (A-14); policy commits once after verify passes.
    """

    def __init__(self, session: Session) -> None:
        object.__setattr__(self, "_session", session)

    def __getattr__(self, name: str) -> Any:
        if name == "commit":
            return self._session.flush
        return getattr(self._session, name)

    def __setattr__(self, name: str, value: Any) -> None:
        setattr(self._session, name, value)


def _utc_day_start(now: datetime) -> datetime:
    return now.replace(hour=0, minute=0, second=0, microsecond=0)


def _validate_inputs(spec: registry.ToolSpec, inputs: Any) -> BaseModel:
    if isinstance(inputs, spec.input_model):
        return inputs
    if isinstance(inputs, BaseModel):
        return spec.input_model.model_validate(inputs.model_dump())
    if isinstance(inputs, Mapping):
        return spec.input_model.model_validate(dict(inputs))
    raise TypeError("inputs must be a mapping")


def _write_audit(
    db: Session,
    *,
    user_id: int,
    actor: str,
    tool: str,
    decision: str,
    outcome: str | None = None,
    run_id: int | None = None,
    step_id: int | None = None,
    level: int | None = None,
    inputs_hash: str | None = None,
    refs: Mapping[str, Any] | None = None,
    now: datetime,
) -> int:
    """Write one standalone audit row (its own short transaction, retried on lock)."""

    def fn() -> int:
        started = audit.begin_immediate(db)
        try:
            row = audit.append(
                db,
                user_id=user_id,
                actor=actor,
                tool=tool,
                decision=decision,
                outcome=outcome,
                run_id=run_id,
                step_id=step_id,
                level=level,
                inputs_hash=inputs_hash,
                refs=refs,
                now=now,
            )
            audit_id = int(row.id)
            if started:
                db.commit()
            return audit_id
        except Exception:
            if started:
                db.rollback()
            raise

    return int(_retry_locked(fn))


def _step_by_key(db: Session, user_id: int, idem: str | None) -> WorkflowStep | None:
    if idem is None:
        return None
    return (
        db.query(WorkflowStep)
        .filter(WorkflowStep.user_id == user_id, WorkflowStep.idempotency_key == idem)
        .populate_existing()
        .first()
    )


def _step_row(
    db: Session, ctx: ToolContext, idem: str | None, tool: str | None = None
) -> WorkflowStep | None:
    row = _step_by_key(db, ctx.user_id, idem)
    if row is None and ctx.step_id is not None:
        row = (
            db.query(WorkflowStep)
            .filter(WorkflowStep.id == ctx.step_id, WorkflowStep.user_id == ctx.user_id)
            .populate_existing()
            .first()
        )
        # Never let one tool's invocation touch another tool's step row.
        if row is not None and tool is not None and row.tool != tool:
            return None
    return row


def _apply_step_update(
    db: Session,
    ctx: ToolContext,
    idem: str | None,
    status: str,
    now: datetime,
    *,
    tool: str | None = None,
    result_json: str | None = None,
    verified_json: str | None = None,
    count_attempt: bool = False,
) -> WorkflowStep | None:
    """Update the bound ``workflow_steps`` row (never overwrites done history)."""
    row = _step_row(db, ctx, idem, tool=tool)
    if row is None:
        return None
    if row.status in ("done", "compensated") and status != "compensated":
        return row
    row.status = status
    if result_json is not None:
        row.result_json = result_json
    if verified_json is not None:
        row.verified_json = verified_json
    if count_attempt:
        row.attempts = int(row.attempts or 0) + 1
        if row.started_at is None:
            row.started_at = now
    if status in ("done", "failed", "compensated", "skipped"):
        row.finished_at = now
    db.flush()
    return row


def _find_matching_approval(
    db: Session, ctx: ToolContext, tool: str, inputs_hash_value: str, now_epoch: int
) -> Approval | None:
    return (
        db.query(Approval)
        .filter(
            Approval.user_id == ctx.user_id,
            Approval.run_id == ctx.run_id,
            Approval.step_id == ctx.step_id,
            Approval.tool == tool,
            Approval.inputs_hash == inputs_hash_value,
            Approval.status == "approved",
            Approval.expires_at > now_epoch,
        )
        .order_by(Approval.id.desc())
        .populate_existing()
        .first()
    )


def _prepare_pending_approval(
    db: Session,
    ctx: ToolContext,
    spec: registry.ToolSpec,
    inputs_hash_value: str,
    payload: BaseModel,
    now: datetime,
    now_epoch: int,
) -> tuple[Approval, bool]:
    """Reuse a live pending approval for the exact input or create a new one.

    Old pending/approved rows for the same step with a different hash are
    marked ``superseded`` (an input change supersedes, decision 3); an expired
    same-hash row is marked ``expired``. Returns ``(row, created)``.
    """
    rows = (
        db.query(Approval)
        .filter(
            Approval.user_id == ctx.user_id,
            Approval.run_id == ctx.run_id,
            Approval.step_id == ctx.step_id,
        )
        .order_by(Approval.id.asc())
        .populate_existing()
        .all()
    )
    changed = False
    for row in rows:
        if row.status in ("pending", "approved") and row.inputs_hash != inputs_hash_value:
            row.status = "superseded"
            db.add(row)
            changed = True
        elif row.status == "approved" and int(row.expires_at) <= now_epoch:
            row.status = "expired"
            db.add(row)
            changed = True
    if changed:
        db.flush()
    live = next(
        (
            row
            for row in rows
            if row.status == "pending"
            and row.inputs_hash == inputs_hash_value
            and int(row.expires_at) > now_epoch
        ),
        None,
    )
    if live is not None:
        return live, False
    approval = audit.record_approval(
        db,
        user_id=ctx.user_id,
        run_id=int(ctx.run_id),
        step_id=int(ctx.step_id),
        tool=spec.name,
        level=spec.level,
        inputs_hash=inputs_hash_value,
        inputs_json=registry.canonical_inputs(payload),
        expires_at=int(now_epoch) + APPROVAL_TTL_SECONDS,
    )
    return approval, True


def _l3_limit(rule: AutomationRule | None) -> int:
    if rule is None:
        return L3_DEFAULT_PER_DAY
    try:
        limits = json.loads(rule.limits_json or "{}")
    except (ValueError, TypeError):
        limits = {}
    value = limits.get("l3_per_day", L3_DEFAULT_PER_DAY) if isinstance(limits, dict) else L3_DEFAULT_PER_DAY
    try:
        return max(0, int(value))
    except (ValueError, TypeError):
        return L3_DEFAULT_PER_DAY


def _l3_used_today(db: Session, ctx: ToolContext, tool: str, now: datetime) -> int:
    day_start = _utc_day_start(now)
    return (
        db.query(ActionAudit.id)
        .filter(
            ActionAudit.user_id == ctx.user_id,
            ActionAudit.tool == tool,
            ActionAudit.level == 3,
            ActionAudit.decision == "allowed",
            ActionAudit.created_at >= day_start,
        )
        .count()
    )


def _l3_decision(
    db: Session, ctx: ToolContext, spec: registry.ToolSpec, rule: AutomationRule | None, now: datetime
) -> tuple[str, str, dict] | None:
    """Gate 5 pre-checks for an L3 tool: None when allowed, else (decision, reason, refs)."""
    if rule is None or not bool(rule.enabled):
        return ("denied", "l3_rule_disabled", {"reason": "l3_rule_disabled", "scope": ctx.scope})
    if spec.name not in L3_ALLOWED_TOOLS:
        return ("denied", "l3_not_allowlisted", {"reason": "l3_not_allowlisted"})
    if spec.compensation is None or not spec.compensable:
        return ("denied", "l3_no_compensation", {"reason": "l3_no_compensation"})
    limit = _l3_limit(rule)
    used = _l3_used_today(db, ctx, spec.name, now)
    if used >= limit:
        return (
            "limit",
            "l3_daily_limit",
            {"reason": "l3_daily_limit", "used": used, "limit": limit},
        )
    return None


# ---------------------------------------------------------------------------
# The unit transaction
# ---------------------------------------------------------------------------


def _abort_unit(db: Session, own: bool, savepoint: Any) -> None:
    if own:
        db.rollback()
    elif savepoint is not None and savepoint.is_active:
        savepoint.rollback()


def _finish_unit(db: Session, own: bool, savepoint: Any) -> None:
    if own:
        db.commit()
    elif savepoint is not None and savepoint.is_active:
        savepoint.commit()


def _run_unit(
    db: Session,
    ctx: ToolContext,
    spec: registry.ToolSpec,
    payload: BaseModel,
    inputs_hash_value: str,
    idem: str | None,
    level: int,
    now: datetime,
    now_epoch: int,
) -> dict:
    """One attempt at the gated unit (gates 4, 6, 7, 8 in one transaction)."""
    own = audit.begin_immediate(db)
    savepoint = None if own else db.begin_nested()
    try:
        # gate 6 inside the transaction: a done step replays, no second side effect
        if idem is not None:
            step = _step_by_key(db, ctx.user_id, idem)
            if step is not None and step.status == "done":
                info = {
                    "kind": "replay",
                    "step_id": int(step.id),
                    "result_json": step.result_json,
                    "verified_json": step.verified_json,
                }
                _finish_unit(db, own, savepoint)
                return info
        # gate 4: L2+ approval
        approval: Approval | None = None
        if level >= 2:
            approval = _find_matching_approval(db, ctx, spec.name, inputs_hash_value, now_epoch)
            if approval is None and level >= 3:
                # L3 is pre-authorized by the owner's enabled rule (decision 2). The
                # rule grant is recorded as an approved approval with decided_by='rule'
                # (A-8); A-10 forbids auto-approval of L2 only.
                approval = audit.record_approval(
                    db,
                    user_id=ctx.user_id,
                    run_id=int(ctx.run_id),
                    step_id=int(ctx.step_id),
                    tool=spec.name,
                    level=level,
                    inputs_hash=inputs_hash_value,
                    inputs_json=registry.canonical_inputs(payload),
                    expires_at=int(now_epoch) + APPROVAL_TTL_SECONDS,
                    status="approved",
                    decided_by="rule",
                    decided_at=now,
                )
                db.flush()
                # the L3 pre-checks already passed; mark the step as runnable
                _apply_step_update(db, ctx, idem, "running", now, tool=spec.name)
            if approval is None:
                approval, created = _prepare_pending_approval(
                    db, ctx, spec, inputs_hash_value, payload, now, now_epoch
                )
                approval_id = int(approval.id)
                approval_status = approval.status
                approval_expires = int(approval.expires_at)
                _apply_step_update(db, ctx, idem, "awaiting_approval", now, tool=spec.name)
                audit_row = audit.append(
                    db,
                    user_id=ctx.user_id,
                    actor=ctx.actor,
                    tool=spec.name,
                    decision="needs_approval",
                    outcome=None,
                    run_id=ctx.run_id,
                    step_id=ctx.step_id,
                    level=level,
                    inputs_hash=inputs_hash_value,
                    refs={
                        "approval_id": approval_id,
                        "reused": not created,
                        "expires_at": approval_expires,
                        "decided_by": "none",
                    },
                    now=now,
                )
                audit_id = int(audit_row.id)
                _finish_unit(db, own, savepoint)
                return {
                    "kind": "needs_approval",
                    "approval_id": approval_id,
                    "approval_status": approval_status,
                    "reused": not created,
                    "audit_id": audit_id,
                }
        handler = _HANDLERS.get(spec.name)
        if handler is None:
            raise RuntimeError(f"no handler registered for {spec.name}")
        proxy = _FlushOnlySession(db)
        try:
            raw_result = handler(proxy, ctx, payload)
        except OperationalError as exc:
            _abort_unit(db, own, savepoint)
            if _is_locked(exc):
                raise
            return {"kind": "handler_error", "error_class": type(exc).__name__}
        except Exception as exc:  # noqa: BLE001 - a handler failure is a step failure
            _abort_unit(db, own, savepoint)
            return {"kind": "handler_error", "error_class": type(exc).__name__}
        result = raw_result if isinstance(raw_result, dict) else {"value": raw_result}
        try:
            verified_raw = spec.verify(db, ctx, payload, result) or {}
        except Exception as exc:  # noqa: BLE001 - verify failure is never a success
            _abort_unit(db, own, savepoint)
            return {
                "kind": "verify_failed",
                "verified": {
                    "expected": None,
                    "observed": {"verify_error": type(exc).__name__},
                    "ok": False,
                },
                "result": result,
            }
        verified = {
            "expected": verified_raw.get("expected"),
            "observed": verified_raw.get("observed"),
            "ok": bool(verified_raw.get("ok")),
        }
        if not verified["ok"]:
            _abort_unit(db, own, savepoint)
            return {"kind": "verify_failed", "verified": verified, "result": result}
        decided_by = (
            approval.decided_by
            if approval is not None
            else ("rule" if level >= 3 else "none")
        )
        refs: dict[str, Any] = {"decided_by": decided_by}
        approval_id_out: int | None = None
        approval_status_out: str | None = None
        if approval is not None:
            approval_id_out = int(approval.id)
            approval_status_out = approval.status
            refs["approval_id"] = approval_id_out
        _apply_step_update(
            db,
            ctx,
            idem,
            "done",
            now,
            tool=spec.name,
            result_json=_json(result),
            verified_json=_json(verified),
            count_attempt=True,
        )
        audit_row = audit.append(
            db,
            user_id=ctx.user_id,
            actor=ctx.actor,
            tool=spec.name,
            decision="allowed",
            outcome="ok",
            run_id=ctx.run_id,
            step_id=ctx.step_id,
            level=level,
            inputs_hash=inputs_hash_value,
            refs=refs,
            now=now,
        )
        audit_id = int(audit_row.id)
        _finish_unit(db, own, savepoint)
        return {
            "kind": "ok",
            "result": result,
            "verified": verified,
            "audit_id": audit_id,
            "approval_id": approval_id_out,
            "approval_status": approval_status_out,
            "decided_by": decided_by,
        }
    except OperationalError:
        _abort_unit(db, own, savepoint)
        raise
    except Exception:
        _abort_unit(db, own, savepoint)
        raise


def _record_failure(
    db: Session,
    ctx: ToolContext,
    spec: registry.ToolSpec,
    idem: str | None,
    level: int,
    inputs_hash_value: str,
    now: datetime,
    *,
    reason: str,
    error_class: str | None = None,
    verified: dict | None = None,
    result: Any = None,
) -> int:
    refs: dict[str, Any] = {"reason": reason, "decided_by": "rule" if level >= 3 else "user"}
    if error_class:
        refs["error_class"] = error_class

    def fn() -> int:
        started = audit.begin_immediate(db)
        try:
            _apply_step_update(
                db,
                ctx,
                idem,
                "failed",
                now,
                tool=spec.name,
                result_json=_json(result) if result is not None else None,
                verified_json=_json(verified) if verified is not None else None,
                count_attempt=True,
            )
            row = audit.append(
                db,
                user_id=ctx.user_id,
                actor=ctx.actor,
                tool=spec.name,
                decision="allowed",
                outcome="failed",
                run_id=ctx.run_id,
                step_id=ctx.step_id,
                level=level,
                inputs_hash=inputs_hash_value,
                refs=refs,
                now=now,
            )
            audit_id = int(row.id)
            if started:
                db.commit()
            return audit_id
        except Exception:
            if started:
                db.rollback()
            raise

    return int(_retry_locked(fn))


def _replay_result(
    db: Session,
    ctx: ToolContext,
    spec: registry.ToolSpec,
    step_id: int,
    result_json: str | None,
    verified_json: str | None,
    idem: str | None,
    level: int,
    inputs_hash_value: str,
    now: datetime,
) -> InvocationResult:
    """Audit and return the stored result of a done step (no handler, no side effect)."""

    def fn() -> int:
        started = audit.begin_immediate(db)
        try:
            row = audit.append(
                db,
                user_id=ctx.user_id,
                actor=ctx.actor,
                tool=spec.name,
                decision="allowed",
                outcome="ok",
                run_id=ctx.run_id,
                step_id=step_id,
                level=level,
                inputs_hash=inputs_hash_value,
                refs={"idempotent_replay": True, "step_id": step_id},
                now=now,
            )
            audit_id = int(row.id)
            if started:
                db.commit()
            return audit_id
        except Exception:
            if started:
                db.rollback()
            raise

    audit_id = _retry_locked(fn)
    return InvocationResult(
        tool=spec.name,
        decision="allowed",
        ok=True,
        outcome="ok",
        level=level,
        inputs_hash=inputs_hash_value,
        idempotency_key=idem,
        result=_json_loads(result_json),
        verified=_json_loads(verified_json),
        audit_id=int(audit_id),
        replay=True,
        step_id=step_id,
    )


# ---------------------------------------------------------------------------
# invoke_tool: the ONLY call path to handlers
# ---------------------------------------------------------------------------


def invoke_tool(db: Session, ctx: ToolContext, name: str, inputs: Any = None) -> InvocationResult:
    """Invoke registry tool ``name`` with ``inputs`` through every gate (§2.3)."""
    if not isinstance(ctx, ToolContext):
        raise TypeError("ctx must be a ToolContext")
    now = _now_for(ctx)
    now_epoch = _epoch(now)
    if inputs is None:
        inputs = {}

    # (1) registry lookup
    spec = registry.get(str(name))
    if spec is None:
        audit_id = _write_audit(
            db,
            user_id=ctx.user_id,
            actor=ctx.actor,
            tool=str(name)[:120],
            decision="denied",
            run_id=ctx.run_id,
            step_id=ctx.step_id,
            refs={"reason": "unknown_tool"},
            now=now,
        )
        return InvocationResult(
            tool=str(name), decision="denied", ok=False, reason="unknown_tool",
            audit_id=audit_id, step_id=ctx.step_id,
        )
    level = int(spec.level)

    # (2) input validation (extra keys rejected; a level can never arrive here)
    try:
        payload = _validate_inputs(spec, inputs)
    except (ValidationError, TypeError, ValueError) as exc:
        error_count = len(exc.errors()) if isinstance(exc, ValidationError) else 1
        audit_id = _write_audit(
            db,
            user_id=ctx.user_id,
            actor=ctx.actor,
            tool=spec.name,
            decision="invalid",
            level=level,
            run_id=ctx.run_id,
            step_id=ctx.step_id,
            refs={"reason": "invalid_input", "error_count": error_count},
            now=now,
        )
        return InvocationResult(
            tool=spec.name, decision="invalid", ok=False, level=level,
            reason="invalid_input", audit_id=audit_id, step_id=ctx.step_id,
        )
    inputs_hash_value = registry.inputs_hash(payload)
    idem = spec.idempotency_key(ctx, spec.name, inputs_hash_value)

    # (3) cap = min(declared, per-workflow, owner rule, operator ceiling read per call)
    rule = (
        db.query(AutomationRule)
        .filter(AutomationRule.user_id == ctx.user_id, AutomationRule.scope == ctx.scope)
        .first()
    )
    rule_max = int(rule.max_level) if rule is not None else 0
    operator_max = int(settings.AUTOMATION_MAX_LEVEL)  # read every call; never cached (A-6)
    workflow_max = int(spec.max_level_for_workflow(ctx.workflow_key))
    cap = min(rule_max, operator_max, workflow_max)
    if cap < level:
        audit_id = _write_audit(
            db,
            user_id=ctx.user_id,
            actor=ctx.actor,
            tool=spec.name,
            decision="denied",
            level=level,
            run_id=ctx.run_id,
            step_id=ctx.step_id,
            inputs_hash=inputs_hash_value,
            refs={
                "reason": "cap_below_level",
                "declared_level": level,
                "rule_max_level": rule_max,
                "operator_max_level": operator_max,
                "workflow_max_level": workflow_max,
                "scope": ctx.scope,
            },
            now=now,
        )
        return InvocationResult(
            tool=spec.name, decision="denied", ok=False, level=level, cap=cap,
            inputs_hash=inputs_hash_value, idempotency_key=idem,
            reason="cap_below_level", audit_id=audit_id, step_id=ctx.step_id,
        )
    if level >= 2 and (ctx.run_id is None or ctx.step_id is None):
        audit_id = _write_audit(
            db,
            user_id=ctx.user_id,
            actor=ctx.actor,
            tool=spec.name,
            decision="denied",
            level=level,
            run_id=ctx.run_id,
            step_id=ctx.step_id,
            inputs_hash=inputs_hash_value,
            refs={"reason": "approval_context_required", "scope": ctx.scope},
            now=now,
        )
        return InvocationResult(
            tool=spec.name, decision="denied", ok=False, level=level, cap=cap,
            inputs_hash=inputs_hash_value, idempotency_key=idem,
            reason="approval_context_required", audit_id=audit_id, step_id=ctx.step_id,
        )

    # done-step replay short-circuit: no second side effect, no approval churn
    done_step = _step_by_key(db, ctx.user_id, idem)
    if done_step is not None and done_step.status == "done":
        return _replay_result(
            db, ctx, spec, int(done_step.id), done_step.result_json, done_step.verified_json,
            idem, level, inputs_hash_value, now,
        )

    # (5) L3 pre-checks: rule enabled, allow-list, per-day limit, compensation
    if level >= 3:
        denial = _l3_decision(db, ctx, spec, rule, now)
        if denial is not None:
            decision, reason, refs = denial
            audit_id = _write_audit(
                db,
                user_id=ctx.user_id,
                actor=ctx.actor,
                tool=spec.name,
                decision=decision,
                level=level,
                run_id=ctx.run_id,
                step_id=ctx.step_id,
                inputs_hash=inputs_hash_value,
                refs=refs,
                now=now,
            )
            return InvocationResult(
                tool=spec.name, decision=decision, ok=False, level=level, cap=cap,
                inputs_hash=inputs_hash_value, idempotency_key=idem,
                reason=reason, audit_id=audit_id, step_id=ctx.step_id,
            )

    # (4)(6)(7)(8) the gated unit, retried on "database is locked" only
    outcome = _retry_locked(
        lambda: _run_unit(db, ctx, spec, payload, inputs_hash_value, idem, level, now, now_epoch)
    )
    kind = outcome["kind"]
    if kind == "ok":
        return InvocationResult(
            tool=spec.name,
            decision="allowed",
            ok=True,
            outcome="ok",
            level=level,
            cap=cap,
            approval_id=outcome.get("approval_id"),
            approval_status=outcome.get("approval_status"),
            inputs_hash=inputs_hash_value,
            idempotency_key=idem,
            result=outcome["result"],
            verified=outcome["verified"],
            audit_id=outcome["audit_id"],
            step_id=ctx.step_id,
        )
    if kind == "needs_approval":
        return InvocationResult(
            tool=spec.name,
            decision="needs_approval",
            ok=False,
            outcome=None,
            level=level,
            cap=cap,
            approval_id=outcome["approval_id"],
            approval_status=outcome.get("approval_status"),
            inputs_hash=inputs_hash_value,
            idempotency_key=idem,
            reason="approval_required",
            audit_id=outcome["audit_id"],
            step_id=ctx.step_id,
        )
    if kind == "replay":
        return _replay_result(
            db, ctx, spec, int(outcome["step_id"]), outcome.get("result_json"),
            outcome.get("verified_json"), idem, level, inputs_hash_value, now,
        )
    if kind == "handler_error":
        audit_id = _record_failure(
            db, ctx, spec, idem, level, inputs_hash_value, now,
            reason="handler_error", error_class=outcome.get("error_class"),
        )
        return InvocationResult(
            tool=spec.name, decision="allowed", ok=False, outcome="failed",
            level=level, cap=cap, inputs_hash=inputs_hash_value, idempotency_key=idem,
            reason="handler_error", error_class=outcome.get("error_class"),
            audit_id=audit_id, step_id=ctx.step_id,
        )
    # verify_failed
    audit_id = _record_failure(
        db, ctx, spec, idem, level, inputs_hash_value, now,
        reason="verify_failed", verified=outcome.get("verified"), result=outcome.get("result"),
    )
    return InvocationResult(
        tool=spec.name, decision="allowed", ok=False, outcome="failed",
        level=level, cap=cap, inputs_hash=inputs_hash_value, idempotency_key=idem,
        reason="verify_failed", result=outcome.get("result"),
        verified=outcome.get("verified"), audit_id=audit_id, step_id=ctx.step_id,
    )


# ---------------------------------------------------------------------------
# Compensation (Gate 9)
# ---------------------------------------------------------------------------


def compensate(
    db: Session, ctx: ToolContext, name: str, inputs: Any, result: Any, *, now: datetime | None = None
) -> dict:
    """Run the declared compensation of an L2/L3 tool inside a short transaction.

    Returns ``{ok, tool, compensated, restored, audit_id}``. An audit row with
    outcome ``compensated`` is appended in the compensation's own transaction
    and the bound step becomes ``compensated``.
    """
    if not isinstance(ctx, ToolContext):
        raise TypeError("ctx must be a ToolContext")
    spec = registry.get(str(name))
    if spec is None:
        raise LookupError(f"unknown tool: {name}")
    if spec.compensation is None or not spec.compensable:
        raise PermissionError(f"tool {name} declares no compensation")
    try:
        payload = _validate_inputs(spec, inputs)
    except (ValidationError, TypeError, ValueError) as exc:
        raise ValueError(f"invalid inputs for compensation of {name}") from exc
    now = now or _now_for(ctx)
    inputs_hash_value = registry.inputs_hash(payload)
    idem = spec.idempotency_key(ctx, spec.name, inputs_hash_value)

    def fn() -> dict:
        own = audit.begin_immediate(db)
        savepoint = None if own else db.begin_nested()
        try:
            restored = spec.compensation(_FlushOnlySession(db), ctx, payload, result or {})
            _apply_step_update(db, ctx, idem, "compensated", now, tool=spec.name)
            audit_row = audit.append(
                db,
                user_id=ctx.user_id,
                actor=ctx.actor,
                tool=spec.name,
                decision="allowed",
                outcome="compensated",
                run_id=ctx.run_id,
                step_id=ctx.step_id,
                level=spec.level,
                inputs_hash=inputs_hash_value,
                refs={"compensation": True, "step_id": ctx.step_id},
                now=now,
            )
            audit_id = int(audit_row.id)
            if own:
                db.commit()
            elif savepoint is not None and savepoint.is_active:
                savepoint.commit()
            return {
                "ok": True,
                "tool": spec.name,
                "compensated": True,
                "restored": restored,
                "audit_id": audit_id,
            }
        except Exception:
            _abort_unit(db, own, savepoint)
            raise

    return _retry_locked(fn)


# ---------------------------------------------------------------------------
# A-2 approval transitions used by the routes (approve / reject)
# ---------------------------------------------------------------------------


def _refusal_reason(row: Approval | None, inputs_hash_value: str, now_epoch: int) -> str:
    if row is None:
        return "not_found"
    if row.status != "pending":
        return "not_pending"
    if row.inputs_hash != inputs_hash_value:
        return "hash_mismatch"
    if int(row.expires_at) <= now_epoch:
        return "expired"
    return "not_pending"


def approve_approval(
    db: Session, user_id: int, *, approval_id: int, inputs_hash: str, now: datetime | None = None
) -> dict:
    """A-2 approve: one conditional UPDATE; row count 1 grants, row count 0 refuses (409)."""
    now = now or audit.utcnow()
    now_epoch = _epoch(now)

    def fn() -> dict:
        started = audit.begin_immediate(db)
        try:
            result = db.execute(
                update(Approval)
                .where(
                    Approval.id == approval_id,
                    Approval.user_id == user_id,
                    Approval.status == "pending",
                    Approval.inputs_hash == inputs_hash,
                    Approval.expires_at > now_epoch,
                )
                .values(status="approved", decided_by="user", decided_at=now)
                .execution_options(synchronize_session=False)
            )
            if int(result.rowcount or 0) == 1:
                row = (
                    db.query(Approval)
                    .filter(Approval.id == approval_id, Approval.user_id == user_id)
                    .populate_existing()
                    .one()
                )
                audit.append(
                    db,
                    user_id=user_id,
                    actor="owner_route",
                    tool=row.tool,
                    level=row.level,
                    decision="allowed",
                    outcome=None,
                    run_id=row.run_id,
                    step_id=row.step_id,
                    inputs_hash=row.inputs_hash,
                    refs={"approval_id": row.id, "event": "approved", "decided_by": "user"},
                    now=now,
                )
                data = {
                    "ok": True,
                    "approval_id": int(row.id),
                    "run_id": row.run_id,
                    "step_id": row.step_id,
                    "tool": row.tool,
                    "level": row.level,
                    "inputs_hash": row.inputs_hash,
                    "status": row.status,
                    "decided_by": row.decided_by,
                    "decided_at": now.isoformat(),
                    "expires_at": int(row.expires_at),
                    "reason": None,
                }
            else:
                row = (
                    db.query(Approval)
                    .filter(Approval.id == approval_id, Approval.user_id == user_id)
                    .populate_existing()
                    .first()
                )
                reason = _refusal_reason(row, inputs_hash, now_epoch)
                audit.append(
                    db,
                    user_id=user_id,
                    actor="owner_route",
                    tool=(row.tool if row is not None else "approval"),
                    level=(row.level if row is not None else None),
                    decision="denied",
                    outcome=None,
                    run_id=(row.run_id if row is not None else None),
                    step_id=(row.step_id if row is not None else None),
                    inputs_hash=inputs_hash,
                    refs={"approval_id": approval_id, "event": "approve_refused", "reason": reason},
                    now=now,
                )
                data = {"ok": False, "approval_id": approval_id, "reason": reason}
            if started:
                db.commit()
            return data
        except Exception:
            if started:
                db.rollback()
            raise

    data = _retry_locked(fn)
    if not data["ok"]:
        raise ApprovalRefused(data["reason"], approval_id=approval_id)
    return data


def reject_approval(
    db: Session, user_id: int, *, approval_id: int, inputs_hash: str, now: datetime | None = None
) -> dict:
    """A-2 reject: same conditional UPDATE to ``rejected``; the bound step becomes ``skipped``."""
    now = now or audit.utcnow()
    now_epoch = _epoch(now)

    def fn() -> dict:
        started = audit.begin_immediate(db)
        try:
            result = db.execute(
                update(Approval)
                .where(
                    Approval.id == approval_id,
                    Approval.user_id == user_id,
                    Approval.status == "pending",
                    Approval.inputs_hash == inputs_hash,
                    Approval.expires_at > now_epoch,
                )
                .values(status="rejected", decided_by="user", decided_at=now)
                .execution_options(synchronize_session=False)
            )
            if int(result.rowcount or 0) == 1:
                row = (
                    db.query(Approval)
                    .filter(Approval.id == approval_id, Approval.user_id == user_id)
                    .populate_existing()
                    .one()
                )
                skipped = db.execute(
                    update(WorkflowStep)
                    .where(
                        WorkflowStep.id == row.step_id,
                        WorkflowStep.user_id == user_id,
                        WorkflowStep.status.in_(("pending", "awaiting_approval")),
                    )
                    .values(status="skipped", finished_at=now)
                    .execution_options(synchronize_session=False)
                )
                audit.append(
                    db,
                    user_id=user_id,
                    actor="owner_route",
                    tool=row.tool,
                    level=row.level,
                    decision="denied",
                    outcome=None,
                    run_id=row.run_id,
                    step_id=row.step_id,
                    inputs_hash=row.inputs_hash,
                    refs={
                        "approval_id": row.id,
                        "event": "rejected",
                        "decided_by": "user",
                        "step_skipped": int(skipped.rowcount or 0),
                    },
                    now=now,
                )
                data = {
                    "ok": True,
                    "approval_id": int(row.id),
                    "run_id": row.run_id,
                    "step_id": row.step_id,
                    "tool": row.tool,
                    "level": row.level,
                    "inputs_hash": row.inputs_hash,
                    "status": row.status,
                    "decided_by": row.decided_by,
                    "decided_at": now.isoformat(),
                    "expires_at": int(row.expires_at),
                    "step_skipped": int(skipped.rowcount or 0),
                    "reason": None,
                }
            else:
                row = (
                    db.query(Approval)
                    .filter(Approval.id == approval_id, Approval.user_id == user_id)
                    .populate_existing()
                    .first()
                )
                reason = _refusal_reason(row, inputs_hash, now_epoch)
                audit.append(
                    db,
                    user_id=user_id,
                    actor="owner_route",
                    tool=(row.tool if row is not None else "approval"),
                    level=(row.level if row is not None else None),
                    decision="denied",
                    outcome=None,
                    run_id=(row.run_id if row is not None else None),
                    step_id=(row.step_id if row is not None else None),
                    inputs_hash=inputs_hash,
                    refs={"approval_id": approval_id, "event": "reject_refused", "reason": reason},
                    now=now,
                )
                data = {"ok": False, "approval_id": approval_id, "reason": reason}
            if started:
                db.commit()
            return data
        except Exception:
            if started:
                db.rollback()
            raise

    data = _retry_locked(fn)
    if not data["ok"]:
        raise ApprovalRefused(data["reason"], approval_id=approval_id)
    return data


# ---------------------------------------------------------------------------
# A-10 expiry (scheduler tick) and A-16 terminal input clearing (runs.py)
# ---------------------------------------------------------------------------


def expire_stale_approvals(
    db: Session, *, user_id: int | None = None, now: datetime | None = None
) -> dict:
    """Conditional pending -> expired for approvals past ``expires_at`` (audited; A-10).

    Never approves anything. Returns ``{expired, approval_ids}``.
    """
    now = now or audit.utcnow()
    now_epoch = _epoch(now)

    def fn() -> dict:
        started = audit.begin_immediate(db)
        try:
            query = db.query(Approval).filter(
                Approval.status == "pending", Approval.expires_at <= now_epoch
            )
            if user_id is not None:
                query = query.filter(Approval.user_id == user_id)
            rows = query.order_by(Approval.id.asc()).populate_existing().all()
            expired: list[int] = []
            for row in rows:
                res = db.execute(
                    update(Approval)
                    .where(
                        Approval.id == row.id,
                        Approval.status == "pending",
                        Approval.expires_at <= now_epoch,
                    )
                    .values(status="expired", decided_by="none")
                    .execution_options(synchronize_session=False)
                )
                if int(res.rowcount or 0) == 1:
                    audit.append(
                        db,
                        user_id=row.user_id,
                        actor="scheduler",
                        tool=row.tool,
                        level=row.level,
                        decision="denied",
                        outcome=None,
                        run_id=row.run_id,
                        step_id=row.step_id,
                        inputs_hash=row.inputs_hash,
                        refs={
                            "approval_id": row.id,
                            "event": "expired",
                            "reason": "expired",
                            "decided_by": "none",
                        },
                        now=now,
                    )
                    expired.append(int(row.id))
            if started:
                db.commit()
            return {"expired": len(expired), "approval_ids": expired}
        except Exception:
            if started:
                db.rollback()
            raise

    return _retry_locked(fn)


def clear_run_approval_inputs(db: Session, user_id: int, run_id: int) -> int:
    """A-16: NULL approvals.inputs_json for a run at terminal status (hash kept)."""

    def fn() -> int:
        started = audit.begin_immediate(db)
        try:
            res = db.execute(
                update(Approval)
                .where(
                    Approval.user_id == user_id,
                    Approval.run_id == run_id,
                    Approval.inputs_json.isnot(None),
                )
                .values(inputs_json=None)
                .execution_options(synchronize_session=False)
            )
            if started:
                db.commit()
            return int(res.rowcount or 0)
        except Exception:
            if started:
                db.rollback()
            raise

    return int(_retry_locked(fn))


__all__ = [
    "APPROVAL_TTL_SECONDS",
    "ApprovalRefused",
    "InvocationResult",
    "L3_ALLOWED_TOOLS",
    "L3_DEFAULT_PER_DAY",
    "OWNER_ONLY_ROUTES",
    "OWNER_ROUTE_TOKENS",
    "RETRY_DELAYS",
    "ToolContext",
    "approve_approval",
    "clear_run_approval_inputs",
    "compensate",
    "expire_stale_approvals",
    "invoke_tool",
    "reject_approval",
]
