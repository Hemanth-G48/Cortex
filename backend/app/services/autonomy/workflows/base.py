"""Fixed workflow templates for Phase 9 automation (PHASE9 §2.7, §2.13).

Each template is a fixed, ordered step list composed ONLY of frozen P9-B
registry tool names. No model chooses the steps: plans come from these
templates (PHASE9 §2.13). Levels are never written by hand: ``StepTemplate``
copies the declared level from ``registry.TOOL_BY_NAME`` at import, marks L2+
steps ``needs_approval=True`` and refuses any declaration that could not run
through ``policy.invoke_tool``:

* the tool must be in the frozen registry;
* L3 tools are never part of a workflow template (decision 2: L3 is off for
  every workflow; the two L3 candidates belong to no template);
* the tool must declare this workflow in ``ToolSpec.workflows`` and its
  per-workflow cap must equal its declared level (otherwise the policy
  cap-below-level rule would deny the step);
* each workflow's ``params_model`` is a Pydantic model with ``extra="forbid"``,
  so unknown keys (including a supplied ``level`` or a tool name) are rejected.

P9-E part 1 is the deterministic template declaration only. The run-dependent
wiring (planning inputs, approvals, execution through the P9-C executor and
verify reporting) lives in P9-E part 2 on this same branch.
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass, field
from typing import Any, Mapping

from pydantic import BaseModel, ConfigDict

from app.services.autonomy import registry


class WorkflowPlanError(ValueError):
    """A fixed workflow template could not be compiled into a concrete plan.

    Raised by the run planners (P9-E part 2) when the current owner state cannot
    supply the typed inputs a fixed template needs (for example no learning plan
    to adapt, no notes to research, an exam without a linked subject, or a task
    the owner does not own). ``reason`` is a short machine-stable code; the NL
    pipeline reports it as a failed request without inventing a plan.
    """

    def __init__(self, reason: str, detail: str = "") -> None:
        self.reason = reason
        self.detail = detail
        super().__init__(f"{reason}: {detail}" if detail else reason)


def template_version_hash(template: "WorkflowTemplate") -> str:
    """Stable hash of a fixed template declaration (A-11 key material).

    Included in every ``workflow_steps.idempotency_key`` by P9-C ``runs.py`` so
    an edited template cannot reuse an old done-step result. Only the fixed
    declaration is hashed (key, version, ordered tools, levels, step keys); the
    concrete planned inputs are hashed separately as ``inputs_hash``.
    """
    material = {
        "workflow_key": template.workflow_key,
        "version": 1,
        "steps": [
            {
                "step_key": step.step_key,
                "tool": step.tool,
                "level": int(step.level),
                "per_item": bool(step.per_item),
            }
            for step in template.steps
        ],
    }
    canonical = json.dumps(material, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


class WorkflowParams(BaseModel):
    """Base for every workflow's typed parameters: unknown keys are rejected."""

    model_config = ConfigDict(extra="forbid")


@dataclass(frozen=True)
class StepTemplate:
    """One fixed step: a frozen P9-B registry tool plus its declared role.

    ``level`` and ``needs_approval`` are derived from the registry in
    ``__post_init__`` (``init=False``), so a template cannot hard-code a level
    that disagrees with the registry.
    """

    step_key: str
    tool: str
    purpose: str
    input_expectation: str
    verify_expectation: str
    #: True when the step expands to one approved invocation per item
    #: (e.g. per-task approval for ``tasks.reschedule``).
    per_item: bool = False
    #: Copied from ``registry.TOOL_BY_NAME[tool].level`` at construction.
    level: int = field(init=False)
    #: True for L2+ steps: policy.invoke_tool creates/requires an approval.
    needs_approval: bool = field(init=False)

    def __post_init__(self) -> None:
        if not isinstance(self.step_key, str) or not self.step_key.strip():
            raise ValueError("step_key must be a non-empty string")
        for name in ("purpose", "input_expectation", "verify_expectation"):
            value = getattr(self, name)
            if not isinstance(value, str) or not value.strip():
                raise ValueError(f"step {self.step_key}: {name} must be a non-empty string")
        spec = registry.get(self.tool)
        if spec is None:
            raise ValueError(
                f"step {self.step_key}: tool {self.tool!r} is not in the frozen P9-B registry"
            )
        if spec.level >= 3:
            raise ValueError(
                f"step {self.step_key}: L3 tool {self.tool!r} is never part of a workflow "
                "template (decision 2)"
            )
        object.__setattr__(self, "level", int(spec.level))
        object.__setattr__(self, "needs_approval", int(spec.level) >= 2)


