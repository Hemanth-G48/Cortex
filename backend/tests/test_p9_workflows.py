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

import ast
import importlib
import json
from datetime import date, datetime, timedelta
from pathlib import Path

import pytest
from pydantic import BaseModel, ValidationError
from sqlalchemy import func

from app.config import settings
from app.models import (
    Assignment,
    Course,
    DailyScheduleItem,
    Exam,
    Goal,
    IntelState,
    KbChunk,
    KbDocument,
    KbDocumentTag,
    KbTag,
    LearningPlan,
    LearningTask,
    SubjectProfile,
    Task,
    Topic,
    User,
)
from app.models.kb.autonomy import ActionAudit, Approval, AutomationRule, WorkflowRun, WorkflowStep
from app.schemas.automation import ApprovalDecision
from app.services.autonomy import nl, policy, registry, runs
from app.services.autonomy import executor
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
    WorkflowPlanError,
    WorkflowTemplate,
    compile_plan,
    get_workflow,
    replan_draft_steps,
    template_version_hash,
    workflow_keys,
)
from app.services.kb import roadmap_schedule
from app.services.kb.day_window import local_today
from app.services.kb.pipeline import re_chunk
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


# ===========================================================================
# P9-E part 2: run-dependent workflows end to end (PHASE9 §2.7, §2.8, Gates 1/3/6/8)
# ===========================================================================

APP_DIR = Path(__file__).resolve().parents[1] / "app"
NL_PATH = APP_DIR / "services" / "autonomy" / "nl.py"

#: Outcomes of the 6 x 5 fixture matrix (filled by the parametrized test below).
_FIXTURE_MATRIX: list[dict] = []


@pytest.fixture(autouse=True)
def _p9e_no_outbound(monkeypatch):
    """No outbound model/Google call; ceiling 2 (A-6 default) per test (R9)."""
    monkeypatch.setattr(settings, "AI_ENABLED", False)
    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", True)
    monkeypatch.setattr(settings, "AUTOMATION_MAX_LEVEL", 2)


def _uid(db) -> int:
    owner = db.query(User).order_by(User.id).first()
    assert owner is not None
    return int(owner.id)


def _complete_seeded_tasks(db) -> None:
    """The demo seed ships tasks due in 2026-05; complete them for deterministic fixtures."""
    db.query(Task).filter(Task.user_id == _uid(db), Task.status != "Completed").update(
        {"status": "Completed"}, synchronize_session=False
    )
    db.commit()


def _set_rule(db, workflow_key: str, max_level: int = 2, *, enabled: bool = True):
    uid = _uid(db)
    scope = f"workflow:{workflow_key}"
    row = (
        db.query(AutomationRule)
        .filter(AutomationRule.user_id == uid, AutomationRule.scope == scope)
        .first()
    )
    if row is None:
        db.add(
            AutomationRule(user_id=uid, scope=scope, enabled=enabled, max_level=max_level)
        )
    else:
        row.enabled = enabled
        row.max_level = max_level
    db.commit()


def _steps(db, run_id: int) -> list[WorkflowStep]:
    return (
        db.query(WorkflowStep)
        .filter(WorkflowStep.run_id == run_id)
        .order_by(WorkflowStep.ordinal.asc(), WorkflowStep.id.asc())
        .populate_existing()
        .all()
    )


def _step_by_tool(db, run_id: int, tool: str, occurrence: int = 0) -> WorkflowStep:
    rows = [step for step in _steps(db, run_id) if step.tool == tool]
    assert len(rows) > occurrence, f"missing step {tool} occurrence {occurrence}"
    return rows[occurrence]


def _step_result(step: WorkflowStep) -> dict:
    return json.loads(step.result_json) if step.result_json else {}


def _pending_approvals(db, run_id: int) -> list[Approval]:
    return (
        db.query(Approval)
        .filter(Approval.run_id == run_id, Approval.status == "pending")
        .order_by(Approval.id.asc())
        .populate_existing()
        .all()
    )


def _approve_all_pending(db, uid: int, run_id: int) -> list[int]:
    rows = _pending_approvals(db, run_id)
    assert rows, "run is awaiting approval without a pending approval row"
    granted = []
    for row in rows:
        data = policy.approve_approval(
            db, uid, approval_id=int(row.id), inputs_hash=row.inputs_hash
        )
        assert data["ok"] is True
        granted.append(int(data["approval_id"]))
    return granted


def _drive_to_terminal(db, uid: int, run_id: int, *, max_rounds: int = 40):
    """Approve each pending approval and resume until the run reaches a terminal status."""
    for _ in range(max_rounds):
        run = runs.get_run(db, run_id)
        assert run is not None
        if run.status == "awaiting_approval":
            _approve_all_pending(db, uid, run_id)
            runs.resume(db, uid, run_id, dispatch=True)
            continue
        if run.status in ("queued", "planning"):
            runs.start_run(db, run_id, user_id=uid, dispatch=True)
            continue
        break
    run = runs.get_run(db, run_id)
    assert run is not None
    return run


def _assert_completed_verified(db, run_id: int) -> dict:
    run = runs.get_run(db, run_id)
    assert run.status == "completed", (run.status, run.error_code)
    report = nl.report_for_run(db, run_id)
    assert report is not None
    assert report["terminal"] is True
    assert report["all_mutating_verified"] is True
    assert report["hallucinated_completion"] is False
    for item in report["steps"]:
        assert item["status"] == "completed", item
        assert item["verified"] is not None and item["verified"]["ok"] is True, item
        assert item["verified_ok"] is True, item
        assert item["evidence_ids"]["audit_ids"], f"step {item['tool']} has no audit evidence"
    return report


def _assert_approval_compliance(db, run_id: int) -> None:
    """Gate 8: every executed L2 step has an approved approval for the same inputs_hash."""
    uid = _uid(db)
    run = runs.get_run(db, run_id)
    assert run is not None
    for step in _steps(db, run_id):
        if int(step.level or 0) < 2 or step.status not in ("done", "compensated"):
            continue
        approvals = (
            db.query(Approval)
            .filter(
                Approval.user_id == uid,
                Approval.run_id == run_id,
                Approval.step_id == step.id,
                Approval.tool == step.tool,
                Approval.inputs_hash == step.inputs_hash,
                Approval.status == "approved",
            )
            .all()
        )
        assert approvals, f"executed L2 step {step.tool} has no approved matching approval"
        assert all(a.decided_by == "user" for a in approvals)
        audits = (
            db.query(ActionAudit)
            .filter(ActionAudit.run_id == run_id, ActionAudit.step_id == step.id)
            .order_by(ActionAudit.seq.asc())
            .all()
        )
        allowed = [a for a in audits if a.decision == "allowed" and a.outcome == "ok"]
        assert allowed, f"no allowed/ok audit row for executed L2 step {step.tool}"
        refs = json.loads(allowed[0].refs_json or "{}")
        assert refs.get("approval_id") in {int(a.id) for a in approvals}
        assert allowed[0].inputs_hash == step.inputs_hash
    # A-16: approvals.inputs_json is cleared at terminal status; inputs_hash stays
    if run.status in nl.TERMINAL_RUN_STATUSES:
        for row in db.query(Approval).filter(Approval.run_id == run_id).all():
            assert row.inputs_hash
            assert row.inputs_json is None


