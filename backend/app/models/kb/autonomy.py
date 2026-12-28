"""Phase 9 automation models — seven additive tables (PHASE9 §2.2, A-1).

Imported by ``app.models`` so ``Base.metadata.create_all`` creates these tables
on a fresh database and adds them to an old-schema copy without touching any
existing table or column. No existing table changes and no ``COLUMN_MIGRATIONS``
entry is needed.

Tables:
- ``automation_rules``: owner-written rule state per scope
  (``workflow:<key>`` or ``event:<type>``): ``enabled``, ``max_level`` 0-3,
  ``limits_json``. Unique ``(user_id, scope)``. Least-privilege defaults
  (disabled, L0) apply when a row is inserted without explicit values.
- ``workflow_runs``: one row per run, the source of truth for run status.
  ``trigger`` is ``user``, ``event`` or ``schedule``; ``request_text`` is
  stored only for user-triggered runs. ``progress`` is the count of finished
  steps out of ``step_count``.
- ``workflow_steps``: the planned/executed steps of a run. ``idempotency_key``
  is ``sha256(template_version_hash, run_id, ordinal, tool, inputs_hash)`` and
  is unique per user (``user_id`` scopes the key; A-14 keys step writes on
  ``(user_id, idempotency_key)``).
- ``approvals``: single-use L2+ approval history bound to run + step +
  ``inputs_hash``. ``expires_at`` is an integer UTC epoch second (so the
  conditional update of §2.4 compares in SQL). ``decided_by`` is ``user``,
  ``rule`` or ``none`` (A-8). ``inputs_json`` is the preview shown to the
  owner and is cleared to NULL when the run reaches a terminal status while
  ``inputs_hash`` is kept (A-16).
- ``action_audit``: append-only per-user hash chain (A-4). ``seq`` is unique
  per user; genesis ``prev_hash`` is 64 zeros. Appended by the audit writer
  only, inside ``BEGIN IMMEDIATE`` together with the side effect. Stores ids
  and hashes only — never note bodies, prompt text or grades.
- ``audit_chain_anchors``: anchor written before any action_audit prune (A-5)
  so retention does not break chain verification.
- ``automation_events``: deduplicated event inbox; ``dedupe_key`` is unique per
  user so a replay is a no-op. Scan cursors are stored as ``scan_cursor`` rows
  with no action. ``payload_json`` holds ids and dates only.

Closed vocabularies are enforced twice: module constants + CHECK constraints
here, and matching ``Enum`` values in ``app.schemas.automation``.
"""

from __future__ import annotations

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
    func,
)

from app.database import Base

# ---------------------------------------------------------------------------
# Closed vocabularies (PHASE9 §2.2, §2.5, A-8)
# ---------------------------------------------------------------------------

RUN_TRIGGERS = ("user", "event", "schedule")

RUN_STATUSES = (
    "queued",
    "planning",
    "awaiting_approval",
    "running",
    "paused",
    "verifying",
    "completed",
    "completed_with_skips",
    "failed",
    "cancelled",
    "interrupted",
)

STEP_STATUSES = (
    "pending",
    "awaiting_approval",
    "running",
    "done",
    "failed",
    "skipped",
    "compensated",
)

APPROVAL_STATUSES = ("pending", "approved", "rejected", "expired", "superseded")

DECIDED_BY_VALUES = ("user", "rule", "none")

AUDIT_ACTORS = ("planner", "user", "event", "scheduler", "settings", "owner_route")

AUDIT_DECISIONS = ("allowed", "needs_approval", "denied", "invalid", "limit")

AUDIT_OUTCOMES = ("ok", "failed", "skipped", "compensated")

EVENT_STATUSES = ("new", "processing", "done", "failed", "dead")


def _in_clause(column: str, values: tuple[str, ...]) -> str:
    """SQL ``column IN ('a', 'b')`` for a closed vocabulary tuple."""
    return f"{column} IN ({', '.join(repr(v) for v in values)})"


