"""Phase 9 P9-E part 1: fixed workflow template structure tests (PHASE9 §2.7, §3.4; Gates 1/6 prerequisites).

Focused unit tests only. The run-dependent end-to-end tests (six workflows x
five fixtures, executor wiring) are P9-E part 2 once P9-C is merged; nothing
here claims e2e completion. The real ``backend/student_os.db`` is never opened.

Covered:
- the catalog has six fixed workflows matching the frozen ``registry.WORKFLOW_KEYS``;
- one file per workflow;
- every step tool exists in the P9-B registry and is declared for that workflow;
- step levels are copied from the registry (cannot be hard-coded) and no L3 tool
  appears in a template (decision 2);
- L2 steps are marked ``needs_approval=True`` and the L1/L2 tool sets match §2.7;
- the fixed tool sequences match §2.7;
- typed params models forbid unknown keys (incl. a supplied level/tool/steps)
  and reject out-of-range values; defaults are valid for all six;
- outputs, verify expectations and invariants are declared;
- workflow keys match the deterministic NL table;
- invalid template declarations fail at construction.
"""

from __future__ import annotations

import importlib
from datetime import timedelta
from pathlib import Path

import pytest
from pydantic import BaseModel, ValidationError

from app.services.autonomy import nl, registry
from app.services.autonomy.workflows import (
    ADAPTIVE_STUDY_PLANNING,
    DAILY_STARTUP,
    EXAM_PREPARATION,
    MISSED_TASK_RECOVERY,
    SECOND_BRAIN_RESEARCH,
    WEEKLY_REVIEW,
    WORKFLOW_BY_KEY,
    WORKFLOWS,
    StepTemplate,
    WorkflowParams,
    WorkflowTemplate,
    get_workflow,
    workflow_keys,
)
from app.services.kb.reflections import week_start

WORKFLOW_DIR = Path(__file__).resolve().parents[1] / "app" / "services" / "autonomy" / "workflows"

WORKFLOW_MODULE_FILES = {
    "daily_startup": ("daily_startup.py", "DAILY_STARTUP"),
    "missed_task_recovery": ("missed_task_recovery.py", "MISSED_TASK_RECOVERY"),
    "adaptive_study_planning": (
        "adaptive_study_planning.py",
        "ADAPTIVE_STUDY_PLANNING",
    ),
    "exam_preparation": ("exam_preparation.py", "EXAM_PREPARATION"),
    "weekly_review": ("weekly_review.py", "WEEKLY_REVIEW"),
    "second_brain_research": ("second_brain_research.py", "SECOND_BRAIN_RESEARCH"),
}

EXPECTED_TOOL_SEQUENCE = {
    "daily_startup": (
        "context.bundle",
        "recommendations.list",
        "plan.propose_day",
        "plan.apply_day",
    ),
    "missed_task_recovery": (
        "tasks.overdue",
        "study.rank_topics",
        "tasks.propose_reschedule",
        "tasks.reschedule",
    ),
    "adaptive_study_planning": (
        "learner.states",
        "study.rank_topics",
        "revision.queue",
        "plan.propose_study",
        "plan.accept_study",
    ),
    "exam_preparation": (
        "exam.readiness",
        "exam.prep_draft",
        "exam.materialize_tasks",
        "exam.progress",
    ),
    "weekly_review": ("weekly.review", "analytics.summary", "weekly.draft_next"),
    "second_brain_research": (
        "notes.search",
        "notes.explain",
        "notes.contributions",
        "notes.draft_summary",
        "notes.create_summary",
        "notes.suggest_links",
        "notes.tag",
    ),
}

EXPECTED_L2_TOOLS = {
    "daily_startup": {"plan.apply_day"},
    "missed_task_recovery": {"tasks.reschedule"},
    "adaptive_study_planning": {"plan.accept_study"},
    "exam_preparation": {"exam.materialize_tasks"},
    "weekly_review": set(),
    "second_brain_research": {"notes.create_summary", "notes.tag"},
}