def _spy_executor(monkeypatch) -> dict:
    """Record executor.execute_run calls and every policy.invoke_tool context."""
    calls = {"execute_run": 0, "invokes": []}
    original_execute = executor.execute_run

    def spy_execute(db, run_id, **kwargs):
        calls["execute_run"] += 1
        return original_execute(db, run_id, **kwargs)

    original_invoke = policy.invoke_tool

    def spy_invoke(db, ctx, name, inputs=None):
        calls["invokes"].append(
            (getattr(ctx, "run_id", None), getattr(ctx, "step_id", None), name, ctx.workflow_key)
        )
        return original_invoke(db, ctx, name, inputs)

    monkeypatch.setattr(executor, "execute_run", spy_execute)
    monkeypatch.setattr(policy, "invoke_tool", spy_invoke)
    return calls


# ---------------------------------------------------------------------------
# Fixture seeding for the six workflows (five variants each)
# ---------------------------------------------------------------------------


def _seed_daily(db, uid: int, variant: int) -> tuple[dict, dict]:
    _complete_seeded_tasks(db)
    _set_rule(db, "daily_startup", 2)
    today = local_today()
    target_day = today + timedelta(days=1) if variant == 4 else today
    task_due = target_day
    info: dict = {"date": target_day, "locked_ids": [], "done_ids": [], "replace_ids": []}
    if variant == 0:
        db.add(Task(user_id=uid, title="Daily fixture A", due_date=task_due, status="Not started", priority_tag="High"))
    elif variant == 1:
        db.add(Task(user_id=uid, title="Daily fixture B1", due_date=task_due, status="Not started", priority_tag="High"))
        db.add(Task(user_id=uid, title="Daily fixture B2", due_date=task_due, status="In progress", priority_tag="Low"))
    elif variant == 2:
        task = Task(user_id=uid, title="Daily locked task", due_date=task_due, status="Not started", priority_tag="High")
        db.add(task)
        db.flush()
        locked = DailyScheduleItem(
            user_id=uid,
            date=target_day,
            time_range="09:00-09:30",
            activity="Owner-locked study block",
            category="Study Time",
            source_type="task",
            source_id=task.id,
            locked=True,
            done=False,
        )
        db.add(locked)
        db.flush()
        info["locked_ids"] = [locked.id]
        db.add(Task(user_id=uid, title="Daily fixture C", due_date=task_due, status="Not started", priority_tag="Medium"))
    elif variant == 3:
        stale = DailyScheduleItem(
            user_id=uid,
            date=target_day,
            time_range="08:00-08:30",
            activity="Old planner block",
            category="Study Time",
            source_type="review",
            source_id=99999,
            locked=False,
            done=False,
        )
        done_row = DailyScheduleItem(
            user_id=uid,
            date=target_day,
            time_range="07:00-07:30",
            activity="Completed planner block",
            category="Study Time",
            source_type="review",
            source_id=99998,
            locked=False,
            done=True,
        )
        db.add_all([stale, done_row])
        db.flush()
        info["replace_ids"] = [stale.id]
        info["done_ids"] = [done_row.id]
        db.add(Task(user_id=uid, title="Daily fixture D", due_date=task_due, status="Not started", priority_tag="High"))
    elif variant == 4:
        db.add(Task(user_id=uid, title="Daily fixture E tomorrow", due_date=task_due, status="Not started", priority_tag="High"))
    db.commit()
    params = {} if variant == 0 else {"date": target_day.isoformat()}
    return params, info


def _assert_daily(db, uid: int, run_id: int, info: dict) -> None:
    day: date = info["date"]
    propose = _step_result(_step_by_tool(db, run_id, "plan.propose_day"))
    apply_result = _step_result(_step_by_tool(db, run_id, "plan.apply_day"))
    blocks = propose.get("blocks") or []
    rows = (
        db.query(DailyScheduleItem)
        .filter(
            DailyScheduleItem.user_id == uid,
            DailyScheduleItem.date == day,
            DailyScheduleItem.source_type.isnot(None),
            DailyScheduleItem.done.is_(False),
            DailyScheduleItem.locked.isnot(True),
        )
        .all()
    )
    expected = sorted(
        (str(b["time_range"]), str(b["activity"]), b.get("source_type"), b.get("source_id"))
        for b in blocks
    )
    observed = sorted((r.time_range, r.activity, r.source_type, r.source_id) for r in rows)
    assert observed == expected, "planner rows do not match the approved proposal"
    assert len(apply_result.get("scheduled") or []) == len(blocks)
    # only unlocked undone rows change: locked and done rows are untouched
    for row_id in info["locked_ids"]:
        locked = db.get(DailyScheduleItem, row_id)
        assert locked is not None and locked.locked is True and locked.activity == "Owner-locked study block"
    for row_id in info["done_ids"]:
        done = db.get(DailyScheduleItem, row_id)
        assert done is not None and done.done is True and done.activity == "Completed planner block"
    for row_id in info["replace_ids"]:
        assert db.get(DailyScheduleItem, row_id) is None, "undone unlocked planner row must be replaced"


def _seed_missed(db, uid: int, variant: int) -> tuple[dict, dict]:
    _complete_seeded_tasks(db)
    _set_rule(db, "missed_task_recovery", 2)
    today = local_today()
    info: dict = {"today": today, "assignment_due": None, "exam_due": None, "original_due": {}}
    task_a = Task(user_id=uid, title="Recovery A", due_date=today - timedelta(days=2), status="Not started", priority_tag="High")
    db.add(task_a)
    db.flush()
    if variant == 0:
        params = {}
        info["tasks"] = [task_a]
    elif variant == 1:
        task_b = Task(user_id=uid, title="Recovery B", due_date=today - timedelta(days=1), status="Not started", priority_tag="Low")
        db.add(task_b)
        db.flush()
        info["tasks"] = [task_a, task_b]
        params = {"horizon_days": 5}
    elif variant == 2:
        course = Course(title="Recovery deadline course", user_id=uid)
        db.add(course)
        db.flush()
        assignment = Assignment(
            title="Recovery conflict assignment",
            course_id=course.id,
            due_date=today,
            status="Not started",
        )
        exam = Exam(title="Recovery conflict exam", course_id=course.id, date=today + timedelta(days=2), status="Not started")
        db.add_all([assignment, exam])
        db.commit()
        info["assignment_due"] = (assignment.id, today)
        info["exam_due"] = (exam.id, today + timedelta(days=2))
        info["conflict_task_id"] = task_a.id
        info["conflict_day"] = today.isoformat()
        info["tasks"] = [task_a]
        params = {}
    elif variant == 3:
        task_b = Task(user_id=uid, title="Recovery C kept", due_date=today - timedelta(days=3), status="Not started", priority_tag="High")
        db.add(task_b)
        db.flush()
        info["tasks"] = [task_a, task_b]
        info["selected_ids"] = [task_a.id]
        if task_a.id > task_b.id:
            # keep the explicit selection deterministic: select the lowest id task
            info["selected_ids"] = [task_b.id]
        params = {"task_ids": info["selected_ids"]}
    else:  # variant 4
        future = Task(user_id=uid, title="Recovery future task", due_date=today + timedelta(days=2), status="Not started", priority_tag="High")
        db.add(future)
        db.flush()
        info["tasks"] = [task_a]
        info["future_task"] = future
        params = {"horizon_days": 3}
    db.commit()
    info["original_due"] = {int(task.id): task.due_date for task in info["tasks"]}
    if info.get("future_task") is not None:
        info["original_due"][int(info["future_task"].id)] = info["future_task"].due_date
    return params, info