class AutomationRule(Base):
    """Owner-only rule state for a workflow or event scope."""

    __tablename__ = "automation_rules"
    __table_args__ = (
        UniqueConstraint("user_id", "scope", name="uq_automation_rules_user_scope"),
        CheckConstraint(
            "scope GLOB 'workflow:*' OR scope GLOB 'event:*'",
            name="ck_automation_rules_scope",
        ),
        CheckConstraint("max_level BETWEEN 0 AND 3", name="ck_automation_rules_max_level"),
    )

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    # workflow:<key> or event:<type>
    scope = Column(String(120), nullable=False)
    enabled = Column(Boolean, nullable=False, default=False)
    # Effective permission ceiling for this scope: 0..3.
    max_level = Column(Integer, nullable=False, default=0)
    limits_json = Column(Text, nullable=True)
    updated_at = Column(DateTime, nullable=True)


class WorkflowRun(Base):
    """One workflow run: status, plan, progress, leases (source of truth)."""

    __tablename__ = "workflow_runs"
    __table_args__ = (
        CheckConstraint(_in_clause("status", RUN_STATUSES), name="ck_workflow_runs_status"),
        CheckConstraint(_in_clause('"trigger"', RUN_TRIGGERS), name="ck_workflow_runs_trigger"),
        CheckConstraint(
            'request_text IS NULL OR "trigger" = \'user\'',
            name="ck_workflow_runs_request_text_user_only",
        ),
    )

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    workflow_key = Column(String(80), nullable=False)
    # user | event | schedule
    trigger = Column(String(20), nullable=False, default="user")
    # Stored only for user-triggered runs; NULL for event/schedule runs.
    request_text = Column(Text, nullable=True)
    # queued | planning | awaiting_approval | running | paused | verifying |
    # completed | completed_with_skips | failed | cancelled | interrupted
    status = Column(String(30), nullable=False, default="queued", index=True)
    params_json = Column(Text, nullable=True)
    plan_json = Column(Text, nullable=True)
    # Count of finished steps out of step_count.
    progress = Column(Integer, nullable=False, default=0)
    step_count = Column(Integer, nullable=False, default=0)
    tool_calls = Column(Integer, nullable=False, default=0)
    lease_owner = Column(String(120), nullable=True)
    lease_until = Column(DateTime, nullable=True)
    error_code = Column(String(60), nullable=True)
    created_at = Column(DateTime, nullable=False, server_default=func.now())
    updated_at = Column(DateTime, nullable=True)


class WorkflowStep(Base):
    """One planned/executed step of a run, with its per-user idempotency key."""

    __tablename__ = "workflow_steps"
    __table_args__ = (
        UniqueConstraint(
            "user_id", "idempotency_key", name="uq_workflow_steps_user_idempotency_key"
        ),
        CheckConstraint("level BETWEEN 0 AND 3", name="ck_workflow_steps_level"),
        CheckConstraint(_in_clause("status", STEP_STATUSES), name="ck_workflow_steps_status"),
    )

    id = Column(Integer, primary_key=True, index=True)
    # Owner of the run; scopes the idempotency_key uniqueness (A-14).
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    run_id = Column(Integer, ForeignKey("workflow_runs.id"), nullable=False, index=True)
    ordinal = Column(Integer, nullable=False)
    tool = Column(String(120), nullable=False)
    level = Column(Integer, nullable=False, default=0)
    inputs_json = Column(Text, nullable=True)
    inputs_hash = Column(String(64), nullable=False)
    template_version_hash = Column(String(64), nullable=False)
    # sha256(template_version_hash, run_id, ordinal, tool, inputs_hash)
    idempotency_key = Column(String(64), nullable=False)
    # pending | awaiting_approval | running | done | failed | skipped | compensated
    status = Column(String(20), nullable=False, default="pending")
    result_json = Column(Text, nullable=True)
    # {"expected": ..., "observed": ..., "ok": bool} from the read-back verify.
    verified_json = Column(Text, nullable=True)
    attempts = Column(Integer, nullable=False, default=0)
    started_at = Column(DateTime, nullable=True)
    finished_at = Column(DateTime, nullable=True)