@dataclass(frozen=True)
class WorkflowTemplate:
    """One of the six fixed workflows (PHASE9 §2.7)."""

    workflow_key: str
    title: str
    summary: str
    #: Typed parameters (Pydantic model, ``extra="forbid"``).
    params_model: type[WorkflowParams]
    #: Fixed, ordered step list; no model output can add, remove or reorder.
    steps: tuple[StepTemplate, ...]
    #: Output names the run result/report exposes (§2.7 "Output").
    outputs: tuple[str, ...]
    #: Overall read-back verify expectation (§2.7 "Verify").
    verify_expectation: str
    #: Decision 1 default autonomy: highest step level that runs without
    #: approval (L1: drafts/proposals). Every L2 write still needs a per-run
    #: approval; P9-B's rule ``max_level`` ceiling must allow the declared L2
    #: level for that approval path to be reachable (cap-below-level denies).
    default_auto_level: int = 1
    #: Event types that re-plan this workflow (draft only, L1, never applies by
    #: itself; only ``assessment_completed`` for Adaptive Study Planning).
    replan_events: tuple[str, ...] = ()
    #: Existing route that confirms a draft when confirmation is not a tool
    #: (Weekly Review -> the existing goals confirm route).
    confirmation_route: str | None = None
    #: Must-not statements from §2.7, recorded for tests and the run report.
    invariants: tuple[str, ...] = ()
    #: Template notes (schema-fit notes, provenance of outputs).
    notes: str = ""

    def __post_init__(self) -> None:
        if self.workflow_key not in registry.WORKFLOW_KEYS:
            raise ValueError(
                f"unknown workflow_key {self.workflow_key!r}; frozen keys: {registry.WORKFLOW_KEYS}"
            )
        for name in ("title", "summary", "verify_expectation"):
            value = getattr(self, name)
            if not isinstance(value, str) or not value.strip():
                raise ValueError(f"workflow {self.workflow_key}: {name} must be a non-empty string")
        if not (
            isinstance(self.params_model, type) and issubclass(self.params_model, WorkflowParams)
        ):
            raise ValueError(
                f"workflow {self.workflow_key}: params_model must be a WorkflowParams subclass"
            )
        if (self.params_model.model_config.get("extra") or "").lower() != "forbid":
            raise ValueError(
                f"workflow {self.workflow_key}: params model must forbid extra keys"
            )
        if not self.steps:
            raise ValueError(f"workflow {self.workflow_key}: steps must not be empty")
        keys = [step.step_key for step in self.steps]
        if len(keys) != len(set(keys)):
            raise ValueError(f"workflow {self.workflow_key}: duplicate step_key")
        tools = [step.tool for step in self.steps]
        if len(tools) != len(set(tools)):
            raise ValueError(
                f"workflow {self.workflow_key}: a fixed template lists each tool once"
            )
        for step in self.steps:
            spec = registry.get(step.tool)
            assert spec is not None  # StepTemplate already validated the name
            if self.workflow_key not in spec.workflows:
                raise ValueError(
                    f"workflow {self.workflow_key}: step {step.step_key} tool {step.tool!r} "
                    "is not declared for this workflow"
                )
            cap = spec.max_level_for_workflow(self.workflow_key)
            if cap != spec.level:
                raise ValueError(
                    f"workflow {self.workflow_key}: step {step.step_key} cap {cap} is below "
                    f"the declared level {spec.level}; policy would deny it"
                )
            if step.level != spec.level or step.needs_approval != (spec.level >= 2):
                raise ValueError(
                    f"workflow {self.workflow_key}: step {step.step_key} level/approval "
                    "does not match the registry declaration"
                )
        if not isinstance(self.outputs, tuple) or not self.outputs or any(
            not isinstance(name, str) or not name for name in self.outputs
        ):
            raise ValueError(f"workflow {self.workflow_key}: outputs must be a non-empty tuple of names")
        if not (0 <= int(self.default_auto_level) <= 3):
            raise ValueError(f"workflow {self.workflow_key}: default_auto_level must be 0..3")
        if int(self.default_auto_level) > self.max_step_level():
            raise ValueError(
                f"workflow {self.workflow_key}: default_auto_level exceeds the template's "
                "highest declared step level"
            )
        if any(not isinstance(event, str) or not event for event in self.replan_events):
            raise ValueError(f"workflow {self.workflow_key}: invalid replan_events")
        if self.confirmation_route is not None and not str(self.confirmation_route).startswith("/api/"):
            raise ValueError(
                f"workflow {self.workflow_key}: confirmation_route must be an existing /api/ route"
            )
        if any(not isinstance(item, str) or not item for item in self.invariants):
            raise ValueError(f"workflow {self.workflow_key}: invariants must be non-empty strings")

    # -- small read helpers used by the NL table, tests and P9-E part 2 -------

    def tool_names(self) -> tuple[str, ...]:
        return tuple(step.tool for step in self.steps)

    def max_step_level(self) -> int:
        """Highest declared registry level among the template's steps."""
        return max(step.level for step in self.steps)

    def approval_steps(self) -> tuple[StepTemplate, ...]:
        """Steps whose declared registry level requires an approval (L2+)."""
        return tuple(step for step in self.steps if step.needs_approval)

    def validate_params(self, params: Mapping[str, Any] | None = None) -> dict[str, Any]:
        """Validate a raw mapping against this workflow's typed schema."""
        validated = self.params_model.model_validate(dict(params or {}))
        return validated.model_dump(mode="json")


__all__ = [
    "StepTemplate",
    "WorkflowParams",
    "WorkflowPlanError",
    "WorkflowTemplate",
    "template_version_hash",
]