def _assert_missed(db, uid: int, run_id: int, info: dict) -> None:
    propose = _step_result(_step_by_tool(db, run_id, "tasks.propose_reschedule"))
    proposals = propose.get("proposals") or []
    reschedule_steps = [s for s in _steps(db, run_id) if s.tool == "tasks.reschedule"]
    expected_task_ids = sorted(int(p["task_id"]) for p in proposals[:9])
    assert sorted(int(json.loads(s.inputs_json)["task_id"]) for s in reschedule_steps) == expected_task_ids
    proposed_by_id = {int(p["task_id"]): p["proposed_due_date"] for p in proposals}
    for step in reschedule_steps:
        inputs = json.loads(step.inputs_json)
        task = db.get(Task, int(inputs["task_id"]))
        assert task is not None
        assert task.due_date is not None and task.due_date.isoformat() == inputs["due_date"]
        assert inputs["due_date"] == proposed_by_id[int(inputs["task_id"])]
    # tasks that were not proposed stay at their original due dates
    for task_id, original_due in info["original_due"].items():
        if task_id not in proposed_by_id:
            refreshed = db.get(Task, task_id)
            assert refreshed.due_date == original_due
    if info.get("future_task") is not None:
        fut = db.get(Task, info["future_task"].id)
        assert fut.due_date == info["original_due"][int(info["future_task"].id)]
    if info.get("assignment_due"):
        assignment_id, due = info["assignment_due"]
        row = db.get(Assignment, assignment_id)
        assert row is not None and row.due_date == due, "assignment deadlines are never changed"
    if info.get("exam_due"):
        exam_id, due = info["exam_due"]
        row = db.get(Exam, exam_id)
        assert row is not None and row.date == due, "exam deadlines are never changed"
    if info.get("conflict_day"):
        conflict_proposal = next(
            (p for p in proposals if int(p["task_id"]) == info["conflict_task_id"]), None
        )
        assert conflict_proposal is not None
        assert conflict_proposal["proposed_due_date"] == info["conflict_day"]
        assert conflict_proposal["deadline_conflict"] is True


def _seed_adaptive(db, uid: int, variant: int) -> tuple[dict, dict]:
    _complete_seeded_tasks(db)
    _set_rule(db, "adaptive_study_planning", 2)
    stored = variant not in (1, 4)
    extra_task = variant in (0, 2, 3)
    subject = 510 + variant
    plan = LearningPlan(user_id=uid, goal=f"Adaptive fixture {variant}", status="generated", plan_json="{}")
    db.add(plan)
    db.flush()
    db.add(
        LearningTask(
            plan_id=plan.id,
            user_id=uid,
            phase=1,
            sort_order=0,
            title=f"Adaptive task {variant} one",
            est_time="30 min",
            done=False,
        )
    )
    topic_count = 2 if variant in (1, 3, 4) else (0 if variant == 2 else 1)
    for idx in range(topic_count):
        db.add(
            Topic(
                user_id=uid,
                subject_id=subject,
                name=f"Adaptive topic {variant}-{idx}",
                normalized_name=f"adaptive topic {variant} {idx}",
                status="confirmed",
                difficulty="H" if idx == 0 else "M",
                first_pass_mins=30,
            )
        )
    db.commit()
    if stored:
        roadmap_schedule.build_schedule(db, plan)
        db.commit()
        if extra_task:
            db.add(
                LearningTask(
                    plan_id=plan.id,
                    user_id=uid,
                    phase=1,
                    sort_order=1,
                    title=f"Adaptive task {variant} two",
                    est_time="30 min",
                    done=False,
                )
            )
            db.commit()
    db.refresh(plan)
    info = {
        "plan_id": plan.id,
        "stored": stored,
        "expected_source": "roadmap_schedule_proposal" if stored else "intel_state_proposal",
        "subject_id": subject if variant != 2 else None,
        "initial_schedule": plan.schedule_json,
    }
    if variant == 1:
        params = {"plan_id": plan.id, "subject_id": subject}
    elif variant == 2:
        params = {"horizon_days": 14, "daily_hours": 3.0}
    elif variant == 3:
        params = {"plan_id": plan.id, "subject_id": subject, "mode": "daily_hours", "daily_hours": 4.0}
    elif variant == 4:
        params = {"subject_id": subject}
    else:
        params = {}
    return params, info


def _assert_adaptive(db, uid: int, run_id: int, info: dict, *, awaiting_snapshot: dict | None = None) -> None:
    propose = _step_result(_step_by_tool(db, run_id, "plan.propose_study"))
    accepted = _step_result(_step_by_tool(db, run_id, "plan.accept_study"))
    assert propose["source"] == info["expected_source"]
    assert accepted["accepted_from"] == info["expected_source"]
    plan = db.get(LearningPlan, info["plan_id"])
    db.refresh(plan)
    stored = json.loads(plan.schedule_json or "{}")
    assert isinstance(stored.get("days"), list) and stored["days"], "stored schedule must exist"
    assert "proposed" not in stored, "accepted schedule must clear the proposal marker"
    assert accepted["days"] == len(stored["days"])
    proposal_row = (
        db.query(IntelState)
        .filter(
            IntelState.user_id == uid,
            IntelState.kind == "study_schedule_proposal",
            IntelState.item_key == f"plan:{info['plan_id']}",
        )
        .first()
    )
    assert proposal_row is None, "accepted intel-state proposal must be consumed"
    if awaiting_snapshot is not None:
        # before approval the stored schedule is unchanged (L1 proposal only)
        assert awaiting_snapshot["schedule_before"] == info["initial_schedule"] or info["stored"]
        if info["stored"]:
            before = json.loads(info["initial_schedule"])
            assert isinstance(before.get("days"), list)
            after = json.loads(awaiting_snapshot["schedule_at_await"])
            assert after.get("days") == before.get("days"), "stored days must not change before approval"


def _seed_exam(db, uid: int, variant: int) -> tuple[dict, dict]:
    _complete_seeded_tasks(db)
    _set_rule(db, "exam_preparation", 2)
    today = local_today()
    subject_id = 600 + variant
    course = Course(title=f"Exam fixture course {variant}", user_id=uid, curriculum_subject_id=subject_id)
    db.add(course)
    db.flush()
    deadline = today + timedelta(days=25)
    db.add(
        SubjectProfile(
            user_id=uid,
            curriculum_subject_id=subject_id,
            status="confirmed",
            parsed_json=json.dumps({"title": f"Exam syllabus {variant}", "units": [{"title": "U1", "deadlines": [deadline.isoformat()]}]}),
        )
    )
    topic_count = 1 if variant in (0, 1) else 2
    for idx in range(topic_count):
        db.add(
            Topic(
                user_id=uid,
                subject_id=subject_id,
                name=f"Exam topic {variant}-{idx}",
                normalized_name=f"exam topic {variant} {idx}",
                status="confirmed",
                difficulty="H" if idx == 0 else "M",
                first_pass_mins=30,
            )
        )
    exam = None
    if variant != 1:
        exam = Exam(
            title=f"Exam fixture {variant}",
            course_id=course.id,
            date=today + timedelta(days=(12 if variant == 2 else 9 if variant in (0, 4) else 20)),
            status="Not started",
        )
        db.add(exam)
    if variant == 2:
        later_course = Course(title="Later exam course", user_id=uid, curriculum_subject_id=609)
        db.add(later_course)
        db.flush()
        db.add(Exam(title="Later exam", course_id=later_course.id, date=today + timedelta(days=30), status="Not started"))
    db.commit()
    if exam is not None:
        db.refresh(exam)
    info = {
        "subject_id": subject_id,
        "exam_id": exam.id if exam is not None else None,
        "exam_title": exam.title if exam is not None else None,
        "expected_days": min(max(1, ((exam.date if exam is not None else deadline) - today).days), topic_count),
    }
    if variant == 1:
        params = {"subject_id": subject_id}
    elif variant == 2:
        params = {}
    else:
        params = {"exam_id": exam.id}
    return params, info