EXPECTED_L1_TOOLS = {
    "daily_startup": {"plan.propose_day"},
    "missed_task_recovery": {"tasks.propose_reschedule"},
    "adaptive_study_planning": {"plan.propose_study"},
    "exam_preparation": {"exam.prep_draft"},
    "weekly_review": {"weekly.draft_next"},
    "second_brain_research": {
        "notes.contributions",
        "notes.draft_summary",
        "notes.suggest_links",
    },
}

EXPECTED_OUTPUTS = {
    "daily_startup": {"proposal", "conflicts", "rows_written"},
    "missed_task_recovery": {
        "ranked_tasks",
        "proposals",
        "unscheduled",
        "deadline_conflicts",
        "rescheduled_task_ids",
    },
    "adaptive_study_planning": {
        "learner_states",
        "ranked_topics",
        "revision_queue",
        "schedule_proposal",
        "accepted_schedule",
    },
    "exam_preparation": {
        "readiness",
        "prep_draft",
        "created_task_ids",
        "progress",
        "gaps",
    },
    "weekly_review": {"weekly_review", "analytics_summary", "next_week_draft"},
    "second_brain_research": {
        "search_results",
        "explanations",
        "contributions",
        "summary_draft",
        "created_note_id",
        "suggested_links",
        "tagged",
    },
}

EXPECTED_VERIFY_TERMS = {
    "daily_startup": "planner rows",
    "missed_task_recovery": "due dates",
    "adaptive_study_planning": "stored schedule",
    "exam_preparation": "task rows",
    "weekly_review": "draft text",
    "second_brain_research": "summary note",
}

SAMPLE_PARAMS = {
    "daily_startup": {"date": "2026-12-30"},
    "missed_task_recovery": {"task_ids": [1, 2], "horizon_days": 5},
    "adaptive_study_planning": {
        "subject_id": 3,
        "horizon_days": 14,
        "plan_id": 2,
        "mode": "daily_hours",
        "daily_hours": 2.0,
    },
    "exam_preparation": {"exam_id": 4, "subject_id": 2},
    "weekly_review": {"week": week_start().isoformat()},
    "second_brain_research": {
        "query": "kinematics",
        "note_ids": [1, 2],
        "mode": "hybrid",
        "limit": 5,
        "summary_title": "Kinematics summary",
        "tags": ["physics"],
    },
}


# ---------------------------------------------------------------------------
# Catalog and module layout
# ---------------------------------------------------------------------------


def test_catalog_has_six_fixed_workflows_matching_frozen_registry_keys():
    assert isinstance(WORKFLOWS, tuple) and len(WORKFLOWS) == 6
    assert workflow_keys() == registry.WORKFLOW_KEYS
    assert len(set(workflow_keys())) == 6
    assert set(WORKFLOW_BY_KEY) == set(registry.WORKFLOW_KEYS)
    for template in WORKFLOWS:
        assert isinstance(template, WorkflowTemplate)
        assert get_workflow(template.workflow_key) is template
        assert tuple(step.step_key for step in template.steps)
        assert len(template.tool_names()) == len(set(template.tool_names()))
    assert get_workflow("not_a_workflow") is None


def test_each_workflow_lives_in_its_own_module_file():
    modules = set()
    for key, (filename, constant) in WORKFLOW_MODULE_FILES.items():
        path = WORKFLOW_DIR / filename
        assert path.is_file(), f"missing workflow file {filename}"
        module = importlib.import_module(f"app.services.autonomy.workflows.{filename[:-3]}")
        assert getattr(module, constant).workflow_key == key
        modules.add(module.__name__)
    assert len(modules) == 6
    # no other workflow_*.py files outside the six (base/catalog scaffolding only)
    names = {p.name for p in WORKFLOW_DIR.glob("*.py")}
    assert names == {filename for filename, _ in WORKFLOW_MODULE_FILES.values()} | {
        "__init__.py",
        "base.py",
    }


# ---------------------------------------------------------------------------
# Step declarations: registry names, levels, approvals
# ---------------------------------------------------------------------------


