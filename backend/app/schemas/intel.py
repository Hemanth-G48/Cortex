"""Pydantic contracts for Phase 8 Intelligence (P8-01..P8-07).

Frozen by W-A (report section 2.13). Other workstreams fill these payloads and
must not change a field's meaning. Mirrors: frontend/src/services/api/types/intel.ts.

Rules encoded here:
- ``evidence`` on a recommendation is required and non-empty.
- ``prediction`` is always labelled ``estimate``; facts and predictions are
  separate fields.
- Inferred values carry ``confidence: "inferred"``; values the user typed carry
  ``"confirmed"``.
- Every item states its ``freshness`` and, where it can expire, when it is
  re-evaluated.
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

Freshness = Literal["fresh", "stale", "unknown"]
SourceStatus = Literal["ok", "empty", "unavailable"]
Confidence = Literal["confirmed", "inferred"]
ReevaluateWhen = Literal["evidence_changed", "deadline_passed", "expires"]


# ---------------------------------------------------------------------------
# Shared evidence (P8-01 provenance)
# ---------------------------------------------------------------------------


class EvidenceRef(BaseModel):
    """One source row that produced a value. ``source`` is ``table:id``."""

    source: str
    as_of: datetime | None
    freshness: Freshness
    label: str


# ---------------------------------------------------------------------------
# Context engine (P8-01)
# ---------------------------------------------------------------------------


class ContextItem(BaseModel):
    source: str
    as_of: datetime | None
    freshness: Freshness
    confidence: Confidence
    label: str
    # Refs of other items that disagree with this one (no value is picked silently).
    conflicts: list[str] = []


class ContextSection(BaseModel):
    """One source group. ``empty`` = looked and found nothing; ``unavailable`` = could not read."""

    status: SourceStatus
    items: list[ContextItem] = []
    as_of: datetime | None = None
    freshness: Freshness = "unknown"
    source_refs: list[str] = []


class ContextSources(BaseModel):
    # Eleven groups (P8 W-A2 added courses, academic and tasks, which the bundle already sent).
    assignments: ContextSection
    courses: ContextSection
    academic: ContextSection
    tasks: ContextSection
    mastery: ContextSection
    activity: ContextSection
    notes: ContextSection
    preferences: ContextSection
    history: ContextSection
    memory: ContextSection
    plan: ContextSection


class ContextBundle(BaseModel):
    """Existing bundle keys are kept (``extra="allow"``); ``sources`` is new."""

    model_config = ConfigDict(extra="allow")

    sources: ContextSources


# ---------------------------------------------------------------------------
# Recommendations (P8-02)
# ---------------------------------------------------------------------------


class ExpectedBenefit(BaseModel):
    text: str
    estimate: Literal[True] = True


class RecommendationItem(BaseModel):
    id: str  # domain:target
    # "project" and "workload" were added in W-A2; facts.kind keeps the exact kind.
    domain: Literal["study", "revisit", "read", "practice", "deadline", "project", "workload"]
    action: str  # imperative
    title: str
    reason: str
    reason_text: str
    evidence: list[EvidenceRef] = Field(min_length=1)
    priority: float = Field(ge=0.0, le=1.0)
    rank: int = Field(ge=1)
    expected_benefit: ExpectedBenefit
    estimated_minutes: int = Field(ge=0)
    deadline: datetime | None
    confidence: float = Field(ge=0.0, le=1.0)
    expires_at: datetime
    reevaluate_when: ReevaluateWhen


class RecommendationList(BaseModel):
    items: list[RecommendationItem]
    total: int = Field(ge=0)
    weights: dict[str, float] = {}


class IntelStateResult(BaseModel):
    """Result of a dismiss, restore, accept or reject on a keyed intel row."""

    kind: str
    item_key: str
    status: str
    fingerprint: str | None
    reevaluate_after: datetime | None


# ---------------------------------------------------------------------------
# Academic risk (P8-04)
# ---------------------------------------------------------------------------


class RiskFactor(BaseModel):
    name: str
    value: float | int | str
    source: str
    weight: float


class RiskFact(BaseModel):
    """A fact only (date, count, status). Never a prediction."""

    label: str
    value: str
    source: str


class Prediction(BaseModel):
    label: Literal["estimate"] = "estimate"
    statement: str
    method_id: str


RiskKind = Literal[
    "deadline_approaching",
    "deadline_overdue",
    "revision_needed",
    "prep_gap",
    "unrealistic_schedule",
]


class RiskItem(BaseModel):
    id: str  # risk:<kind>:<target>
    kind: RiskKind
    target: str
    title: str
    factors: list[RiskFactor]
    evidence: list[RiskFact]
    prediction: Prediction | None
    confidence: float = Field(ge=0.0, le=1.0)
    freshness: Freshness
    dismissible: Literal[True] = True
    corrected: bool = False
    # "risk": the rule met the gate on the labelled set. "watch": shown, not gated.
    tier: Literal["risk", "watch"]


class RiskList(BaseModel):
    items: list[RiskItem]
    total: int = Field(ge=0)
    as_of: datetime


class RiskCorrectionResult(BaseModel):
    """A correction can make the item disappear, so ``item`` may be null."""

    saved: bool
    status: Literal["active", "no_longer_flagged"]
    item: RiskItem | None


# ---------------------------------------------------------------------------
# Daily planning (P8-03)
# ---------------------------------------------------------------------------


class PlanBlock(BaseModel):
    activity: str
    time_range: str  # HH:MM-HH:MM
    source_type: str | None
    source_id: int | None
    minutes: int = Field(ge=0)
    reason: str
    locked: bool = False


class UnscheduledItem(BaseModel):
    label: str
    minutes: int = Field(ge=0)
    reason: str


class PlanFeasibility(BaseModel):
    scheduled_minutes: int = Field(ge=0)
    available_minutes: int = Field(ge=0)
    feasible: bool
    conflicts: list[str] = []
    adjustments: list[str] = []


class PlanDiff(BaseModel):
    added: list[PlanBlock] = []
    removed: list[PlanBlock] = []
    kept_locked: int = Field(default=0, ge=0)


class DayPlanProposal(BaseModel):
    date: date
    status: Literal["proposed", "applied", "rejected"]
    blocks: list[PlanBlock]
    unscheduled: list[UnscheduledItem]
    feasibility: PlanFeasibility
    diff: PlanDiff
    input_fingerprint: str
    created_at: datetime
    # GET /api/day/plan/proposal sets this: stored fingerprint == current inputs.
    # A fresh proposal is current by construction, so the default is True.
    is_current: bool = True


# ---------------------------------------------------------------------------
# Preferences (P8-07)
# ---------------------------------------------------------------------------


class PreferenceProvenance(BaseModel):
    source: Literal["default", "explicit", "inferred", "unknown"]
    updated_at: datetime | None


class PendingInference(BaseModel):
    key: str  # item_key, used in the accept and reject routes
    field: str
    old: Any
    new: Any
    reason: str
    created_at: datetime | None


class PreferenceView(BaseModel):
    values: dict[str, Any]
    provenance: dict[str, PreferenceProvenance]
    pending: list[PendingInference]