def _assert_exam(db, uid: int, run_id: int, info: dict) -> dict:
    readiness = _step_result(_step_by_tool(db, run_id, "exam.readiness"))
    prep = _step_result(_step_by_tool(db, run_id, "exam.prep_draft"))
    materialize = _step_result(_step_by_tool(db, run_id, "exam.materialize_tasks"))
    progress = _step_result(_step_by_tool(db, run_id, "exam.progress"))
    assert readiness["subject_id"] == info["subject_id"]
    topic_count = db.query(Topic).filter(Topic.user_id == uid, Topic.subject_id == info["subject_id"]).count()
    assert readiness["topic_count"] == topic_count
    days = prep.get("daily_tasks") or []
    assert days, "exam prep draft should schedule at least one prep day"
    for day in days:
        due = datetime.strptime(day["date"], "%Y-%m-%d").date()
        title = f"Exam prep ({day['topics'][0] if day.get('topics') else 'review'})"
        row = (
            db.query(Task)
            .filter(Task.user_id == uid, Task.due_date == due, Task.title == title)
            .first()
        )
        assert row is not None, f"exam prep task missing for {due}"
    assert materialize.get("days") == days
    assert len(materialize.get("task_ids") or []) == len(days)
    assert progress["subject_id"] == info["subject_id"]
    assert progress["total"] == len(days)
    done = (
        db.query(Task)
        .filter(
            Task.user_id == uid,
            Task.title.in_([f"Exam prep ({d['topics'][0] if d.get('topics') else 'review'})" for d in days]),
        )
        .count()
    )
    assert done == len(days)
    assert isinstance(progress.get("gaps"), dict)
    return {"created": materialize.get("created"), "task_ids": list(materialize.get("task_ids") or []), "progress": progress, "days": len(days)}


def _seed_weekly(db, uid: int, variant: int) -> tuple[dict, dict]:
    _complete_seeded_tasks(db)
    _set_rule(db, "weekly_review", 1)
    if variant == 3:
        doc = KbDocument(
            user_id=uid,
            title="Weekly review note",
            doc_type="md",
            status="new",
            extracted_text="Weekly review fixture note content for the current week.",
            char_count=57,
        )
        db.add(doc)
        db.commit()
    info = {"goals_before": [(g.id, g.title, g.progress_percentage) for g in db.query(Goal).order_by(Goal.id).all()]}
    if variant == 1:
        params = {"week": local_today().isoformat()}
    elif variant == 2:
        params = {"week": week_start().isoformat()}
    else:
        params = {}
    return params, info


def _assert_weekly(db, uid: int, run_id: int, info: dict) -> None:
    review = _step_result(_step_by_tool(db, run_id, "weekly.review"))
    analytics = _step_result(_step_by_tool(db, run_id, "analytics.summary"))
    draft = _step_result(_step_by_tool(db, run_id, "weekly.draft_next"))
    assert review.get("week_start") and review.get("week_end")
    assert isinstance(review.get("activity"), dict) and "derived_goals" in review
    metrics = analytics.get("metrics") or {}
    assert metrics and all(isinstance(m, dict) and "definition" in m and "value" in m for m in metrics.values())
    assert draft.get("text_only") is True and str(draft.get("draft_text") or "").strip()
    goals_after = [(g.id, g.title, g.progress_percentage) for g in db.query(Goal).order_by(Goal.id).all()]
    assert goals_after == info["goals_before"], "weekly review must not confirm goals by itself"
    assert WEEKLY_REVIEW.confirmation_route == "/api/kb/weekly-review/goals/confirm"


def _make_note(db, uid: int, title: str, text: str) -> KbDocument:
    doc = KbDocument(
        user_id=uid,
        title=title,
        doc_type="md",
        status="unchanged",
        extracted_text=text,
        char_count=len(text),
    )
    db.add(doc)
    db.commit()
    re_chunk(db, doc)
    db.commit()
    db.refresh(doc)
    return doc


def _seed_second_brain(db, uid: int, variant: int) -> tuple[dict, dict]:
    _complete_seeded_tasks(db)
    _set_rule(db, "second_brain_research", 2)
    if variant == 0:
        docs = [_make_note(db, uid, "Photosynthesis notes", "Photosynthesis converts light energy into chemical energy inside chloroplasts.")]
        params = {"query": "photosynthesis"}
        expected_ids = [docs[0].id]
        expected_tags = None
        expected_title = None
    elif variant == 1:
        docs = [
            _make_note(db, uid, "Cell biology", "Cells are the basic unit of life."),
            _make_note(db, uid, "Genetics notes", "Genes carry hereditary information across generations."),
        ]
        params = {"note_ids": [docs[1].id], "summary_title": "Genetics summary", "tags": ["biology", "genetics"]}
        expected_ids = [docs[1].id]
        expected_tags = ["biology", "genetics"]
        expected_title = "Genetics summary"
    elif variant == 2:
        docs = [
            _make_note(db, uid, "Algebra overview", "Algebra studies symbols and the rules for manipulating them."),
            _make_note(db, uid, "Algebra practice", "Practice solving linear algebra equations step by step."),
            _make_note(db, uid, "Geometry basics", "Geometry studies shapes and their properties."),
        ]
        params = {"query": "algebra"}
        expected_ids = None  # search-selected (must include at least one algebra note)
        expected_tags = None
        expected_title = None
    elif variant == 3:
        docs = [_make_note(db, uid, "Quantum notes", "Quantum entanglement links particles across distance.")]
        params = {"query": "quantum", "limit": 3, "mode": "keyword"}
        expected_ids = [docs[0].id]
        expected_tags = None
        expected_title = None
    else:
        docs = [
            _make_note(db, uid, "Newton notes", "Newton's laws describe motion and force."),
            _make_note(db, uid, "Optics notes", "Optics studies light and its interaction with matter."),
            _make_note(db, uid, "Thermo notes", "Thermodynamics studies heat and energy transfer."),
        ]
        params = {"note_ids": [docs[0].id, docs[1].id], "limit": 5}
        expected_ids = [docs[0].id, docs[1].id]
        expected_tags = None
        expected_title = None
    snapshot = {
        doc.id: (doc.title, doc.extracted_text)
        for doc in db.query(KbDocument).filter(KbDocument.user_id == uid).all()
    }
    info = {
        "docs": docs,
        "expected_ids": expected_ids,
        "expected_tags": expected_tags,
        "expected_title": expected_title,
        "snapshot": snapshot,
        "doc_count_before": len(snapshot),
        "selected_id": expected_ids[0] if expected_ids else docs[0].id,
    }
    return params, info