def test_every_step_tool_exists_in_the_p9b_registry_and_is_declared_for_its_workflow():
    registry_names = set(registry.tool_names())
    for template in WORKFLOWS:
        for step in template.steps:
            assert step.tool in registry_names, (template.workflow_key, step.tool)
            spec = registry.get(step.tool)
            assert spec is not None
            assert template.workflow_key in spec.workflows, (
                template.workflow_key,
                step.tool,
            )
            # the per-workflow cap equals the declared level so policy will not deny
            assert spec.max_level_for_workflow(template.workflow_key) == spec.level


def test_step_levels_come_from_the_registry_and_no_level_can_be_hard_coded():
    # level/needs_approval are derived fields: not accepted by the constructor
    assert StepTemplate.__dataclass_fields__["level"].init is False
    assert StepTemplate.__dataclass_fields__["needs_approval"].init is False
    with pytest.raises(TypeError):
        StepTemplate(
            step_key="x",
            tool="context.bundle",
            purpose="p",
            input_expectation="i",
            verify_expectation="v",
            level=3,
        )
    with pytest.raises(TypeError):
        StepTemplate(
            step_key="x",
            tool="context.bundle",
            purpose="p",
            input_expectation="i",
            verify_expectation="v",
            needs_approval=True,
        )
    for template in WORKFLOWS:
        for step in template.steps:
            spec = registry.get(step.tool)
            assert spec is not None
            assert step.level == int(spec.level)
            assert step.level <= 2
            assert step.tool not in registry.L3_CANDIDATE_TOOLS
            assert spec.max_level_for_workflow(template.workflow_key) == step.level
        assert not any(step.level >= 3 for step in template.steps)


def test_l2_steps_are_marked_for_approval_and_level_sets_match_phase9_2_7():
    for template in WORKFLOWS:
        key = template.workflow_key
        for step in template.steps:
            assert step.needs_approval is (step.level >= 2)
            assert isinstance(step.per_item, bool)
        l2 = {step.tool for step in template.steps if step.needs_approval}
        l1 = {step.tool for step in template.steps if step.level == 1}
        l0 = {step.tool for step in template.steps if step.level == 0}
        assert l2 == EXPECTED_L2_TOOLS[key], key
        assert l1 == EXPECTED_L1_TOOLS[key], key
        assert not (l0 & (l1 | l2))
        assert {step.tool for step in template.approval_steps()} == l2
        # every L2 step's tool declares compensation (P9-B Gate 9 rule)
        for step in template.steps:
            if step.needs_approval:
                spec = registry.get(step.tool)
                assert spec is not None and spec.compensable is True
                assert spec.compensation is not None
    # missed task reschedule is per-task (per-item approval)
    missed = WORKFLOW_BY_KEY["missed_task_recovery"]
    reschedule = next(s for s in missed.steps if s.tool == "tasks.reschedule")
    assert reschedule.needs_approval is True and reschedule.per_item is True


def test_fixed_tool_sequences_match_phase9_2_7():
    for template in WORKFLOWS:
        assert template.tool_names() == EXPECTED_TOOL_SEQUENCE[template.workflow_key]


# ---------------------------------------------------------------------------
# Typed parameters
# ---------------------------------------------------------------------------


def test_every_workflow_has_a_typed_params_model_that_forbids_extra_keys():
    for template in WORKFLOWS:
        model = template.params_model
        assert isinstance(model, type) and issubclass(model, WorkflowParams)
        assert issubclass(model, BaseModel)
        assert (model.model_config.get("extra") or "").lower() == "forbid"
        # defaults are valid for all six (the bare NL commands use them)
        default = template.params_model()
        assert template.validate_params({}) == default.model_dump(mode="json")
        for extra in ({"level": 3}, {"tool": "notes.delete"}, {"steps": []}):
            with pytest.raises(ValidationError):
                model.model_validate(extra)


