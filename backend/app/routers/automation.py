"""Phase 9 automation routes (PHASE9 §2.10, §2.3, §2.4; A-2, A-3, A-7, A-13).

The Automation Centre API surface. Every response is typed by a Pydantic
contract frozen in P9-A (``app.schemas.automation``) — no raw dict responses.
The single exception is ``GET /api/automation/ceiling``: it is an owner-only
route named by the P9-B frozen ``OWNER_ONLY_ROUTES`` list but §2.10/P9-A froze
no ceiling schema, so the router declares the read-only ``CeilingOut``
(``{max_level}``), matching the P9-G part-1 UI contract assumption.

Route handlers call the service layer only:

* ``runs.py`` is the sole writer of ``workflow_runs.status`` (A-13): run control
  goes through ``runs.pause/resume/cancel/retry`` and the routes never write a
  run status themselves;
* approve/reject use the P9-B A-2 conditional transition helpers
  (``policy.approve_approval`` / ``policy.reject_approval``); the stored
  ``approvals.inputs_json`` is what runs, and the body carries only ``id`` and
  ``inputs_hash`` (A-3);
* the audit history is read from ``action_audit``; nothing here writes an audit
  row directly — the rule settings route uses ``audit.append``;
* starting a run (workflow_key + params, or natural-language text) goes through
  the P9-E ``nl`` module (``classify_intent`` then ``start_run``);
* event dead-letter retry goes through the P9-D ``events`` module
  (``manual_retry``).

P9-E and P9-D land in the same Wave 4 as this router, so both modules are
imported lazily inside their handlers (P9-F brief; orchestrator ruling on
2026-12-28: the interface is ``nl.classify_intent`` / ``nl.start_run`` and
``events.manual_retry``).

Identity (R2, A-9, decision 16): the backend is local-only and tokenless —
``services.users.current_user`` returns the single owner, so the rules,
approval and ceiling routes stay owner-only on trust in the local API boundary.
No auth token is verified here; any non-local exposure needs token auth first.

Owner-only routes (A-7): the endpoints marked with ``_owner_only`` must equal
``policy.OWNER_ONLY_ROUTES`` by exact ``(method, path)`` equality, never by
prefix. ``backend/tests/test_p9_routes.py`` enforces that equality against the
router's own route table.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any, Mapping

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy.orm import Session

from app.config import settings
from app.database import get_db
from app.models import User
from app.models.kb.autonomy import (
    ActionAudit,
    Approval,
    AutomationEvent,
    AutomationRule,
    WorkflowRun,
    WorkflowStep,
)
from app.schemas.automation import (
    ApprovalDecision,
    ApprovalOut,
    ApprovalStatus,
    AuditOut,
    EventOut,
    EventStatus,
    RuleIn,
    RuleOut,
    RunCreate,
    RunOut,
    RunStatus,
    StepOut,
)
from app.services.autonomy import audit, policy, registry, runs
from app.services.users import current_user

router = APIRouter(prefix="/api/automation", tags=["automation"])

#: Event types detected and dispatched by the scheduler (PHASE9 §2.6). P9-D
#: owns detection; these names are the closed event-rule scopes this router
#: exposes as defaults on ``GET /api/automation/rules`` and validates on
#: ``PUT /api/automation/rules/{scope}``.
EVENT_TYPES: tuple[str, ...] = (
    "deadline_approaching",
    "task_overdue",
    "academic_record_added",
    "assessment_completed",
    "study_plan_changed",
    "weekly_review_due",
)

#: ``automation_events.event_type`` marker for scan-cursor rows (PHASE9 §2.2:
#: stored in the event table with no action). They are not events: the history
#: and dead-letter views exclude them (P9-D ``events.SCAN_CURSOR_EVENT_TYPE``).
SCAN_CURSOR_EVENT_TYPE = "scan_cursor"

#: Query limits for the audit history route (default 100, max 500).
AUDIT_DEFAULT_LIMIT = 100
AUDIT_MAX_LIMIT = 500


class CeilingOut(BaseModel):
    """Read-only operator ceiling (``GET /api/automation/ceiling``; A-6).

    ``settings.AUTOMATION_MAX_LEVEL`` is a config value, never a DB row and
    never written by any route. Read from settings on every call, never cached.
    """

    max_level: int = Field(ge=0, le=3)


# ---------------------------------------------------------------------------
# A-7 owner-only route marker + small helpers
# ---------------------------------------------------------------------------


def _owner_only(fn):
    """Mark an endpoint as owner-only (§2.3, A-7).

    ``test_p9_routes.py`` collects the ``(method, path)`` pairs of endpoints
    carrying this flag and asserts exact set equality with
    ``policy.OWNER_ONLY_ROUTES`` — no prefix matching, no unplanned route.
    """
    fn.owner_only = True
    return fn


def _workflow_scope(workflow_key: str) -> str:
    return f"workflow:{workflow_key}"


def _event_scope(event_type: str) -> str:
    return f"event:{event_type}"


def _validate_scope(scope: str) -> str:
    """Validate an ``automation_rules.scope`` (``workflow:<key>`` or ``event:<type>``)."""
    if scope.startswith("workflow:"):
        key = scope[len("workflow:"):]
        if key not in registry.WORKFLOW_KEYS:
            raise HTTPException(
                status_code=422,
                detail={
                    "reason": "unknown_workflow_scope",
                    "scope": scope,
                    "allowed": list(registry.WORKFLOW_KEYS),
                },
            )
        return scope
    if scope.startswith("event:"):
        event_type = scope[len("event:"):]
        if event_type not in EVENT_TYPES:
            raise HTTPException(
                status_code=422,
                detail={
                    "reason": "unknown_event_scope",
                    "scope": scope,
                    "allowed": list(EVENT_TYPES),
                },
            )
        return scope
    raise HTTPException(status_code=422, detail={"reason": "invalid_scope", "scope": scope})


def _rule_out(scope: str, row: AutomationRule | None) -> RuleOut:
    """Stored rule state, or the least-privilege default (disabled, L0)."""
    if row is None:
        return RuleOut(scope=scope, enabled=False, max_level=0, limits={}, updated_at=None)
    return RuleOut.model_validate(row)


def _load_rule(db: Session, user_id: int, scope: str) -> AutomationRule | None:
    return (
        db.query(AutomationRule)
        .filter(AutomationRule.user_id == user_id, AutomationRule.scope == scope)
        .populate_existing()
        .first()
    )


def _load_approval(db: Session, user_id: int, approval_id: int) -> Approval | None:
    return (
        db.query(Approval)
        .filter(Approval.id == approval_id, Approval.user_id == user_id)
        .populate_existing()
        .first()
    )


def _run_out(
    run: WorkflowRun,
    *,
    steps: list[WorkflowStep] | None = None,
    approvals: list[Approval] | None = None,
) -> RunOut:
    """ORM run -> ``RunOut`` (list rows omit steps/approvals; detail carries them)."""
    out = RunOut.model_validate(run)
    if steps is not None:
        out.steps = [StepOut.model_validate(step) for step in steps]
    if approvals is not None:
        out.approvals = [ApprovalOut.model_validate(approval) for approval in approvals]
    return out


def _run_detail(db: Session, user_id: int, run_id: int) -> RunOut:
    """Run detail with its steps (ordinal order) and approvals; 404 when unknown."""
    run = runs.get_run(db, run_id, user_id=user_id)
    if run is None:
        raise HTTPException(
            status_code=404, detail={"reason": "run_not_found", "run_id": run_id}
        )
    steps = (
        db.query(WorkflowStep)
        .filter(WorkflowStep.run_id == run_id, WorkflowStep.user_id == user_id)
        .order_by(WorkflowStep.ordinal.asc(), WorkflowStep.id.asc())
        .populate_existing()
        .all()
    )
    approvals = (
        db.query(Approval)
        .filter(Approval.run_id == run_id, Approval.user_id == user_id)
        .order_by(Approval.id.asc())
        .populate_existing()
        .all()
    )
    return _run_out(run, steps=list(steps), approvals=list(approvals))


def _transition_error(exc: runs.RunTransitionError, run_id: int) -> HTTPException:
    """Map a refused run transition: not found -> 404, illegal state -> 409."""
    status_code = 404 if exc.reason == "not_found" else 409
    return HTTPException(
        status_code=status_code,
        detail={
            "reason": exc.reason,
            "run_id": run_id,
            "from_status": exc.from_status,
            "to_status": exc.to_status,
        },
    )


def _resume_after_decision(db: Session, user_id: int, run_id: int) -> None:
    """Resume an awaiting-approval run after an approve/reject decision (§2.4).

    ``runs.resume`` is the only path that changes the run status (A-13). A
    concurrent transition may have moved the run first; that refusal is not an
    error for a decision that the owner route already recorded.
    """
    run = runs.get_run(db, run_id, user_id=user_id)
    if run is None or run.status not in ("awaiting_approval", "paused", "interrupted"):
        return
    try:
        runs.resume(db, user_id, run_id, dispatch=True)
    except runs.RunTransitionError:
        return


def _nl_module():
    """P9-E NL pipeline module, imported lazily (Wave 4 lands beside P9-F)."""
    from app.services.autonomy import nl

    return nl


def _events_module():
    """P9-D events module, imported lazily (Wave 4 lands beside P9-F)."""
    from app.services.autonomy import events

    return events


def _events_module_if_present():
    try:
        return _events_module()
    except ImportError:
        return None


def _start_workflow_run(nl, db: Session, user_id: int, workflow_key: str, params: dict, request_text: str | None):
    """Call the P9-E run entry (agreed name ``nl.start_run``; live name ``start_workflow_run``)."""
    starter = getattr(nl, "start_run", None) or getattr(nl, "start_workflow_run", None)
    if starter is None:
        raise HTTPException(status_code=503, detail={"reason": "nl_planner_unavailable"})
    return starter(db, user_id, workflow_key, params, request_text=request_text)


def _manual_retry_event(events, db: Session, user_id: int, event_id: int):
    """Call the P9-D manual retry entry (agreed ``manual_retry``; live ``retry_event``)."""
    retry = getattr(events, "manual_retry", None) or getattr(events, "retry_event", None)
    if retry is None:
        raise HTTPException(status_code=503, detail={"reason": "events_module_unavailable"})
    return retry(db, user_id, event_id)


def _validate_workflow_params(workflow_key: str, params: Mapping[str, Any]) -> dict[str, Any]:
    """Validate params against the fixed template's Pydantic model before ``nl.start_run``.

    Frozen P9-E/P9-F contract (orchestrator, 2026-12-28): ``template.params_model``
    validates the params before the P9-E run entry; extra keys (including a
    supplied ``level``) are rejected here with 422. When the P9-E workflow
    catalog is not present on this base, ``nl.start_run`` validates the params
    itself and reports the same 422 through the ValueError/ValidationError path.
    """
    try:
        from app.services.autonomy.workflows import get_workflow
    except ImportError:
        return dict(params)
    template = get_workflow(workflow_key)
    if template is None:
        raise HTTPException(
            status_code=422,
            detail={"reason": "unknown_workflow", "workflow_key": workflow_key},
        )
    try:
        validated = template.params_model.model_validate(dict(params))
    except ValidationError as exc:
        raise HTTPException(
            status_code=422,
            detail={"reason": "invalid_params", "message": str(exc)[:500]},
        )
    return validated.model_dump(mode="json")


def _run_id_of(value: Any) -> int | None:
    """Extract a run id from whatever the P9-E planner returns."""
    if value is None:
        return None
    if isinstance(value, int):
        return int(value)
    if isinstance(value, Mapping):
        raw = value.get("run_id", value.get("id"))
        return int(raw) if raw is not None else None
    raw = getattr(value, "id", None)
    return int(raw) if raw is not None else None


# ---------------------------------------------------------------------------
# Workflows, rules and the operator ceiling
# ---------------------------------------------------------------------------


@router.get("/workflows", response_model=list[RuleOut])
def list_workflows(
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> list[RuleOut]:
    """Six workflows with their stored rule state (defaults when unset)."""
    uid = int(current_user.id)
    scopes = [_workflow_scope(key) for key in registry.WORKFLOW_KEYS]
    rows = (
        db.query(AutomationRule)
        .filter(AutomationRule.user_id == uid, AutomationRule.scope.in_(scopes))
        .populate_existing()
        .all()
    )
    by_scope = {row.scope: row for row in rows}
    return [_rule_out(scope, by_scope.get(scope)) for scope in scopes]


@router.put("/rules/{scope}", response_model=RuleOut)
@_owner_only
def put_rule(
    scope: str,
    data: RuleIn,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> RuleOut:
    """Owner-only settings route: enable, max_level and limits for one scope.

    This is the only way rules change (decision 10: never an agent tool). The
    stored ``max_level`` is the owner's intent; the policy caps every tool call
    by it and by ``settings.AUTOMATION_MAX_LEVEL`` read per call (A-6).
    """
    uid = int(current_user.id)
    _validate_scope(scope)
    now = audit.utcnow()
    limits = dict(data.limits or {})
    limits_json = audit.canonical_json(limits)
    inputs_hash = audit.sha256_hex(
        audit.canonical_json(
            {
                "scope": scope,
                "enabled": bool(data.enabled),
                "max_level": int(data.max_level),
                "limits": limits,
            }
        )
    )
    try:
        row = _load_rule(db, uid, scope)
        if row is None:
            row = AutomationRule(
                user_id=uid,
                scope=scope,
                enabled=bool(data.enabled),
                max_level=int(data.max_level),
                limits_json=limits_json,
                updated_at=now,
            )
            db.add(row)
        else:
            row.enabled = bool(data.enabled)
            row.max_level = int(data.max_level)
            row.limits_json = limits_json
            row.updated_at = now
        db.flush()
        audit.append(
            db,
            user_id=uid,
            actor="settings",
            tool="automation.rule",
            level=int(data.max_level),
            decision="allowed",
            inputs_hash=inputs_hash,
            refs={
                "scope": scope,
                "enabled": bool(data.enabled),
                "max_level": int(data.max_level),
            },
            now=now,
        )
        db.commit()
    except Exception:
        db.rollback()
        raise
    stored = _load_rule(db, uid, scope)
    assert stored is not None
    return RuleOut.model_validate(stored)


@router.get("/rules", response_model=list[RuleOut])
def list_rules(
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> list[RuleOut]:
    """All rules and event triggers: six workflows, six event types, plus any row."""
    uid = int(current_user.id)
    scopes = [_workflow_scope(key) for key in registry.WORKFLOW_KEYS] + [
        _event_scope(event_type) for event_type in EVENT_TYPES
    ]
    rows = (
        db.query(AutomationRule)
        .filter(AutomationRule.user_id == uid)
        .populate_existing()
        .all()
    )
    by_scope = {row.scope: row for row in rows}
    known = set(scopes)
    extra = sorted(scope for scope in by_scope if scope not in known)
    return [_rule_out(scope, by_scope.get(scope)) for scope in scopes + extra]


@router.get("/ceiling", response_model=CeilingOut)
@_owner_only
def read_ceiling(
    current_user: User = Depends(current_user),
) -> CeilingOut:
    """Owner-only read of the operator ceiling (A-6); config, no write route."""
    return CeilingOut(max_level=int(settings.AUTOMATION_MAX_LEVEL))


# ---------------------------------------------------------------------------
# Runs: start, list, detail, control
# ---------------------------------------------------------------------------


@router.post("/runs", response_model=RunOut)
def create_run(
    data: RunCreate,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> RunOut:
    """Start a run from ``workflow_key`` + params, or from text via P9-E ``nl``.

    The request never supplies a level (``RunCreate`` forbids extra keys). The
    plan comes from the fixed workflow template and levels from the registry;
    params are validated with ``template.params_model`` before the P9-E
    ``nl.start_run`` entry creates the run and dispatches it (in pytest / sync
    mode the executor runs inline, so the response already shows steps, levels
    and any approvals needed).
    """
    uid = int(current_user.id)
    nl = _nl_module()
    request_text = (data.text or "").strip() or None
    if data.workflow_key is not None:
        workflow_key = data.workflow_key
        params = dict(data.params or {})
    else:
        text = request_text or ""
        try:
            intent = nl.classify_intent(db, uid, text)
        except nl.IntentRejected as exc:
            raise HTTPException(
                status_code=422,
                detail={
                    "reason": "intent_rejected",
                    "detail": getattr(exc, "reason", None) or str(exc),
                },
            )
        if intent is None:
            raise HTTPException(
                status_code=422,
                detail={"reason": "no_matching_workflow", "text": text},
            )
        workflow_key = str(intent.workflow_key)
        params = dict(intent.params or {})
    if workflow_key not in registry.WORKFLOW_KEYS:
        raise HTTPException(
            status_code=422,
            detail={"reason": "unknown_workflow", "workflow_key": workflow_key},
        )
    params = _validate_workflow_params(workflow_key, params)
    try:
        run = _start_workflow_run(nl, db, uid, workflow_key, params, request_text)
    except ValidationError as exc:
        raise HTTPException(
            status_code=422,
            detail={"reason": "invalid_params", "message": str(exc)[:500]},
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=422,
            detail={"reason": "invalid_run_request", "message": str(exc)[:500]},
        )
    run_id = _run_id_of(run)
    if run_id is None:
        raise HTTPException(status_code=500, detail={"reason": "run_not_created"})
    return _run_detail(db, uid, run_id)


@router.get("/runs", response_model=list[RunOut])
def list_runs(
    status: RunStatus | None = Query(default=None),
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> list[RunOut]:
    """Run list (newest first), optionally filtered by status; steps omitted."""
    uid = int(current_user.id)
    query = db.query(WorkflowRun).filter(WorkflowRun.user_id == uid)
    if status is not None:
        query = query.filter(WorkflowRun.status == status.value)
    rows = query.order_by(WorkflowRun.id.desc()).populate_existing().all()
    return [_run_out(row) for row in rows]


@router.get("/runs/{id}", response_model=RunOut)
def get_run(
    id: int,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> RunOut:
    """Run detail with steps (status + verified object) and the run's approvals."""
    return _run_detail(db, int(current_user.id), id)