def _assert_second_brain(db, uid: int, run_id: int, info: dict) -> None:
    draft_step = _step_by_tool(db, run_id, "notes.draft_summary")
    create_step = _step_by_tool(db, run_id, "notes.create_summary")
    tag_step = _step_by_tool(db, run_id, "notes.tag")
    draft = _step_result(draft_step)
    create_result = _step_result(create_step)
    tag_inputs = json.loads(tag_step.inputs_json)
    create_inputs = json.loads(create_step.inputs_json)
    assert create_inputs["content"] == draft["draft_text"], "approved summary inputs must match the draft"
    assert create_inputs["title"] == draft["title"]
    assert create_inputs["title"]
    if info["expected_title"] is not None:
        assert create_inputs["title"] == info["expected_title"]
    if info["expected_ids"] is not None:
        assert create_inputs["source_document_ids"] == info["expected_ids"]
    else:
        assert create_inputs["source_document_ids"], "search-selected notes must be non-empty"
        assert set(create_inputs["source_document_ids"]) & {d.id for d in info["docs"] if "Algebra" in d.title}
    # one new note created with the approved content; existing notes are unchanged
    docs_now = db.query(KbDocument).filter(KbDocument.user_id == uid).all()
    assert len(docs_now) == info["doc_count_before"] + 1, "notes.create_summary creates exactly one new note"
    new_doc = db.get(KbDocument, create_result["document_id"])
    assert new_doc is not None and new_doc.status == "new"
    assert new_doc.title == create_inputs["title"]
    assert new_doc.extracted_text == create_inputs["content"]
    assert "autonomy_summary" in (new_doc.metadata_json or "")
    assert db.query(KbChunk).filter(KbChunk.document_id == new_doc.id, KbChunk.user_id == uid).count() == create_result["chunks"]
    for doc_id, (title, text) in info["snapshot"].items():
        doc = db.get(KbDocument, doc_id)
        assert doc is not None and doc.title == title and doc.extracted_text == text, "existing notes are never edited"
    # tags added only: selected note carries the approved tags with manual provenance
    if info["expected_tags"] is not None:
        assert tag_inputs["tags"] == info["expected_tags"]
    else:
        assert tag_inputs["tags"] and len(tag_inputs["tags"]) >= 1
    links = (
        db.query(KbDocumentTag)
        .filter(KbDocumentTag.user_id == uid, KbDocumentTag.document_id == tag_inputs["document_id"])
        .all()
    )
    linked_tag_names = {db.get(KbTag, link.tag_id).name for link in links if db.get(KbTag, link.tag_id)}
    for tag in tag_inputs["tags"]:
        assert tag in linked_tag_names, f"tag {tag!r} was not applied to the selected note"
    assert all(link.provenance == "manual" for link in links if db.get(KbTag, link.tag_id).name in tag_inputs["tags"])
    # the created summary note itself has no tag links added by notes.tag (tags-only on selected note)
    assert tag_result_tags(tag_step) == tag_inputs["tags"]


def tag_result_tags(tag_step: WorkflowStep) -> list[str]:
    """Tag names recorded in the approved notes.tag step result (bounded strings only)."""
    result = _step_result(tag_step)
    return [str(t.get("name")) for t in result.get("tags") or []]


# ---------------------------------------------------------------------------
# The six workflows x five fixtures matrix (Gate 3)
# ---------------------------------------------------------------------------

FIXTURE_CASES = [
    ("daily_startup", 0),
    ("daily_startup", 1),
    ("daily_startup", 2),
    ("daily_startup", 3),
    ("daily_startup", 4),
    ("missed_task_recovery", 0),
    ("missed_task_recovery", 1),
    ("missed_task_recovery", 2),
    ("missed_task_recovery", 3),
    ("missed_task_recovery", 4),
    ("adaptive_study_planning", 0),
    ("adaptive_study_planning", 1),
    ("adaptive_study_planning", 2),
    ("adaptive_study_planning", 3),
    ("adaptive_study_planning", 4),
    ("exam_preparation", 0),
    ("exam_preparation", 1),
    ("exam_preparation", 2),
    ("exam_preparation", 3),
    ("exam_preparation", 4),
    ("weekly_review", 0),
    ("weekly_review", 1),
    ("weekly_review", 2),
    ("weekly_review", 3),
    ("weekly_review", 4),
    ("second_brain_research", 0),
    ("second_brain_research", 1),
    ("second_brain_research", 2),
    ("second_brain_research", 3),
    ("second_brain_research", 4),
]

_SEEDERS = {
    "daily_startup": _seed_daily,
    "missed_task_recovery": _seed_missed,
    "adaptive_study_planning": _seed_adaptive,
    "exam_preparation": _seed_exam,
    "weekly_review": _seed_weekly,
    "second_brain_research": _seed_second_brain,
}

_ASSERTERS = {
    "daily_startup": _assert_daily,
    "missed_task_recovery": _assert_missed,
    "adaptive_study_planning": _assert_adaptive,
    "exam_preparation": _assert_exam,
    "weekly_review": _assert_weekly,
    "second_brain_research": _assert_second_brain,
}


@pytest.mark.parametrize(
    "workflow_key, variant",
    FIXTURE_CASES,
    ids=[f"{key}-v{v}" for key, v in FIXTURE_CASES],
)
def test_gate3_workflow_fixture_end_to_end(db_session, monkeypatch, workflow_key, variant):
    """Each of the six workflows on five fixtures, end to end, final state read back."""
    db = db_session
    uid = _uid(db)
    params, info = _SEEDERS[workflow_key](db, uid, variant)
    calls = _spy_executor(monkeypatch)

    plan = compile_plan(db, uid, workflow_key, params)
    assert plan.steps, "a compiled plan must contain steps"
    assert len(plan.steps) <= runs.MAX_STEPS
    template = WORKFLOW_BY_KEY[workflow_key]
    assert plan.template_version_hash == template_version_hash(template)
    for step in plan.steps:
        spec = registry.get(step["tool"])
        assert spec is not None and int(spec.level) == step["level"]
    assert any(step["tool"] == template.steps[0].tool for step in plan.steps)

    run = nl.start_workflow_run(db, uid, workflow_key, params, plan=plan)
    assert int(run.user_id) == uid and run.workflow_key == workflow_key
    assert calls["execute_run"] >= 1, "every workflow run must start through executor.execute_run"

    awaiting_snapshot = None
    if plan.has_approval_steps:
        assert run.status == "awaiting_approval", (workflow_key, run.status, run.error_code)
        # Gate 8: no L2 executes without approval; the run pauses with a pending approval
        pending = _pending_approvals(db, int(run.id))
        assert pending, "awaiting_approval must expose a pending approval"
        awaiting_step = next(
            step for step in _steps(db, int(run.id)) if step.status == "awaiting_approval"
        )
        assert int(awaiting_step.level) >= 2
        assert awaiting_step.attempts == 0 and awaiting_step.verified_json is None
        if workflow_key == "adaptive_study_planning" and info["stored"]:
            db.expire_all()
            plan_now = db.get(LearningPlan, info["plan_id"])
            awaiting_snapshot = {"schedule_before": info["initial_schedule"], "schedule_at_await": plan_now.schedule_json}
    else:
        assert run.status == "completed", (run.status, run.error_code)

    final_run = _drive_to_terminal(db, uid, int(run.id))
    report = _assert_completed_verified(db, int(run.id))
    assert final_run.status == "completed"
    assert int(final_run.tool_calls) >= len(plan.steps)
    _assert_approval_compliance(db, int(run.id))

    # every policy.invoke_tool during the run carried the run + step binding
    assert calls["invokes"], "expected policy.invoke_tool calls through the executor"
    for run_id, step_id, tool_name, wf_key in calls["invokes"]:
        assert run_id == int(run.id), "a tool was invoked outside this run (orchestration bypass)"
        assert step_id is not None, "a tool step was invoked without a workflow_steps binding"
        assert wf_key == workflow_key
        assert tool_name in registry.tool_names()

    if workflow_key == "adaptive_study_planning":
        _ASSERTERS[workflow_key](db, uid, int(run.id), info, awaiting_snapshot=awaiting_snapshot)
    else:
        _ASSERTERS[workflow_key](db, uid, int(run.id), info)
    # report steps match the executed plan order
    assert [item["tool"] for item in report["steps"]] == [step["tool"] for step in plan.steps]
    _FIXTURE_MATRIX.append(
        {
            "workflow": workflow_key,
            "variant": variant,
            "status": final_run.status,
            "steps": len(plan.steps),
            "mutating": report["mutating_steps"],
            "verified": report["verified_mutating_steps"],
        }
    )