def test_typed_params_accept_valid_samples():
    for template in WORKFLOWS:
        validated = template.validate_params(SAMPLE_PARAMS[template.workflow_key])
        assert isinstance(validated, dict)
        for field_name in template.params_model.model_fields:
            assert field_name in validated


@pytest.mark.parametrize(
    "workflow_key, bad",
    [
        ("daily_startup", {"date": "not-a-date"}),
        ("daily_startup", {"date": 12345}),
        ("missed_task_recovery", {"horizon_days": 0}),
        ("missed_task_recovery", {"horizon_days": 15}),
        ("missed_task_recovery", {"task_ids": [0]}),
        ("missed_task_recovery", {"task_ids": "1,2"}),
        ("adaptive_study_planning", {"subject_id": 0}),
        ("adaptive_study_planning", {"plan_id": 0}),
        ("adaptive_study_planning", {"horizon_days": 366}),
        ("adaptive_study_planning", {"mode": "magic"}),
        ("adaptive_study_planning", {"daily_hours": 0}),
        ("exam_preparation", {"exam_id": 0}),
        ("exam_preparation", {"subject_id": -1}),
        ("weekly_review", {"week": (week_start() - timedelta(days=7)).isoformat()}),
        ("second_brain_research", {"query": ""}),
        ("second_brain_research", {"mode": "bogus"}),
        ("second_brain_research", {"note_ids": [0]}),
        ("second_brain_research", {"limit": 31}),
        ("second_brain_research", {"tags": [""]}),
    ],
)
def test_typed_params_reject_out_of_range_or_invalid_values(workflow_key, bad):
    template = WORKFLOW_BY_KEY[workflow_key]
    with pytest.raises(ValidationError):
        template.validate_params(bad)


# ---------------------------------------------------------------------------
# Outputs, verify expectations, invariants
# ---------------------------------------------------------------------------


def test_outputs_verify_expectations_and_step_descriptions_are_declared():
    for template in WORKFLOWS:
        key = template.workflow_key
        assert isinstance(template.outputs, tuple) and len(template.outputs) > 0
        assert EXPECTED_OUTPUTS[key] <= set(template.outputs)
        assert all(isinstance(name, str) and name for name in template.outputs)
        assert isinstance(template.verify_expectation, str)
        assert EXPECTED_VERIFY_TERMS[key] in template.verify_expectation.lower()
        assert isinstance(template.summary, str) and template.summary.strip()
        for step in template.steps:
            assert step.purpose.strip()
            assert step.input_expectation.strip()
            assert step.verify_expectation.strip()
            assert isinstance(step.step_key, str) and step.step_key


def test_workflow_keys_match_the_nl_intent_table():
    assert nl.WORKFLOW_ENUM == workflow_keys() == registry.WORKFLOW_KEYS
    assert {rule.workflow_key for rule in nl.DETERMINISTIC_RULES} == set(
        registry.WORKFLOW_KEYS
    )
    for rule in nl.DETERMINISTIC_RULES:
        assert rule.workflow_key in WORKFLOW_BY_KEY
    for _text, expected in nl.EXAMPLES:
        assert expected in WORKFLOW_BY_KEY
    # the bare defaults of every template are valid (NL commands rely on them)
    for template in WORKFLOWS:
        payload = template.validate_params({})
        assert payload == template.params_model().model_dump(mode="json")