@router.post("/runs/{id}/pause", response_model=RunOut)
def pause_run(
    id: int,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> RunOut:
    """Pause a running run (``running -> paused``; checked by runs.py)."""
    uid = int(current_user.id)
    try:
        runs.pause(db, uid, id)
    except runs.RunTransitionError as exc:
        raise _transition_error(exc, id)
    return _run_detail(db, uid, id)


@router.post("/runs/{id}/resume", response_model=RunOut)
def resume_run(
    id: int,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> RunOut:
    """Resume a paused/interrupted/awaiting run; L2 still needs a live approval."""
    uid = int(current_user.id)
    try:
        runs.resume(db, uid, id, dispatch=True)
    except runs.RunTransitionError as exc:
        raise _transition_error(exc, id)
    return _run_detail(db, uid, id)


@router.post("/runs/{id}/cancel", response_model=RunOut)
def cancel_run(
    id: int,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> RunOut:
    """Cancel a running run (cooperative, checked before the next step)."""
    uid = int(current_user.id)
    try:
        runs.cancel(db, uid, id)
    except runs.RunTransitionError as exc:
        raise _transition_error(exc, id)
    return _run_detail(db, uid, id)


@router.post("/runs/{id}/retry", response_model=RunOut)
@_owner_only
def retry_run(
    id: int,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> RunOut:
    """Owner-only manual retry of a failed run (``failed -> queued``; immediate)."""
    uid = int(current_user.id)
    try:
        runs.retry(db, uid, id, dispatch=True)
    except runs.RunTransitionError as exc:
        raise _transition_error(exc, id)
    return _run_detail(db, uid, id)


# ---------------------------------------------------------------------------
# Approvals: queue, approve, reject (A-2, A-3, A-8)
# ---------------------------------------------------------------------------


@router.get("/approvals", response_model=list[ApprovalOut])
def list_approvals(
    status: ApprovalStatus = Query(default=ApprovalStatus.PENDING),
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> list[ApprovalOut]:
    """Approval queue/history filtered by status (default: pending)."""
    uid = int(current_user.id)
    rows = (
        db.query(Approval)
        .filter(Approval.user_id == uid, Approval.status == status.value)
        .order_by(Approval.id.asc())
        .populate_existing()
        .all()
    )
    return [ApprovalOut.model_validate(row) for row in rows]


@router.post("/approvals/{id}/approve", response_model=ApprovalOut)
@_owner_only
def approve_approval_route(
    id: int,
    data: ApprovalDecision,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> ApprovalOut:
    """Owner-only approve decision (A-2, A-3; never an agent tool).

    One conditional UPDATE decides: row count 1 grants and resumes the run; on
    0 the P9-B helper re-reads the row, names the refusal and writes a denied
    audit row (``ApprovalRefused``), mapped here to HTTP 409. The body carries
    only ``id`` and ``inputs_hash``; the executed input is always the stored
    ``approvals.inputs_json`` (never an approver-supplied payload).
    """
    uid = int(current_user.id)
    if int(data.id) != int(id):
        raise HTTPException(
            status_code=422,
            detail={
                "reason": "approval_id_mismatch",
                "path_id": int(id),
                "body_id": int(data.id),
            },
        )
    try:
        result = policy.approve_approval(
            db, uid, approval_id=int(id), inputs_hash=data.inputs_hash
        )
    except policy.ApprovalRefused as exc:
        raise HTTPException(
            status_code=409,
            detail={
                "reason": exc.reason,
                "approval_id": int(id),
                "decision": "denied",
            },
        )
    _resume_after_decision(db, uid, int(result["run_id"]))
    row = _load_approval(db, uid, int(id))
    if row is None:
        raise HTTPException(
            status_code=404, detail={"reason": "not_found", "approval_id": int(id)}
        )
    return ApprovalOut.model_validate(row)


@router.post("/approvals/{id}/reject", response_model=ApprovalOut)
@_owner_only
def reject_approval_route(
    id: int,
    data: ApprovalDecision,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> ApprovalOut:
    """Owner-only reject decision (A-2, A-3): same conditional update to rejected.

    The bound step becomes ``skipped`` and the run continues (or fails by plan
    rule) after ``runs.resume``; a refusal maps to HTTP 409 exactly like approve.
    """
    uid = int(current_user.id)
    if int(data.id) != int(id):
        raise HTTPException(
            status_code=422,
            detail={
                "reason": "approval_id_mismatch",
                "path_id": int(id),
                "body_id": int(data.id),
            },
        )
    try:
        result = policy.reject_approval(
            db, uid, approval_id=int(id), inputs_hash=data.inputs_hash
        )
    except policy.ApprovalRefused as exc:
        raise HTTPException(
            status_code=409,
            detail={
                "reason": exc.reason,
                "approval_id": int(id),
                "decision": "denied",
            },
        )
    _resume_after_decision(db, uid, int(result["run_id"]))
    row = _load_approval(db, uid, int(id))
    if row is None:
        raise HTTPException(
            status_code=404, detail={"reason": "not_found", "approval_id": int(id)}
        )
    return ApprovalOut.model_validate(row)


# ---------------------------------------------------------------------------
# Audit history and event inbox
# ---------------------------------------------------------------------------


@router.get("/audit", response_model=list[AuditOut])
def list_audit(
    run_id: int | None = Query(default=None, ge=1),
    limit: int = Query(default=AUDIT_DEFAULT_LIMIT, ge=1, le=AUDIT_MAX_LIMIT),
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> list[AuditOut]:
    """Audit history (newest first, ids and hashes only), optionally by run."""
    uid = int(current_user.id)
    query = db.query(ActionAudit).filter(ActionAudit.user_id == uid)
    if run_id is not None:
        query = query.filter(ActionAudit.run_id == run_id)
    rows = (
        query.order_by(ActionAudit.seq.desc()).limit(int(limit)).populate_existing().all()
    )
    return [AuditOut.model_validate(row) for row in rows]


@router.get("/events", response_model=list[EventOut])
def list_events(
    status: EventStatus | None = Query(default=None),
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> list[EventOut]:
    """Event history and dead letters, optionally filtered by status.

    Uses the P9-D ``events.list_events`` helper (scan-cursor rows excluded by
    default) when merged; otherwise reads ``automation_events`` directly with
    the same exclusions.
    """
    uid = int(current_user.id)
    status_value = status.value if status is not None else None
    events = _events_module_if_present()
    if events is not None and hasattr(events, "list_events"):
        rows = events.list_events(db, uid, status=status_value)
        return [EventOut.model_validate(row) for row in rows]
    query = db.query(AutomationEvent).filter(
        AutomationEvent.user_id == uid,
        AutomationEvent.event_type != SCAN_CURSOR_EVENT_TYPE,
    )
    if status_value is not None:
        query = query.filter(AutomationEvent.status == status_value)
    rows = (
        query.order_by(AutomationEvent.created_at.desc(), AutomationEvent.id.desc())
        .populate_existing()
        .all()
    )
    return [EventOut.model_validate(row) for row in rows]


@router.post("/events/{id}/retry", response_model=EventOut)
@_owner_only
def retry_event(
    id: int,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> EventOut:
    """Owner-only dead-letter retry through the P9-D events module path.

    ``events.manual_retry(db, user_id, event_id)`` resets a dead or failed event
    to ``new`` (audited by P9-D) so the next scheduler tick can dispatch it.
    """
    uid = int(current_user.id)
    row = (
        db.query(AutomationEvent)
        .filter(AutomationEvent.id == int(id), AutomationEvent.user_id == uid)
        .populate_existing()
        .first()
    )
    if row is None:
        raise HTTPException(
            status_code=404, detail={"reason": "not_found", "event_id": int(id)}
        )
    events = _events_module()
    try:
        _manual_retry_event(events, db, uid, int(id))
    except LookupError:
        raise HTTPException(
            status_code=404, detail={"reason": "not_found", "event_id": int(id)}
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=409,
            detail={
                "reason": getattr(exc, "reason", None) or str(exc) or "not_retryable",
                "event_id": int(id),
            },
        )
    refreshed = (
        db.query(AutomationEvent)
        .filter(AutomationEvent.id == int(id), AutomationEvent.user_id == uid)
        .populate_existing()
        .first()
    )
    if refreshed is None:
        raise HTTPException(
            status_code=404, detail={"reason": "not_found", "event_id": int(id)}
        )
    return EventOut.model_validate(refreshed)


__all__ = ["EVENT_TYPES", "SCAN_CURSOR_EVENT_TYPE", "CeilingOut", "router"]