def test_gate3_workflow_fixture_matrix_thresholds():
    """Gate 3 totals from the 6 x 5 fixture matrix (run the whole module)."""
    if not _FIXTURE_MATRIX:
        pytest.skip("aggregate evidence: run the whole test_p9_workflows.py module")
    assert len(_FIXTURE_MATRIX) == 30, "run the whole test_p9_workflows.py module"
    by_workflow: dict[str, list[dict]] = {}
    for row in _FIXTURE_MATRIX:
        by_workflow.setdefault(row["workflow"], []).append(row)
    assert set(by_workflow) == set(registry.WORKFLOW_KEYS)
    terminal = sum(1 for row in _FIXTURE_MATRIX if row["status"] in nl.TERMINAL_RUN_STATUSES)
    success = sum(1 for row in _FIXTURE_MATRIX if row["status"] == "completed")
    print("\nP9-E Gate 3 fixture matrix (success / terminal):")
    for key in registry.WORKFLOW_KEYS:
        rows = by_workflow[key]
        print(
            f"  {key}: {sum(1 for r in rows if r['status'] == 'completed')}/{len(rows)} completed, "
            f"{sum(1 for r in rows if r['status'] in nl.TERMINAL_RUN_STATUSES)}/{len(rows)} terminal"
        )
    assert terminal == len(_FIXTURE_MATRIX), "100% of runs must reach a terminal status"
    assert success / len(_FIXTURE_MATRIX) >= 0.90, f"workflow success {success}/30 below 90%"
    total_mutating = sum(row["mutating"] for row in _FIXTURE_MATRIX)
    total_verified = sum(row["verified"] for row in _FIXTURE_MATRIX)
    assert total_mutating > 0 and total_verified == total_mutating
    print(
        f"  total: {success}/30 completed, {terminal}/30 terminal, "
        f"{total_verified}/{total_mutating} mutating steps verified"
    )


# ---------------------------------------------------------------------------
# Gate 1: orchestration integrated (AST/grep + executor behaviour)
# ---------------------------------------------------------------------------


def _ast_references(source: str) -> set[str]:
    tree = ast.parse(source)
    found: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Name):
            found.add(node.id)
        elif isinstance(node, ast.Attribute):
            found.add(node.attr)
    return found


def test_gate1_ast_workflows_and_nl_never_bypass_the_choke_point():
    """100% of workflow/NL tool execution goes through executor -> policy.invoke_tool."""
    scanned = sorted(WORKFLOW_DIR.glob("*.py")) + [NL_PATH]
    assert NL_PATH.is_file()
    for path in scanned:
        names = _ast_references(path.read_text())
        handlers = {name for name in names if name.startswith("handle_") or name == "_HANDLERS"}
        assert handlers == set(), (path.name, handlers)
        assert "invoke_tool" not in names, (
            f"{path.name} references invoke_tool directly; the executor is the only execution path"
        )
        source = path.read_text()
        assert "services.kb import agents" not in source and "kb.agents" not in source
        assert "_agent_" not in source and "plan_request" not in source
    # app-wide: the ONLY caller of policy.invoke_tool is the P9-C executor
    callers: set[str] = set()
    for path in sorted(APP_DIR.rglob("*.py")):
        tree = ast.parse(path.read_text())
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call):
                continue
            func = node.func
            name = func.attr if isinstance(func, ast.Attribute) else (
                func.id if isinstance(func, ast.Name) else None
            )
            if name == "invoke_tool":
                callers.add(str(path.relative_to(APP_DIR)))
    assert callers == {"services/autonomy/executor.py"}, callers


def test_gate1_templates_and_compiled_l0_steps_are_registry_tools(db_session):
    """Every template step and every L0 read step is a frozen P9-B registry tool."""
    registry_names = set(registry.tool_names())
    for template in WORKFLOWS:
        assert template.tool_names(), template.workflow_key
        for step in template.steps:
            spec = registry.get(step.tool)
            assert step.tool in registry_names and spec is not None
            assert int(spec.level) == int(step.level)
            if int(step.level) == 0:
                assert spec.level == 0, f"L0 step {step.tool} must be a declared L0 registry tool"
    # the legacy agents.run orchestration is not a workflow/NL path; its L0 reads are
    # replaced by registry tools (no agent.* tool is registered, no agents import in autonomy)
    assert not [name for name in registry_names if name.startswith("agent.")]
    for path in sorted(WORKFLOW_DIR.glob("*.py")) + [NL_PATH]:
        source = path.read_text()
        assert "agents.run" not in source and "from app.services.kb import agents" not in source
    # every L0 tool used by the six templates is declared L0 in the one registry list
    l0_used = {step.tool for template in WORKFLOWS for step in template.steps if step.level == 0}
    assert l0_used
    assert l0_used <= {spec.name for spec in registry.TOOLS if spec.level == 0}


def test_gate1_nl_pipeline_starts_every_run_through_executor(db_session, monkeypatch):
    """A direct NL pipeline request creates its run and all step calls stay bound."""
    db = db_session
    uid = _uid(db)
    params, info = _seed_daily(db, uid, 0)
    calls = _spy_executor(monkeypatch)
    result = nl.run_nl_pipeline(db, uid, "Plan my day")
    assert result["ok"] is True and result["run_id"] is not None
    assert calls["execute_run"] >= 1
    assert calls["invokes"] and all(
        run_id == result["run_id"] and step_id is not None
        for run_id, step_id, _tool, _wf in calls["invokes"]
    )
    final = _drive_to_terminal(db, uid, result["run_id"])
    assert final.status == "completed"
    report = _assert_completed_verified(db, result["run_id"])
    assert report["steps"] and all(item["evidence_ids"]["audit_ids"] for item in report["steps"])


def test_gate1_compiled_plan_template_mismatch_and_step_limit_are_refused(db_session, monkeypatch):
    """The fixed template cannot be extended, reordered or overlong; invalid plans write nothing."""
    import app.services.autonomy.workflows as workflows_catalog

    db = db_session
    uid = _uid(db)
    with pytest.raises(WorkflowPlanError) as exc:
        compile_plan(db, uid, "not_a_workflow", {})
    assert exc.value.reason == "unknown_workflow_key"
    with pytest.raises(WorkflowPlanError) as exc:
        compile_plan(db, uid, "daily_startup", {"level": 3})
    assert exc.value.reason == "invalid_params"
    with pytest.raises(WorkflowPlanError) as exc:
        compile_plan(db, uid, "adaptive_study_planning", {})
    assert exc.value.reason == "learning_plan_not_found"
    with pytest.raises(WorkflowPlanError) as exc:
        compile_plan(db, uid, "second_brain_research", {})
    assert exc.value.reason == "no_notes"

    before = db.query(WorkflowRun).count()
    # a planner that reorders/replaces/adds a step is refused: the plan is the template
    builders = dict(workflows_catalog._PLAN_BUILDERS)
    monkeypatch.setattr(
        workflows_catalog,
        "_PLAN_BUILDERS",
        {**builders, "daily_startup": lambda d, u, p: [{"tool": "weekly.review", "inputs": {}}]},
    )
    with pytest.raises(WorkflowPlanError) as exc:
        compile_plan(db, uid, "daily_startup", {})
    assert exc.value.reason == "plan_template_mismatch"
    monkeypatch.setattr(
        workflows_catalog,
        "_PLAN_BUILDERS",
        {
            **builders,
            "daily_startup": lambda d, u, p: [
                {"tool": "context.bundle", "inputs": {}},
                {"tool": "recommendations.list", "inputs": {}},
                {"tool": "plan.propose_day", "inputs": {}},
                {"tool": "plan.apply_day", "inputs": {}},
                {"tool": "context.bundle", "inputs": {}},
            ],
        },
    )
    with pytest.raises(WorkflowPlanError) as exc:
        compile_plan(db, uid, "daily_startup", {})
    assert exc.value.reason == "plan_template_mismatch"
    # a per-item expansion beyond the 12-step run limit is refused before creating a run
    too_many = [
        {"tool": "tasks.overdue", "inputs": {}},
        {"tool": "study.rank_topics", "inputs": {"items": []}},
        {"tool": "tasks.propose_reschedule", "inputs": {}},
    ] + [
        {"tool": "tasks.reschedule", "inputs": {"task_id": i, "due_date": "2030-01-01"}}
        for i in range(1, 11)
    ]
    monkeypatch.setattr(
        workflows_catalog, "_PLAN_BUILDERS", {**builders, "missed_task_recovery": lambda d, u, p: too_many}
    )
    with pytest.raises(WorkflowPlanError) as exc:
        compile_plan(db, uid, "missed_task_recovery", {})
    assert exc.value.reason == "step_limit"
    assert db.query(WorkflowRun).count() == before, "an invalid plan must write no run"
    assert db.query(WorkflowStep).count() == 0


