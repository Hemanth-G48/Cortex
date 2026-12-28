"""Pydantic contracts for Phase 9 automation (PHASE9 §2.10, frozen in Wave 1).

P9-F routes and P9-G frontend build against these shapes; later changes need an
explicit contract change. Mirrors: frontend/src/services/api/types/automation.ts.

Closed vocabularies match ``app.models.kb.autonomy``; the DB tables also carry
CHECK constraints on every vocabulary column, so invalid values are rejected at
both layers. ``StepOut.verified`` is the read-back verification object
``{expected, observed, ok}``.

Privacy: an approval's ``inputs`` is the preview the owner sees; it is cleared
to NULL at terminal run status (A-16) while ``inputs_hash`` is kept. Audit and
event contracts carry ids, hashes and bounded metadata only — never note
bodies, prompt text or grades. Request bodies reject extra keys, so a level or
other permission field can never be supplied in the request (Gate 2).
"""

from __future__ import annotations

import json
from datetime import datetime
from enum import Enum
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


def _parse_json(v):
    """ORM JSON text column -> Python value (None stays None)."""
    if isinstance(v, str):
        try:
            return json.loads(v)
        except (ValueError, TypeError):
            return None
    return v


# ---------------------------------------------------------------------------
# Closed vocabularies (mirror app.models.kb.autonomy)
# ---------------------------------------------------------------------------


class RunTrigger(str, Enum):
    USER = "user"
    EVENT = "event"
    SCHEDULE = "schedule"


class RunStatus(str, Enum):
    QUEUED = "queued"
    PLANNING = "planning"
    AWAITING_APPROVAL = "awaiting_approval"
    RUNNING = "running"
    PAUSED = "paused"
    VERIFYING = "verifying"
    COMPLETED = "completed"
    COMPLETED_WITH_SKIPS = "completed_with_skips"
    FAILED = "failed"
    CANCELLED = "cancelled"
    INTERRUPTED = "interrupted"


class StepStatus(str, Enum):
    PENDING = "pending"
    AWAITING_APPROVAL = "awaiting_approval"
    RUNNING = "running"
    DONE = "done"
    FAILED = "failed"
    SKIPPED = "skipped"
    COMPENSATED = "compensated"


class ApprovalStatus(str, Enum):
    PENDING = "pending"
    APPROVED = "approved"
    REJECTED = "rejected"
    EXPIRED = "expired"
    SUPERSEDED = "superseded"


class DecidedBy(str, Enum):
    USER = "user"
    RULE = "rule"
    NONE = "none"


class AuditActor(str, Enum):
    PLANNER = "planner"
    USER = "user"
    EVENT = "event"
    SCHEDULER = "scheduler"
    SETTINGS = "settings"
    OWNER_ROUTE = "owner_route"


class AuditDecision(str, Enum):
    ALLOWED = "allowed"
    NEEDS_APPROVAL = "needs_approval"
    DENIED = "denied"
    INVALID = "invalid"
    LIMIT = "limit"


class AuditOutcome(str, Enum):
    OK = "ok"
    FAILED = "failed"
    SKIPPED = "skipped"
    COMPENSATED = "compensated"


class EventStatus(str, Enum):
    NEW = "new"
    PROCESSING = "processing"
    DONE = "done"
    FAILED = "failed"
    DEAD = "dead"


_OUT_CFG = ConfigDict(from_attributes=True, populate_by_name=True)
_IN_CFG = ConfigDict(extra="forbid")


# ---------------------------------------------------------------------------
# Steps, runs and approvals (responses)
# ---------------------------------------------------------------------------


class VerifiedOut(BaseModel):
    """Read-back verification recorded on a step: ``{expected, observed, ok}``."""

    expected: Any = None
    observed: Any = None
    ok: bool = False


class StepOut(BaseModel):
    model_config = _OUT_CFG

    id: int
    user_id: int
    run_id: int
    ordinal: int
    tool: str
    level: int = Field(ge=0, le=3)
    inputs: dict[str, Any] = Field(default_factory=dict, validation_alias="inputs_json")
    inputs_hash: str
    template_version_hash: str
    idempotency_key: str
    status: StepStatus
    result: Any = Field(default=None, validation_alias="result_json")
    verified: VerifiedOut | None = Field(default=None, validation_alias="verified_json")
    attempts: int = 0
    started_at: datetime | None = None
    finished_at: datetime | None = None

    @field_validator("inputs", mode="before")
    @classmethod
    def _inputs(cls, v):
        parsed = _parse_json(v)
        return {} if parsed is None else parsed

    @field_validator("result", "verified", mode="before")
    @classmethod
    def _json_obj(cls, v):
        return _parse_json(v)


