"""Catalog of the six fixed Phase 9 workflow templates (PHASE9 §2.7, §3.1 P9-E).

One file per workflow: ``daily_startup.py``, ``missed_task_recovery.py``,
``adaptive_study_planning.py``, ``exam_preparation.py``, ``weekly_review.py``
and ``second_brain_research.py``. The catalog order matches the frozen
``registry.WORKFLOW_KEYS`` so the template keys and the deterministic NL
intent table share one closed enum.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Mapping

from pydantic import ValidationError

from app.services.autonomy import registry
from app.services.autonomy.workflows.adaptive_study_planning import (
    ADAPTIVE_STUDY_PLANNING,
    AdaptiveStudyPlanningParams,
    plan_steps as adaptive_study_planning_plan_steps,
    replan_draft_steps as adaptive_replan_draft_steps,
)
from app.services.autonomy.workflows.base import (
    StepTemplate,
    WorkflowParams,
    WorkflowPlanError,
    WorkflowTemplate,
    template_version_hash,
)
from app.services.autonomy.workflows.daily_startup import (
    DAILY_STARTUP,
    DailyStartupParams,
    plan_steps as daily_startup_plan_steps,
)
from app.services.autonomy.workflows.exam_preparation import (
    EXAM_PREPARATION,
    ExamPreparationParams,
    plan_steps as exam_preparation_plan_steps,
)
from app.services.autonomy.workflows.missed_task_recovery import (
    MISSED_TASK_RECOVERY,
    MissedTaskRecoveryParams,
    plan_steps as missed_task_recovery_plan_steps,
)
from app.services.autonomy.workflows.second_brain_research import (
    SECOND_BRAIN_RESEARCH,
    SecondBrainResearchParams,
    plan_steps as second_brain_research_plan_steps,
)
from app.services.autonomy.workflows.weekly_review import (
    WEEKLY_REVIEW,
    WeeklyReviewParams,
    plan_steps as weekly_review_plan_steps,
)

#: The six fixed templates, in frozen ``registry.WORKFLOW_KEYS`` order.
WORKFLOWS: tuple[WorkflowTemplate, ...] = (
    DAILY_STARTUP,
    MISSED_TASK_RECOVERY,
    ADAPTIVE_STUDY_PLANNING,
    EXAM_PREPARATION,
    WEEKLY_REVIEW,
    SECOND_BRAIN_RESEARCH,
)

WORKFLOW_BY_KEY: dict[str, WorkflowTemplate] = {
    template.workflow_key: template for template in WORKFLOWS
}

if tuple(template.workflow_key for template in WORKFLOWS) != registry.WORKFLOW_KEYS:
    raise ValueError(
        "workflow catalog does not match the frozen registry.WORKFLOW_KEYS: "
        f"{tuple(template.workflow_key for template in WORKFLOWS)!r} != {registry.WORKFLOW_KEYS!r}"
    )
if len(WORKFLOW_BY_KEY) != len(WORKFLOWS):
    raise ValueError("duplicate workflow_key in the workflow catalog")


def workflow_keys() -> tuple[str, ...]:
    """Closed ordered tuple of the six workflow keys (the NL enum)."""
    return tuple(template.workflow_key for template in WORKFLOWS)


def get_workflow(workflow_key: str) -> WorkflowTemplate | None:
    """Template lookup by key; None when the key is not one of the six."""
    return WORKFLOW_BY_KEY.get(str(workflow_key))


# ---------------------------------------------------------------------------
# P9-E part 2: compile a fixed template + typed params into a concrete plan
# ---------------------------------------------------------------------------

#: One run planner per workflow: ``plan_steps(db, user_id, validated_params)``.
#: Each returns the fixed template's steps in order with concrete typed inputs.
_PLAN_BUILDERS = {
    "daily_startup": daily_startup_plan_steps,
    "missed_task_recovery": missed_task_recovery_plan_steps,
    "adaptive_study_planning": adaptive_study_planning_plan_steps,
    "exam_preparation": exam_preparation_plan_steps,
    "weekly_review": weekly_review_plan_steps,
    "second_brain_research": second_brain_research_plan_steps,
}


@dataclass(frozen=True)
class CompiledPlan:
    """A fixed workflow template compiled to concrete registry-tool steps.

    ``steps`` is the ordered plan the P9-C executor runs. Each entry is
    ``{tool, inputs, level, step_key, inputs_hash}``: ``tool`` and ``inputs``
    come from the template + the run planner; ``level`` is copied from the
    registry declaration; ``inputs_hash`` is the approval binding computed by
    ``registry.inputs_hash`` (canonical validated inputs). Levels are never
    supplied by params, model output or the plan — they come from the registry.
    """

    workflow_key: str
    params: dict[str, Any]
    steps: tuple[dict[str, Any], ...]
    template_version_hash: str
    template: WorkflowTemplate

    def run_steps(self) -> list[dict[str, Any]]:
        """The minimal ``[{"tool", "inputs"}]`` list P9-C ``runs.create_run`` takes."""
        return [{"tool": step["tool"], "inputs": step["inputs"]} for step in self.steps]

    def trace(self) -> list[dict[str, Any]]:
        """Plan summary (ordinal, tool, registry level, step key, inputs hash)."""
        return [
            {
                "ordinal": ordinal,
                "tool": step["tool"],
                "level": int(step["level"]),
                "step_key": step["step_key"],
                "inputs_hash": step["inputs_hash"],
            }
            for ordinal, step in enumerate(self.steps, start=1)
        ]

    @property
    def has_approval_steps(self) -> bool:
        """True when the plan contains any L2+ step (the run stops at awaiting_approval)."""
        return any(int(step["level"]) >= 2 for step in self.steps)

    @property
    def approval_tools(self) -> tuple[str, ...]:
        return tuple(step["tool"] for step in self.steps if int(step["level"]) >= 2)


def _match_template_steps(
    template: WorkflowTemplate, raw_steps: Any
) -> list[tuple[StepTemplate, Mapping[str, Any]]]:
    """Validate the builder's step order against the fixed template.

    Every non-``per_item`` template step must appear exactly once in template
    order; a ``per_item`` step expands to zero or more consecutive invocations
    (for example one ``tasks.reschedule`` per approved proposal). Nothing else
    can be added, removed, reordered or substituted: the plan is the template.
    """
    if not isinstance(raw_steps, (list, tuple)) or not raw_steps:
        raise WorkflowPlanError(
            "empty_plan", f"workflow {template.workflow_key}: planner returned no steps"
        )
    matched: list[tuple[StepTemplate, Mapping[str, Any]]] = []
    cursor = 0
    for template_step in template.steps:
        if not isinstance(template_step, StepTemplate):  # pragma: no cover - construction guard
            raise WorkflowPlanError("invalid_template", "template step is not a StepTemplate")
        count = 0
        while cursor < len(raw_steps):
            item = raw_steps[cursor]
            if not isinstance(item, Mapping):
                raise WorkflowPlanError(
                    "invalid_plan_step", f"step {cursor + 1}: expected a mapping"
                )
            if item.get("tool") != template_step.tool:
                break
            matched.append((template_step, item))
            cursor += 1
            count += 1
        if template_step.per_item:
            continue  # zero or more invocations for this template step
        if count != 1:
            found = raw_steps[cursor].get("tool") if cursor < len(raw_steps) and isinstance(
                raw_steps[cursor], Mapping
            ) else None
            raise WorkflowPlanError(
                "plan_template_mismatch",
                f"workflow {template.workflow_key}: expected exactly one {template_step.tool} "
                f"step for {template_step.step_key} (got {count}, next is {found!r})",
            )
    if cursor != len(raw_steps):
        extra = raw_steps[cursor]
        extra_tool = extra.get("tool") if isinstance(extra, Mapping) else extra
        raise WorkflowPlanError(
            "plan_template_mismatch",
            f"workflow {template.workflow_key}: plan adds a step the fixed template does not "
            f"declare: {extra_tool!r}",
        )
    return matched


def compile_plan(
    db,
    user_id: int,
    workflow_key: str,
    params: Mapping[str, Any] | None = None,
) -> CompiledPlan:
    """Compile one measured run plan: fixed template + typed params -> concrete steps.

    The fixed template decides the step list and the registry decides every
    permission level. Params are validated by the workflow's Pydantic schema
    (``extra="forbid"``); the plan builder resolves concrete inputs from the
    owner's current state (read-only) and may raise ``WorkflowPlanError`` when
    the state cannot supply a required input. Every step's inputs are validated
    against the frozen P9-B registry input model; a mismatch fails here, before
    any ``workflow_runs`` row exists (an invalid plan writes nothing).
    """
    template = get_workflow(workflow_key)
    if template is None:
        raise WorkflowPlanError(
            "unknown_workflow_key",
            f"unknown workflow_key {workflow_key!r}; expected one of {list(WORKFLOW_BY_KEY)}",
        )
    if params is not None and not isinstance(params, Mapping):
        raise WorkflowPlanError("invalid_params", "params must be a JSON object")
    try:
        validated = template.params_model.model_validate(dict(params or {}))
    except ValidationError as exc:
        detail = "; ".join(
            f"{'.'.join(str(i) for i in err.get('loc', ())) or 'params'}: {err.get('msg', 'invalid')}"
            for err in exc.errors()[:3]
        )
        raise WorkflowPlanError("invalid_params", detail[:300]) from exc
    validated_params = validated.model_dump(mode="json")

    builder = _PLAN_BUILDERS[template.workflow_key]
    raw_steps = builder(db, user_id, validated_params)
    matched = _match_template_steps(template, raw_steps)

    from app.services.autonomy import runs as runs_service  # local import: limits shared with P9-C

    if len(matched) > runs_service.MAX_STEPS:
        raise WorkflowPlanError(
            "step_limit",
            f"workflow {template.workflow_key}: plan has {len(matched)} steps; "
            f"the run limit is {runs_service.MAX_STEPS}",
        )

    steps: list[dict[str, Any]] = []
    for ordinal, (template_step, item) in enumerate(matched, start=1):
        tool_name = template_step.tool
        spec = registry.get(tool_name)
        if spec is None:  # pragma: no cover - template construction already checked
            raise WorkflowPlanError("unknown_tool", f"step {ordinal}: tool {tool_name!r} missing")
        raw_inputs = item.get("inputs")
        if raw_inputs is None:
            raw_inputs = {}
        if not isinstance(raw_inputs, Mapping):
            raise WorkflowPlanError(
                "invalid_step_inputs", f"step {ordinal} {tool_name}: inputs must be a mapping"
            )
        try:
            payload = spec.input_model.model_validate(dict(raw_inputs))
        except ValidationError as exc:
            detail = "; ".join(
                f"{'.'.join(str(i) for i in err.get('loc', ())) or 'inputs'}: {err.get('msg', 'invalid')}"
                for err in exc.errors()[:3]
            )
            raise WorkflowPlanError(
                "invalid_step_inputs", f"step {ordinal} {tool_name}: {detail[:300]}"
            ) from exc
        steps.append(
            {
                "tool": tool_name,
                "inputs": payload.model_dump(mode="json"),
                "level": int(spec.level),
                "step_key": template_step.step_key,
                "inputs_hash": registry.inputs_hash(payload),
            }
        )

    return CompiledPlan(
        workflow_key=template.workflow_key,
        params=validated_params,
        steps=tuple(steps),
        template_version_hash=template_version_hash(template),
        template=template,
    )


def replan_draft_steps(
    db, user_id: int, params: Mapping[str, Any] | None = None
) -> list[dict[str, Any]]:
    """The ``assessment_completed`` re-plan: draft steps only (L1), never apply.

    Returns the adaptive template's steps up to ``plan.propose_study`` (every
    step has registry level <= 1 and the L2 ``plan.accept_study`` is absent), so
    an event-triggered re-plan can never change the stored schedule by itself.
    """
    return adaptive_replan_draft_steps(db, user_id, params)


__all__ = [
    "ADAPTIVE_STUDY_PLANNING",
    "AdaptiveStudyPlanningParams",
    "CompiledPlan",
    "DAILY_STARTUP",
    "DailyStartupParams",
    "EXAM_PREPARATION",
    "ExamPreparationParams",
    "MISSED_TASK_RECOVERY",
    "MissedTaskRecoveryParams",
    "SECOND_BRAIN_RESEARCH",
    "SecondBrainResearchParams",
    "StepTemplate",
    "WEEKLY_REVIEW",
    "WeeklyReviewParams",
    "WORKFLOWS",
    "WORKFLOW_BY_KEY",
    "WorkflowParams",
    "WorkflowPlanError",
    "WorkflowTemplate",
    "compile_plan",
    "get_workflow",
    "replan_draft_steps",
    "template_version_hash",
    "workflow_keys",
]