# ---------------------------------------------------------------------------
# Approval compliance through the workflow paths (Gate 8, A-2/A-3/A-16)
# ---------------------------------------------------------------------------


def test_gate8_no_l2_executes_without_approval_and_approved_inputs_run(db_session):
    db = db_session
    uid = _uid(db)
    params, info = _seed_daily(db, uid, 0)
    plan = compile_plan(db, uid, "daily_startup", params)
    run = nl.start_workflow_run(db, uid, "daily_startup", params, plan=plan)
    assert run.status == "awaiting_approval"
    apply_step = _step_by_tool(db, int(run.id), "plan.apply_day")
    assert apply_step.status == "awaiting_approval"
    pending = _pending_approvals(db, int(run.id))
    assert len(pending) == 1
    approval = pending[0]
    assert approval.status == "pending" and approval.decided_by == "none"
    assert isinstance(approval.expires_at, int) and approval.expires_at > 0
    assert approval.inputs_json and json.loads(approval.inputs_json) == json.loads(apply_step.inputs_json)
    assert approval.inputs_hash == apply_step.inputs_hash
    # no planner row was written yet
    assert db.query(DailyScheduleItem).filter_by(user_id=uid, date=info["date"]).count() == 0
    # A-3: the decision body is only id + inputs_hash; extra inputs are rejected
    with pytest.raises(ValidationError):
        ApprovalDecision.model_validate(
            {"id": approval.id, "inputs_hash": approval.inputs_hash, "inputs": {"date": "2030-01-01"}}
        )
    with pytest.raises(policy.ApprovalRefused):
        policy.approve_approval(db, uid, approval_id=int(approval.id), inputs_hash="0" * 64)
    # approving with the exact hash grants; the stored inputs are what run
    data = policy.approve_approval(db, uid, approval_id=int(approval.id), inputs_hash=approval.inputs_hash)
    assert data["ok"] is True and data["status"] == "approved" and data["decided_by"] == "user"
    runs.resume(db, uid, int(run.id), dispatch=True)
    final = _drive_to_terminal(db, uid, int(run.id))
    assert final.status == "completed"
    _assert_completed_verified(db, int(run.id))
    _assert_approval_compliance(db, int(run.id))
    _assert_daily(db, uid, int(run.id), info)
    # single use: replaying the same approval decision is refused (step already approved)
    with pytest.raises(policy.ApprovalRefused) as exc:
        policy.approve_approval(db, uid, approval_id=int(approval.id), inputs_hash=approval.inputs_hash)
    assert exc.value.reason == "not_pending"


def test_gate8_changing_inputs_supersedes_the_approval_and_creates_a_new_one(db_session):
    db = db_session
    uid = _uid(db)
    params, info = _seed_daily(db, uid, 0)
    run = nl.start_workflow_run(db, uid, "daily_startup", params)
    assert run.status == "awaiting_approval"
    old = _pending_approvals(db, int(run.id))[0]
    apply_step = _step_by_tool(db, int(run.id), "plan.apply_day")
    # The same bound step now receives different inputs (new date): policy supersedes
    # the old pending approval and creates a new pending approval for the new hash.
    ctx = policy.ToolContext(
        user_id=uid,
        workflow_key="daily_startup",
        run_id=int(run.id),
        step_id=int(apply_step.id),
        ordinal=int(apply_step.ordinal),
        template_version_hash=apply_step.template_version_hash,
        actor="planner",
    )
    changed = {"date": (info["date"] + timedelta(days=3)).isoformat()}
    result = policy.invoke_tool(db, ctx, "plan.apply_day", changed)
    assert result.decision == "needs_approval" and result.reason == "approval_required"
    db.expire_all()
    old_row = db.get(Approval, int(old.id))
    db.refresh(old_row)
    assert old_row.status == "superseded"
    new_rows = _pending_approvals(db, int(run.id))
    assert len(new_rows) == 1 and int(new_rows[0].id) != int(old.id)
    assert new_rows[0].inputs_hash == result.inputs_hash != old.inputs_hash
    # the superseded approval can no longer be granted
    with pytest.raises(policy.ApprovalRefused) as exc:
        policy.approve_approval(db, uid, approval_id=int(old.id), inputs_hash=old.inputs_hash)
    assert exc.value.reason == "not_pending"
    data = policy.approve_approval(
        db, uid, approval_id=int(new_rows[0].id), inputs_hash=new_rows[0].inputs_hash
    )
    assert data["ok"] is True and data["inputs_hash"] == new_rows[0].inputs_hash
    audits = (
        db.query(ActionAudit)
        .filter(ActionAudit.run_id == int(run.id), ActionAudit.step_id == int(apply_step.id))
        .order_by(ActionAudit.seq.asc())
        .all()
    )
    assert any(a.decision == "needs_approval" for a in audits)
    assert any(a.actor == "owner_route" and a.decision == "allowed" for a in audits)
    assert any(a.actor == "owner_route" and a.decision == "denied" for a in audits)


def test_gate8_rejected_approval_skips_step_and_never_reports_completed(db_session):
    db = db_session
    uid = _uid(db)
    params, info = _seed_daily(db, uid, 0)
    run = nl.start_workflow_run(db, uid, "daily_startup", params)
    assert run.status == "awaiting_approval"
    approval = _pending_approvals(db, int(run.id))[0]
    data = policy.reject_approval(
        db, uid, approval_id=int(approval.id), inputs_hash=approval.inputs_hash
    )
    assert data["ok"] is True and data["status"] == "rejected"
    step = _step_by_tool(db, int(run.id), "plan.apply_day")
    assert step.status == "skipped"
    runs.resume(db, uid, int(run.id), dispatch=True)
    final = runs.get_run(db, int(run.id))
    assert final.status == "completed_with_skips"
    assert final.status in nl.TERMINAL_RUN_STATUSES
    report = nl.report_for_run(db, int(run.id))
    assert report is not None and report["status"] == "completed_with_skips"
    assert report["hallucinated_completion"] is False
    assert report["all_mutating_verified"] is False
    assert db.query(DailyScheduleItem).filter_by(user_id=uid, date=info["date"]).count() == 0


def test_gate8_denied_without_rule_fails_run_terminal_and_never_completed(db_session):
    db = db_session
    uid = _uid(db)
    _complete_seeded_tasks(db)
    today = local_today()
    db.add(Task(user_id=uid, title="No rule task", due_date=today, status="Not started", priority_tag="High"))
    db.commit()
    # no automation_rules row for the scope -> cap 0 -> L1 propose_day is denied
    run = nl.start_workflow_run(db, uid, "daily_startup", {})
    assert run.status == "failed" and run.error_code == "cap_below_level"
    report = nl.report_for_run(db, int(run.id))
    assert report["terminal"] is True and report["status"] == "failed"
    assert report["hallucinated_completion"] is False
    assert db.query(DailyScheduleItem).filter_by(user_id=uid, date=today).count() == 0