class ApprovalOut(BaseModel):
    model_config = _OUT_CFG

    id: int
    user_id: int
    run_id: int
    step_id: int
    tool: str
    level: int
    inputs_hash: str
    # NULL once the run reached a terminal status (A-16); inputs_hash stays.
    inputs: dict[str, Any] | None = Field(default=None, validation_alias="inputs_json")
    status: ApprovalStatus
    decided_at: datetime | None = None
    # Integer UTC epoch seconds.
    expires_at: int
    decided_by: DecidedBy = DecidedBy.NONE

    @field_validator("inputs", mode="before")
    @classmethod
    def _inputs(cls, v):
        return _parse_json(v)


class RunOut(BaseModel):
    model_config = _OUT_CFG

    id: int
    user_id: int
    workflow_key: str
    trigger: RunTrigger
    request_text: str | None = None
    status: RunStatus
    params: dict[str, Any] = Field(default_factory=dict, validation_alias="params_json")
    plan: list[dict[str, Any]] = Field(default_factory=list, validation_alias="plan_json")
    # Count of finished steps out of step_count.
    progress: int = 0
    step_count: int = 0
    tool_calls: int = 0
    lease_owner: str | None = None
    lease_until: datetime | None = None
    error_code: str | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None
    # Detail view carries steps and the run's approvals; list rows may omit them.
    steps: list[StepOut] = []
    approvals: list[ApprovalOut] = []

    @field_validator("params", mode="before")
    @classmethod
    def _params(cls, v):
        parsed = _parse_json(v)
        return {} if parsed is None else parsed

    @field_validator("plan", mode="before")
    @classmethod
    def _plan(cls, v):
        parsed = _parse_json(v)
        return [] if parsed is None else parsed


# ---------------------------------------------------------------------------
# Audit, rules and events (responses + rule input)
# ---------------------------------------------------------------------------


class AuditOut(BaseModel):
    model_config = _OUT_CFG

    id: int
    user_id: int
    seq: int
    prev_hash: str
    hash: str
    run_id: int | None = None
    step_id: int | None = None
    tool: str
    level: int | None = None
    actor: AuditActor
    decision: AuditDecision
    outcome: AuditOutcome | None = None
    inputs_hash: str | None = None
    refs: dict[str, Any] = Field(default_factory=dict, validation_alias="refs_json")
    created_at: datetime | None = None

    @field_validator("refs", mode="before")
    @classmethod
    def _refs(cls, v):
        parsed = _parse_json(v)
        return {} if parsed is None else parsed


class RuleIn(BaseModel):
    """``PUT /api/automation/rules/{scope}`` body. Extra keys are rejected."""

    model_config = _IN_CFG

    enabled: bool
    max_level: int = Field(ge=0, le=3)
    limits: dict[str, Any] = Field(default_factory=dict)


class RuleOut(BaseModel):
    model_config = _OUT_CFG

    # workflow:<key> or event:<type>
    scope: str
    enabled: bool
    max_level: int = Field(ge=0, le=3)
    limits: dict[str, Any] = Field(default_factory=dict, validation_alias="limits_json")
    updated_at: datetime | None = None

    @field_validator("limits", mode="before")
    @classmethod
    def _limits(cls, v):
        parsed = _parse_json(v)
        return {} if parsed is None else parsed


class EventOut(BaseModel):
    model_config = _OUT_CFG

    id: int
    user_id: int
    event_type: str
    source_type: str | None = None
    source_id: int | None = None
    dedupe_key: str
    payload: dict[str, Any] = Field(default_factory=dict, validation_alias="payload_json")
    status: EventStatus
    attempts: int = 0
    next_attempt_at: datetime | None = None
    last_error: str | None = None
    created_at: datetime | None = None

    @field_validator("payload", mode="before")
    @classmethod
    def _payload(cls, v):
        parsed = _parse_json(v)
        return {} if parsed is None else parsed


# ---------------------------------------------------------------------------
# Requests
# ---------------------------------------------------------------------------


class RunCreate(BaseModel):
    """``POST /api/automation/runs`` body: workflow_key + params, or NL text.

    The request never supplies a level; extra keys are rejected.
    """

    model_config = _IN_CFG

    workflow_key: str | None = None
    params: dict[str, Any] = Field(default_factory=dict)
    # Natural-language request; stored as request_text only for user-triggered runs.
    text: str | None = None

    @model_validator(mode="after")
    def _source_required(self):
        if not self.workflow_key and not (self.text and self.text.strip()):
            raise ValueError("workflow_key or text is required")
        return self


class ApprovalDecision(BaseModel):
    """Approve/reject body (A-3): only ``id`` and ``inputs_hash`` are accepted.

    The executed input is always the stored ``approvals.inputs_json``, never a
    payload sent by the approver.
    """

    model_config = _IN_CFG

    id: int
    inputs_hash: str


__all__ = [
    "ApprovalDecision",
    "ApprovalOut",
    "ApprovalStatus",
    "AuditActor",
    "AuditDecision",
    "AuditOutcome",
    "AuditOut",
    "DecidedBy",
    "EventOut",
    "EventStatus",
    "RuleIn",
    "RuleOut",
    "RunCreate",
    "RunOut",
    "RunStatus",
    "RunTrigger",
    "StepOut",
    "StepStatus",
    "VerifiedOut",
]