class Approval(Base):
    """Single-use L2+ approval bound to run + step + inputs_hash (A-2, A-3, A-8)."""

    __tablename__ = "approvals"
    __table_args__ = (
        CheckConstraint("level BETWEEN 0 AND 3", name="ck_approvals_level"),
        CheckConstraint(_in_clause("status", APPROVAL_STATUSES), name="ck_approvals_status"),
        CheckConstraint(_in_clause("decided_by", DECIDED_BY_VALUES), name="ck_approvals_decided_by"),
    )

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    run_id = Column(Integer, ForeignKey("workflow_runs.id"), nullable=False, index=True)
    step_id = Column(Integer, ForeignKey("workflow_steps.id"), nullable=False, index=True)
    tool = Column(String(120), nullable=False)
    level = Column(Integer, nullable=False)
    inputs_hash = Column(String(64), nullable=False)
    # Owner-visible preview; set to NULL at terminal run status (A-16).
    inputs_json = Column(Text, nullable=True)
    # pending | approved | rejected | expired | superseded
    status = Column(String(20), nullable=False, default="pending")
    decided_at = Column(DateTime, nullable=True)
    # Integer UTC epoch seconds; compared in SQL by the conditional update.
    expires_at = Column(Integer, nullable=False)
    # user | rule | none
    decided_by = Column(String(10), nullable=False, default="none")


class ActionAudit(Base):
    """Append-only per-user audit hash chain (A-4). ids and hashes only."""

    __tablename__ = "action_audit"
    __table_args__ = (
        UniqueConstraint("user_id", "seq", name="uq_action_audit_user_seq"),
        CheckConstraint(_in_clause("actor", AUDIT_ACTORS), name="ck_action_audit_actor"),
        CheckConstraint(_in_clause("decision", AUDIT_DECISIONS), name="ck_action_audit_decision"),
        CheckConstraint(
            "outcome IS NULL OR " + _in_clause("outcome", AUDIT_OUTCOMES),
            name="ck_action_audit_outcome",
        ),
    )

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    seq = Column(Integer, nullable=False)
    prev_hash = Column(String(64), nullable=False)
    hash = Column(String(64), nullable=False)
    run_id = Column(Integer, ForeignKey("workflow_runs.id"), nullable=True)
    step_id = Column(Integer, ForeignKey("workflow_steps.id"), nullable=True)
    tool = Column(String(120), nullable=False)
    level = Column(Integer, nullable=True)
    # planner | user | event | scheduler | settings | owner_route
    actor = Column(String(20), nullable=False)
    # allowed | needs_approval | denied | invalid | limit
    decision = Column(String(20), nullable=False)
    # ok | failed | skipped | compensated (NULL when no handler ran)
    outcome = Column(String(20), nullable=True)
    inputs_hash = Column(String(64), nullable=True)
    # Ids only, never note bodies or prompt text.
    refs_json = Column(Text, nullable=True)
    created_at = Column(DateTime, nullable=False, server_default=func.now())


class AuditChainAnchor(Base):
    """Last-pruned action_audit row, written before any prune (A-5)."""

    __tablename__ = "audit_chain_anchors"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    seq = Column(Integer, nullable=False)
    hash = Column(String(64), nullable=False)
    created_at = Column(DateTime, nullable=False, server_default=func.now())


class AutomationEvent(Base):
    """Deduplicated event inbox; dedupe_key is unique per user (replay no-op)."""

    __tablename__ = "automation_events"
    __table_args__ = (
        UniqueConstraint("user_id", "dedupe_key", name="uq_automation_events_user_dedupe_key"),
        CheckConstraint(_in_clause("status", EVENT_STATUSES), name="ck_automation_events_status"),
    )

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    event_type = Column(String(80), nullable=False, index=True)
    # Scan cursors are stored as scan_cursor rows with no action.
    source_type = Column(String(40), nullable=True)
    source_id = Column(Integer, nullable=True)
    dedupe_key = Column(String(200), nullable=False)
    # Ids and dates only.
    payload_json = Column(Text, nullable=True)
    # new | processing | done | failed | dead
    status = Column(String(16), nullable=False, default="new")
    attempts = Column(Integer, nullable=False, default=0)
    next_attempt_at = Column(DateTime, nullable=True)
    last_error = Column(Text, nullable=True)
    created_at = Column(DateTime, nullable=False, server_default=func.now())