def test_replan_trigger_confirmation_route_and_invariants():
    adaptive = WORKFLOW_BY_KEY["adaptive_study_planning"]
    assert adaptive.replan_events == ("assessment_completed",)
    assert "draft only" in adaptive.notes.lower()
    assert "never applies" in adaptive.notes.lower()
    for template in WORKFLOWS:
        if template.workflow_key != "adaptive_study_planning":
            assert template.replan_events == ()

    weekly = WORKFLOW_BY_KEY["weekly_review"]
    assert weekly.confirmation_route == "/api/kb/weekly-review/goals/confirm"
    assert "not a tool" in " ".join(weekly.invariants).lower()
    for template in WORKFLOWS:
        if template.workflow_key != "weekly_review":
            assert template.confirmation_route is None

    missed_text = " ".join(WORKFLOW_BY_KEY["missed_task_recovery"].invariants).lower()
    assert "assignment and exam deadlines are never changed" in missed_text
    assert "per-task approval" in missed_text

    notes_text = " ".join(
        WORKFLOW_BY_KEY["second_brain_research"].invariants
    ).lower()
    assert "hard delete" in notes_text and "not registered" in notes_text
    assert "never l3" in notes_text
    assert "approval per item" in notes_text

    daily_text = " ".join(WORKFLOW_BY_KEY["daily_startup"].invariants).lower()
    assert "locked" in daily_text
    assert "explicit approval" in daily_text

    exam_text = " ".join(WORKFLOW_BY_KEY["exam_preparation"].invariants).lower()
    assert "explicit approval" in exam_text

    for template in WORKFLOWS:
        assert isinstance(template.invariants, tuple) and len(template.invariants) > 0
        assert template.default_auto_level == 1  # decision 1 default autonomy
        assert template.max_step_level() == max(step.level for step in template.steps)
        assert template.max_step_level() >= 1


# ---------------------------------------------------------------------------
# Construction guards
# ---------------------------------------------------------------------------


def _step(tool: str, key: str = "step") -> StepTemplate:
    return StepTemplate(
        step_key=key,
        tool=tool,
        purpose="purpose",
        input_expectation="inputs",
        verify_expectation="verify",
    )


def test_step_template_rejects_unknown_or_l3_tools():
    with pytest.raises(ValueError):
        _step("notes.delete")
    with pytest.raises(ValueError):
        _step("plan.regenerate_day")
    with pytest.raises(ValueError):
        _step("recommendations.dismiss")
    with pytest.raises(ValueError):
        StepTemplate(
            step_key="x",
            tool="context.bundle",
            purpose="",
            input_expectation="i",
            verify_expectation="v",
        )


def test_workflow_template_rejects_misdeclared_steps_and_fields():
    common = dict(
        workflow_key="daily_startup",
        title="t",
        summary="s",
        params_model=DAILY_STARTUP.params_model,
        outputs=("out",),
        verify_expectation="planner rows",
    )
    # a tool not declared for this workflow
    with pytest.raises(ValueError):
        WorkflowTemplate(steps=(_step("weekly.review"),), **common)
    # duplicate step_key
    duplicate_key = (
        _step("context.bundle", key="same"),
        _step("recommendations.list", key="same"),
    )
    with pytest.raises(ValueError):
        WorkflowTemplate(steps=duplicate_key, **common)
    # duplicate tool in one fixed template
    duplicate_tool = (
        _step("context.bundle", key="a"),
        _step("context.bundle", key="b"),
    )
    with pytest.raises(ValueError):
        WorkflowTemplate(steps=duplicate_tool, **common)
    # empty steps / outputs / bad confirmation route / bad default level / unknown key
    with pytest.raises(ValueError):
        WorkflowTemplate(steps=(), **common)
    with pytest.raises(ValueError):
        WorkflowTemplate(steps=(_step("context.bundle"),), **{**common, "outputs": ()})
    with pytest.raises(ValueError):
        WorkflowTemplate(
            steps=(_step("context.bundle"),),
            **{**common, "confirmation_route": "goals/confirm"},
        )
    with pytest.raises(ValueError):
        WorkflowTemplate(
            steps=(_step("context.bundle"),), **{**common, "default_auto_level": 4}
        )
    with pytest.raises(ValueError):
        WorkflowTemplate(
            steps=(_step("context.bundle"),), **{**common, "default_auto_level": 1}
        )
    with pytest.raises(ValueError):
        WorkflowTemplate(
            steps=(_step("context.bundle"),), **{**common, "workflow_key": "nope"}
        )

    class NotWorkflowParams(BaseModel):
        model_config = {"extra": "forbid"}

    with pytest.raises(ValueError):
        WorkflowTemplate(
            steps=(_step("context.bundle"),),
            **{**common, "params_model": NotWorkflowParams},
        )