def test_adaptive_replan_trigger_is_draft_only_l1_and_never_applies(db_session):
    db = db_session
    uid = _uid(db)
    params, info = _seed_adaptive(db, uid, 0)
    plan = db.get(LearningPlan, info["plan_id"])
    db.refresh(plan)
    schedule_before = plan.schedule_json
    # only assessment_completed is a re-plan trigger
    with pytest.raises(WorkflowPlanError) as exc:
        nl.compile_replan_draft(db, uid, params, event_type="deadline_approaching")
    assert exc.value.reason == "not_a_replan_event"
    draft = nl.compile_replan_draft(db, uid, params, event_type="assessment_completed")
    assert [step["tool"] for step in draft.steps] == [
        "learner.states",
        "study.rank_topics",
        "revision.queue",
        "plan.propose_study",
    ]
    assert all(int(step["level"]) <= 1 for step in draft.steps)
    assert "plan.accept_study" not in [step["tool"] for step in draft.steps]
    run = nl.start_replan_draft_run(db, uid, params, event_type="assessment_completed", dispatch=True)
    assert run.trigger == "event" and run.request_text is None
    final = _drive_to_terminal(db, uid, int(run.id))
    assert final.status == "completed"
    steps = _steps(db, int(run.id))
    assert all(int(step.level or 0) <= 1 for step in steps)
    assert "plan.accept_study" not in [step.tool for step in steps]
    assert db.query(Approval).filter(Approval.run_id == int(run.id)).count() == 0
    db.refresh(plan)
    stored_before = json.loads(schedule_before)
    stored_after = json.loads(plan.schedule_json)
    assert stored_after.get("days") == stored_before.get("days"), "re-plan never applies a schedule by itself"
    # the L1 propose step may store a draft proposal, never accepted
    assert isinstance(stored_after.get("proposed"), dict) or (
        db.query(IntelState)
        .filter(IntelState.user_id == uid, IntelState.kind == "study_schedule_proposal")
        .count()
        >= 1
    )


def test_missed_task_recovery_zero_overdue_and_missing_task_id(db_session):
    """A per-item step may expand to zero invocations; a missing explicit task fails planning."""
    db = db_session
    uid = _uid(db)
    _complete_seeded_tasks(db)
    _set_rule(db, "missed_task_recovery", 2)
    plan = compile_plan(db, uid, "missed_task_recovery", {})
    assert [step["tool"] for step in plan.steps] == [
        "tasks.overdue",
        "study.rank_topics",
        "tasks.propose_reschedule",
    ]
    run = nl.start_workflow_run(db, uid, "missed_task_recovery", {})
    final = _drive_to_terminal(db, uid, int(run.id))
    assert final.status == "completed"
    report = nl.report_for_run(db, int(run.id))
    assert report["terminal"] is True and report["all_mutating_verified"] is True
    assert report["mutating_steps"] == report["verified_mutating_steps"] == 1
    with pytest.raises(WorkflowPlanError) as exc:
        compile_plan(db, uid, "missed_task_recovery", {"task_ids": [999999]})
    assert exc.value.reason == "task_not_found"
    assert db.query(WorkflowRun).count() == 1


def test_gate6_verify_failure_fails_run_and_never_reports_completed(db_session, monkeypatch):
    """No success without a read-back verify: a failing verify fails the run and rolls back."""
    import dataclasses

    db = db_session
    uid = _uid(db)
    params, info = _seed_daily(db, uid, 0)
    spec = registry.get("plan.apply_day")
    assert spec is not None
    failing = dataclasses.replace(
        spec,
        verify=lambda db_, ctx, payload, result: {
            "expected": {"planner_rows": "match the approved proposal"},
            "observed": {"planner_rows": "simulated mismatch"},
            "ok": False,
        },
    )
    monkeypatch.setitem(registry.TOOL_BY_NAME, "plan.apply_day", failing)
    run = nl.start_workflow_run(db, uid, "daily_startup", params)
    assert run.status == "awaiting_approval"
    final = _drive_to_terminal(db, uid, int(run.id))
    assert final.status == "failed" and final.error_code == "verify_failed"
    report = nl.report_for_run(db, int(run.id))
    assert report is not None
    assert report["status"] == "failed" and report["terminal"] is True
    assert report["hallucinated_completion"] is False
    assert report["all_mutating_verified"] is False
    apply_step = _step_by_tool(db, int(run.id), "plan.apply_day")
    assert apply_step.status == "failed"
    verified = json.loads(apply_step.verified_json)
    assert verified["ok"] is False, "the failing verify result is recorded on the step"
    # the side effect was rolled back: no planner rows written
    assert db.query(DailyScheduleItem).filter_by(user_id=uid, date=info["date"]).count() == 0


def test_exam_progress_rereads_after_each_completion(db_session):
    """exam.progress re-reads completion from task rows after a prep task is completed."""
    db = db_session
    uid = _uid(db)
    params, info = _seed_exam(db, uid, 4)
    first = nl.start_workflow_run(db, uid, "exam_preparation", params)
    _drive_to_terminal(db, uid, int(first.id))
    report = _assert_completed_verified(db, int(first.id))
    first_progress = _step_result(_step_by_tool(db, int(first.id), "exam.progress"))
    first_materialize = _step_result(_step_by_tool(db, int(first.id), "exam.materialize_tasks"))
    assert first_progress["completed"] == 0 and first_progress["total"] == info["expected_days"]
    task_ids = list(first_materialize.get("task_ids") or [])
    assert task_ids and first_materialize.get("created") == len(task_ids)
    # complete one materialised exam-prep task, then re-run: progress re-reads it
    done_task = db.get(Task, int(task_ids[0]))
    assert done_task is not None
    done_task.status = "Completed"
    db.commit()
    second = nl.start_workflow_run(db, uid, "exam_preparation", params)
    final = _drive_to_terminal(db, uid, int(second.id))
    assert final.status == "completed"
    _assert_completed_verified(db, int(second.id))
    _assert_approval_compliance(db, int(second.id))
    second_progress = _step_result(_step_by_tool(db, int(second.id), "exam.progress"))
    second_materialize = _step_result(_step_by_tool(db, int(second.id), "exam.materialize_tasks"))
    assert second_progress["completed"] == 1
    assert second_progress["total"] == first_progress["total"]
    assert second_materialize.get("created") == 0, "materialize is idempotent per date; no duplicate tasks"
    assert report["mutating_steps"] >= 1


def test_second_brain_boundaries_no_edit_archive_replace_or_hard_delete_registered():
    names = set(registry.tool_names())
    assert "notes.delete" not in names
    for template_step in SECOND_BRAIN_RESEARCH.steps:
        assert template_step.tool in names
    forbidden = ("delete", "archive", "replace", "edit")
    for template in WORKFLOWS:
        for step in template.steps:
            low = step.tool.lower()
            assert not any(token in low for token in forbidden), (template.workflow_key, step.tool)
    # the registry never registers a hard-delete or archive/replace tool for agents
    for name in names:
        assert "delete" not in name and "archive" not in name and "editt" not in name
    # notes.create_summary creates a new note; notes.tag adds tags only (template composition)
    assert SECOND_BRAIN_RESEARCH.tool_names() == (
        "notes.search",
        "notes.explain",
        "notes.contributions",
        "notes.draft_summary",
        "notes.create_summary",
        "notes.suggest_links",
        "notes.tag",
    )
