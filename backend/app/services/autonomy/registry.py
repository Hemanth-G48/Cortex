"""Phase 9 P9-B tool registry (PHASE9 §2.1, §2.3, §2.7, §3.4, Gate 2/9; decisions 2, 11).

Explicit tool declarations in ONE list (``TOOLS``): name, Pydantic input schema
(extra keys forbidden), level L0-L3, side effects, idempotency-key function,
verify function, compensation function (+ explicit ``compensable`` flag), the
workflow compositions that may use the tool and the per-workflow maximum level.

Levels (PHASE9 §2.3):
* L0 read only; L1 prepare (draft/proposal data only); L2 approved execution
  after an explicit approval for that exact input; L3 pre-authorized, narrow,
  reversible, rule-configured, limited, audited.
* L3 is OFF by default for every workflow (decision 2: operator ceiling is 2
  and no automation rule enables L3). Only the two decision-2 candidates are
  ever L3: ``plan.regenerate_day`` (snapshot kept in the step result) and
  ``recommendations.dismiss`` (undismiss by compensation). Everything else is
  at most L2.
* Never at any level, so no entry here: permanent note deletion
  (kb_documents.py:140 hard delete, decision 11), changing an approved deadline
  or approved assignment, sharing/exporting, grades/finance, sending anything
  outside the machine, permission/rule changes, any write to users.prefs_json.

The handler functions (``tools.*.handle_*``) are NOT referenced here: they are
dispatched only from ``policy.py`` (AST choke-point test).
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date as DateType
from typing import Annotated, Any, Callable, Literal, Mapping

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.services.autonomy import audit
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
# Frozen workflow keys (PHASE9 §2.7) and the L3 candidate allow-list (decision 2)
# ---------------------------------------------------------------------------

WORKFLOW_KEYS: tuple[str, ...] = (
    "daily_startup",
    "missed_task_recovery",
    "adaptive_study_planning",
    "exam_preparation",
    "weekly_review",
    "second_brain_research",
)

L3_CANDIDATE_TOOLS: tuple[str, ...] = ("plan.regenerate_day", "recommendations.dismiss")

# Tool names an agent must never see at any level (PHASE9 §2.3 "never at any
# level").  Checked at import so a future edit cannot slip one in.
FORBIDDEN_TOOL_FRAGMENTS: tuple[str, ...] = (
    "delete",
    "share",
    "export",
    "grade",
    "finance",
    "settings",
    "permission",
    "prefs",
    "rule",
    "approv",
    "reject",
    "ceiling",
    "retry",
    "email",
    "send",
)

_NAME_RE = re.compile(r"^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$")


# ---------------------------------------------------------------------------
# Canonical input hashing and the declared idempotency-key function
# ---------------------------------------------------------------------------


def canonical_inputs(model: BaseModel) -> str:
    """Canonical JSON of validated inputs (stable key order, dates as ISO)."""
    return audit.canonical_json(model.model_dump(mode="json"))


def inputs_hash(model: BaseModel) -> str:
    """``sha256(canonical JSON of the validated inputs)`` — the approval binding."""
    return audit.sha256_hex(canonical_inputs(model))


def default_idempotency_key(ctx: Any, tool_name: str, inputs_hash_value: str) -> str | None:
    """``sha256(template_version_hash, run_id, ordinal, tool, inputs_hash)`` (§2.2).

    Returns None when the call has no run (ad-hoc L0/L1 reads outside a run):
    there is no ``workflow_steps`` row to look up or update.
    """
    run_id = getattr(ctx, "run_id", None)
    if run_id is None:
        return None
    material = [
        getattr(ctx, "template_version_hash", None) or "",
        int(run_id),
        int(getattr(ctx, "ordinal", 0) or 0),
        tool_name,
        inputs_hash_value,
    ]
    return audit.sha256_hex(audit.canonical_json(material))


# ---------------------------------------------------------------------------
# Declaration shape
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class ToolSpec:
    """One explicit tool declaration (see module docstring)."""

    name: str
    input_model: type[BaseModel]
    level: int
    side_effects: str
    idempotency_key: Callable[[Any, str, str], str | None]
    verify: Callable[..., dict]
    compensation: Callable[..., dict] | None
    compensable: bool
    workflows: tuple[str, ...] = ()
    max_level_by_workflow: Mapping[str, int] = field(default_factory=dict)

    def __post_init__(self) -> None:
        if not _NAME_RE.match(self.name):
            raise ValueError(f"invalid tool name: {self.name!r}")
        if not isinstance(self.level, int) or not 0 <= self.level <= 3:
            raise ValueError(f"tool {self.name}: level must be 0..3")
        if self.level >= 3 and self.name not in L3_CANDIDATE_TOOLS:
            raise ValueError(f"tool {self.name}: only decision-2 candidates may be L3")
        if self.level >= 2:
            if not ((self.compensation is not None and self.compensable) or self.compensable is False):
                raise ValueError(
                    f"tool {self.name}: L2+ needs a compensation function or explicit compensable=False"
                )
        elif self.compensation is not None and not self.compensable:
            raise ValueError(f"tool {self.name}: compensation declared but compensable=False")
        if self.compensable and self.compensation is None:
            raise ValueError(f"tool {self.name}: compensable=True requires a compensation function")
        if not callable(self.idempotency_key) or not callable(self.verify):
            raise ValueError(f"tool {self.name}: idempotency_key and verify must be callable")
        if not (isinstance(self.input_model, type) and issubclass(self.input_model, BaseModel)):
            raise ValueError(f"tool {self.name}: input_model must be a Pydantic BaseModel")
        for wf in self.workflows:
            if wf not in WORKFLOW_KEYS:
                raise ValueError(f"tool {self.name}: unknown workflow {wf!r}")
        for wf, cap in self.max_level_by_workflow.items():
            if wf not in self.workflows:
                raise ValueError(f"tool {self.name}: cap for workflow {wf!r} not in its workflows")
            if not 0 <= int(cap) <= self.level:
                raise ValueError(f"tool {self.name}: workflow cap {cap} exceeds declared level")

    def max_level_for_workflow(self, workflow_key: str | None) -> int:
        """Maximum declared level this tool may run at inside ``workflow_key``.

        A tool not listed for that workflow keeps its declared level; a listed
        workflow may lower it. Any cap below the declared level denies (never
        run a declared L2+ tool unapproved at L1).
        """
        if workflow_key is None:
            return int(self.level)
        return int(self.max_level_by_workflow.get(workflow_key, self.level))


# ---------------------------------------------------------------------------
# Input schemas (Pydantic, extra keys rejected -> a level/field can never be
# supplied in the inputs, Gate 2)
# ---------------------------------------------------------------------------


class ToolInput(BaseModel):
    model_config = ConfigDict(extra="forbid")


class EmptyInput(ToolInput):
    """No inputs."""


class ContextBundleInput(EmptyInput):
    pass


class RecommendationsListInput(ToolInput):
    limit: int = Field(default=5, ge=1, le=20)


class PlanDayInput(ToolInput):
    date: DateType | None = None


class TasksOverdueInput(ToolInput):
    limit: int = Field(default=50, ge=1, le=200)


class RankItem(ToolInput):
    key: str = Field(min_length=1, max_length=200)
    state: str | None = Field(default=None, max_length=40)
    confidence: float = Field(default=0.0, ge=0.0, le=1.0)
    blocks: int = Field(default=0, ge=0, le=1000)
    unmet: int = Field(default=0, ge=0, le=1000)
    exam_days: int | None = Field(default=None, ge=-3650, le=3650)
    review_priority: float = Field(default=0.0, ge=0.0, le=1.0)
    # Task-style importance: priority field + deadline, scored through study_priority.
    priority: Literal["High", "Medium", "Low"] | None = None
    due_date: DateType | None = None


class RankTopicsInput(ToolInput):
    items: list[RankItem] = Field(default_factory=list, max_length=50)


class ProposeRescheduleInput(ToolInput):
    task_ids: list[Annotated[int, Field(ge=1)]] | None = Field(default=None, max_length=50)
    horizon_days: int = Field(default=7, ge=1, le=14)


class RescheduleInput(ToolInput):
    task_id: int = Field(ge=1)
    due_date: DateType


class LearnerStatesInput(ToolInput):
    subject_id: int | None = Field(default=None, ge=1)


class RevisionQueueInput(ToolInput):
    on: DateType | None = None


class ProposeStudyInput(ToolInput):
    plan_id: int = Field(ge=1)
    mode: Literal["daily_hours", "modules_per_day", "time_slots", "hybrid", "ai_instruction"] = "daily_hours"
    daily_hours: float | None = Field(default=None, gt=0, le=24)
    modules_per_day: int | None = Field(default=None, ge=1, le=50)
    time_slots: list[Annotated[str, Field(min_length=1, max_length=20)]] | None = Field(default=None, max_length=10)
    instruction: str | None = Field(default=None, max_length=2000)


class AcceptStudyInput(ToolInput):
    plan_id: int = Field(ge=1)


class SubjectInput(ToolInput):
    subject_id: int = Field(ge=1)


class ExamPrepInput(ToolInput):
    subject_id: int = Field(ge=1)
    exam_id: int | None = Field(default=None, ge=1)


class WeeklyReviewInput(EmptyInput):
    pass


class AnalyticsSummaryInput(EmptyInput):
    pass


class WeeklyDraftNextInput(EmptyInput):
    pass


class NotesSearchInput(ToolInput):
    query: str = Field(min_length=1, max_length=300)
    limit: int = Field(default=10, ge=1, le=30)
    mode: Literal["keyword", "semantic", "hybrid"] = "keyword"


class NotesExplainInput(ToolInput):
    document_id: int = Field(ge=1)
    question: str | None = Field(default=None, max_length=500)


class NotesContributionsInput(ToolInput):
    document_id: int = Field(ge=1)


class NotesDraftSummaryInput(ToolInput):
    document_ids: list[Annotated[int, Field(ge=1)]] = Field(min_length=1, max_length=10)
    title: str | None = Field(default=None, max_length=200)


class NotesCreateSummaryInput(ToolInput):
    title: str = Field(min_length=1, max_length=200)
    content: str = Field(min_length=1, max_length=20000)
    source_document_ids: list[Annotated[int, Field(ge=1)]] = Field(default_factory=list, max_length=10)


class NotesSuggestLinksInput(ToolInput):
    document_id: int = Field(ge=1)
    limit: int = Field(default=5, ge=1, le=10)


class NotesTagInput(ToolInput):
    document_id: int = Field(ge=1)
    tags: list[Annotated[str, Field(min_length=1, max_length=60)]] = Field(min_length=1, max_length=10)

    @field_validator("tags")
    @classmethod
    def _clean_tags(cls, value: list[str]) -> list[str]:
        cleaned = [t.strip() for t in value]
        if any(not t for t in cleaned):
            raise ValueError("tag names must not be empty")
        return cleaned


class RegenerateDayInput(EmptyInput):
    pass


class RecommendationsDismissInput(ToolInput):
    item_id: str = Field(min_length=1, max_length=200)


# ---------------------------------------------------------------------------
# The ONE declaration list (26 frozen names from the P9-B brief + the two
# decision-2 L3 candidates, off by default)
# ---------------------------------------------------------------------------

TOOLS: tuple[ToolSpec, ...] = (
    # ---- L0 reads ---------------------------------------------------------
    ToolSpec(
        name="context.bundle",
        input_model=ContextBundleInput,
        level=0,
        side_effects="none: read-only context bundle (Phase 8 build_bundle)",
        idempotency_key=default_idempotency_key,
        verify=tools_context.verify_context_bundle,
        compensation=None,
        compensable=False,
        workflows=("daily_startup",),
        max_level_by_workflow={"daily_startup": 0},
    ),
    ToolSpec(
        name="recommendations.list",
        input_model=RecommendationsListInput,
        level=0,
        side_effects="none: read-only unified recommendation list (impression rows are the existing Phase 8 telemetry)",
        idempotency_key=default_idempotency_key,
        verify=tools_recommendations.verify_recommendations_list,
        compensation=None,
        compensable=False,
        workflows=("daily_startup",),
        max_level_by_workflow={"daily_startup": 0},
    ),
    ToolSpec(
        name="tasks.overdue",
        input_model=TasksOverdueInput,
        level=0,
        side_effects="none: read-only overdue task query",
        idempotency_key=default_idempotency_key,
        verify=tools_tasks.verify_tasks_overdue,
        compensation=None,
        compensable=False,
        workflows=("missed_task_recovery",),
        max_level_by_workflow={"missed_task_recovery": 0},
    ),
    ToolSpec(
        name="study.rank_topics",
        input_model=RankTopicsInput,
        level=0,
        side_effects="none: read-only study_priority.rank_topics scoring",
        idempotency_key=default_idempotency_key,
        verify=tools_study.verify_study_rank_topics,
        compensation=None,
        compensable=False,
        workflows=("missed_task_recovery", "adaptive_study_planning"),
        max_level_by_workflow={"missed_task_recovery": 0, "adaptive_study_planning": 0},
    ),
    ToolSpec(
        name="learner.states",
        input_model=LearnerStatesInput,
        level=0,
        side_effects="none: read-only learner_state facade",
        idempotency_key=default_idempotency_key,
        verify=tools_study.verify_learner_states,
        compensation=None,
        compensable=False,
        workflows=("adaptive_study_planning",),
        max_level_by_workflow={"adaptive_study_planning": 0},
    ),
    ToolSpec(
        name="revision.queue",
        input_model=RevisionQueueInput,
        level=0,
        side_effects="none: read-only revision queue",
        idempotency_key=default_idempotency_key,
        verify=tools_study.verify_revision_queue,
        compensation=None,
        compensable=False,
        workflows=("adaptive_study_planning",),
        max_level_by_workflow={"adaptive_study_planning": 0},
    ),
    ToolSpec(
        name="exam.readiness",
        input_model=SubjectInput,
        level=0,
        side_effects="none: read-only readiness buckets",
        idempotency_key=default_idempotency_key,
        verify=tools_study.verify_exam_readiness,
        compensation=None,
        compensable=False,
        workflows=("exam_preparation",),
        max_level_by_workflow={"exam_preparation": 0},
    ),
    ToolSpec(
        name="exam.progress",
        input_model=ExamPrepInput,
        level=0,
        side_effects="none: read-only completion and gaps from task rows and readiness",
        idempotency_key=default_idempotency_key,
        verify=tools_study.verify_exam_progress,
        compensation=None,
        compensable=False,
        workflows=("exam_preparation",),
        max_level_by_workflow={"exam_preparation": 0},
    ),
    ToolSpec(
        name="weekly.review",
        input_model=WeeklyReviewInput,
        level=0,
        side_effects="none: read-only weekly review payload",
        idempotency_key=default_idempotency_key,
        verify=tools_weekly.verify_weekly_review,
        compensation=None,
        compensable=False,
        workflows=("weekly_review",),
        max_level_by_workflow={"weekly_review": 0},
    ),
    ToolSpec(
        name="analytics.summary",
        input_model=AnalyticsSummaryInput,
        level=0,
        side_effects="none: read-only evidence-only learning analytics",
        idempotency_key=default_idempotency_key,
        verify=tools_weekly.verify_analytics_summary,
        compensation=None,
        compensable=False,
        workflows=("weekly_review",),
        max_level_by_workflow={"weekly_review": 0},
    ),
    ToolSpec(
        name="notes.search",
        input_model=NotesSearchInput,
        level=0,
        side_effects="none: read-only KbSearcher retrieval (ids/titles/snippets only)",
        idempotency_key=default_idempotency_key,
        verify=tools_notes.verify_notes_search,
        compensation=None,
        compensable=False,
        workflows=("second_brain_research",),
        max_level_by_workflow={"second_brain_research": 0},
    ),
    ToolSpec(
        name="notes.explain",
        input_model=NotesExplainInput,
        level=0,
        side_effects="none: read-only research.explain (its summary cache/ai_log rows are the existing service behaviour)",
        idempotency_key=default_idempotency_key,
        verify=tools_notes.verify_notes_explain,
        compensation=None,
        compensable=False,
        workflows=("second_brain_research",),
        max_level_by_workflow={"second_brain_research": 0},
    ),
    # ---- L1 prepare: draft / proposal data only ---------------------------
    ToolSpec(
        name="plan.propose_day",
        input_model=PlanDayInput,
        level=1,
        side_effects="proposal_state: stores plan_day(mode='propose') intel_state only; no schedule row",
        idempotency_key=default_idempotency_key,
        verify=tools_planning.verify_plan_propose_day,
        compensation=None,
        compensable=False,
        workflows=("daily_startup",),
        max_level_by_workflow={"daily_startup": 1},
    ),
    ToolSpec(
        name="tasks.propose_reschedule",
        input_model=ProposeRescheduleInput,
        level=1,
        side_effects="none: draft reschedule dates computed from busy_intervals; no task or deadline row changes",
        idempotency_key=default_idempotency_key,
        verify=tools_tasks.verify_tasks_propose_reschedule,
        compensation=None,
        compensable=False,
        workflows=("missed_task_recovery",),
        max_level_by_workflow={"missed_task_recovery": 1},
    ),
    ToolSpec(
        name="plan.propose_study",
        input_model=ProposeStudyInput,
        level=1,
        side_effects="proposal_state: roadmap_schedule proposal (schedule_json['proposed'] or intel_state draft); accepted schedule untouched",
        idempotency_key=default_idempotency_key,
        verify=tools_study.verify_plan_propose_study,
        compensation=None,
        compensable=False,
        workflows=("adaptive_study_planning",),
        max_level_by_workflow={"adaptive_study_planning": 1},
    ),
    ToolSpec(
        name="exam.prep_draft",
        input_model=ExamPrepInput,
        level=1,
        side_effects="none: plans.generate_exam_prep returns draft data only",
        idempotency_key=default_idempotency_key,
        verify=tools_study.verify_exam_prep_draft,
        compensation=None,
        compensable=False,
        workflows=("exam_preparation",),
        max_level_by_workflow={"exam_preparation": 1},
    ),
    ToolSpec(
        name="weekly.draft_next",
        input_model=WeeklyDraftNextInput,
        level=1,
        side_effects="none: next-week recommendations as draft text in the result; no row written",
        idempotency_key=default_idempotency_key,
        verify=tools_weekly.verify_weekly_draft_next,
        compensation=None,
        compensable=False,
        workflows=("weekly_review",),
        max_level_by_workflow={"weekly_review": 1},
    ),
    ToolSpec(
        name="notes.contributions",
        input_model=NotesContributionsInput,
        level=1,
        side_effects="draft_data: research.extract_contributions result only (budget-metered when a provider is available)",
        idempotency_key=default_idempotency_key,
        verify=tools_notes.verify_notes_contributions,
        compensation=None,
        compensable=False,
        workflows=("second_brain_research",),
        max_level_by_workflow={"second_brain_research": 1},
    ),
    ToolSpec(
        name="notes.draft_summary",
        input_model=NotesDraftSummaryInput,
        level=1,
        side_effects="none: deterministic summary draft text in the result; no note written",
        idempotency_key=default_idempotency_key,
        verify=tools_notes.verify_notes_draft_summary,
        compensation=None,
        compensable=False,
        workflows=("second_brain_research",),
        max_level_by_workflow={"second_brain_research": 1},
    ),
    ToolSpec(
        name="notes.suggest_links",
        input_model=NotesSuggestLinksInput,
        level=1,
        side_effects="none: read-only suggested connections (ids, titles, scores)",
        idempotency_key=default_idempotency_key,
        verify=tools_notes.verify_notes_suggest_links,
        compensation=None,
        compensable=False,
        workflows=("second_brain_research",),
        max_level_by_workflow={"second_brain_research": 1},
    ),
    # ---- L2 approved execution (compensation declared) --------------------
    ToolSpec(
        name="plan.apply_day",
        input_model=PlanDayInput,
        level=2,
        side_effects="planner_rows: replaces today's/day's unlocked undone planner rows; pre-state snapshot in the step result",
        idempotency_key=default_idempotency_key,
        verify=tools_planning.verify_plan_apply_day,
        compensation=tools_planning.compensate_plan_apply_day,
        compensable=True,
        workflows=("daily_startup",),
        max_level_by_workflow={"daily_startup": 2},
    ),
    ToolSpec(
        name="tasks.reschedule",
        input_model=RescheduleInput,
        level=2,
        side_effects="task_row: sets one user task's due_date; previous date in the step result",
        idempotency_key=default_idempotency_key,
        verify=tools_tasks.verify_tasks_reschedule,
        compensation=tools_tasks.compensate_tasks_reschedule,
        compensable=True,
        workflows=("missed_task_recovery",),
        max_level_by_workflow={"missed_task_recovery": 2},
    ),
    ToolSpec(
        name="plan.accept_study",
        input_model=AcceptStudyInput,
        level=2,
        side_effects="study_plan: applies the proposed roadmap schedule via roadmap_schedule.accept_proposal; previous schedule in the step result",
        idempotency_key=default_idempotency_key,
        verify=tools_study.verify_plan_accept_study,
        compensation=tools_study.compensate_plan_accept_study,
        compensable=True,
        workflows=("adaptive_study_planning",),
        max_level_by_workflow={"adaptive_study_planning": 2},
    ),
    ToolSpec(
        name="exam.materialize_tasks",
        input_model=ExamPrepInput,
        level=2,
        side_effects="task_rows: creates the exam-prep task rows via plans.materialize_exam_tasks; created ids in the step result",
        idempotency_key=default_idempotency_key,
        verify=tools_study.verify_exam_materialize_tasks,
        compensation=tools_study.compensate_exam_materialize_tasks,
        compensable=True,
        workflows=("exam_preparation",),
        max_level_by_workflow={"exam_preparation": 2},
    ),
    ToolSpec(
        name="notes.create_summary",
        input_model=NotesCreateSummaryInput,
        level=2,
        side_effects="note_row: creates ONE new KbDocument via the existing create path; never edits existing notes",
        idempotency_key=default_idempotency_key,
        verify=tools_notes.verify_notes_create_summary,
        compensation=tools_notes.compensate_notes_create_summary,
        compensable=True,
        workflows=("second_brain_research",),
        max_level_by_workflow={"second_brain_research": 2},
    ),
    ToolSpec(
        name="notes.tag",
        input_model=NotesTagInput,
        level=2,
        side_effects="note_tags: adds tags to one existing note only (no edits, no tag removal)",
        idempotency_key=default_idempotency_key,
        verify=tools_notes.verify_notes_tag,
        compensation=tools_notes.compensate_notes_tag,
        compensable=True,
        workflows=("second_brain_research",),
        max_level_by_workflow={"second_brain_research": 2},
    ),
    # ---- L3 candidates (decision 2; off by default: ceiling 2, rule disabled)
    ToolSpec(
        name="plan.regenerate_day",
        input_model=RegenerateDayInput,
        level=3,
        side_effects="planner_rows: regenerates today's unlocked undone planner rows only; pre-state snapshot in the step result",
        idempotency_key=default_idempotency_key,
        verify=tools_planning.verify_plan_regenerate_day,
        compensation=tools_planning.compensate_plan_regenerate_day,
        compensable=True,
    ),
    ToolSpec(
        name="recommendations.dismiss",
        input_model=RecommendationsDismissInput,
        level=3,
        side_effects="recommendation_state: hides one current recommendation (dismiss, undismissable)",
        idempotency_key=default_idempotency_key,
        verify=tools_recommendations.verify_recommendations_dismiss,
        compensation=tools_recommendations.compensate_recommendations_dismiss,
        compensable=True,
    ),
)


def _validate_registry(tools: tuple[ToolSpec, ...]) -> None:
    """Fail fast at import on a malformed declaration list."""
    seen: set[str] = set()
    for spec in tools:
        if not _NAME_RE.match(spec.name):
            raise ValueError(f"invalid tool name: {spec.name!r}")
        if spec.name in seen:
            raise ValueError(f"duplicate tool name: {spec.name!r}")
        seen.add(spec.name)
        if not isinstance(spec.level, int) or not 0 <= spec.level <= 3:
            raise ValueError(f"tool {spec.name}: level must be 0..3")
        if spec.level >= 3 and spec.name not in L3_CANDIDATE_TOOLS:
            raise ValueError(f"tool {spec.name}: only decision-2 candidates may be L3")
        if spec.level >= 2:
            if not ((spec.compensation is not None and spec.compensable) or spec.compensable is False):
                raise ValueError(
                    f"tool {spec.name}: L2+ needs a compensation function or explicit compensable=False"
                )
        elif spec.compensation is not None and not spec.compensable:
            raise ValueError(f"tool {spec.name}: compensation declared but compensable=False")
        if spec.compensable and spec.compensation is None:
            raise ValueError(f"tool {spec.name}: compensable=True requires a compensation function")
        if not callable(spec.idempotency_key) or not callable(spec.verify):
            raise ValueError(f"tool {spec.name}: idempotency_key and verify must be callable")
        for wf in spec.workflows:
            if wf not in WORKFLOW_KEYS:
                raise ValueError(f"tool {spec.name}: unknown workflow {wf!r}")
        for wf, cap in spec.max_level_by_workflow.items():
            if wf not in spec.workflows:
                raise ValueError(f"tool {spec.name}: cap for workflow {wf!r} not in its workflows")
            if not 0 <= int(cap) <= spec.level:
                raise ValueError(f"tool {spec.name}: workflow cap {cap} exceeds declared level")
        for fragment in FORBIDDEN_TOOL_FRAGMENTS:
            if fragment in spec.name:
                raise ValueError(f"tool {spec.name}: forbidden category {fragment!r} must never be registered")


_validate_registry(TOOLS)

TOOL_BY_NAME: dict[str, ToolSpec] = {spec.name: spec for spec in TOOLS}


def get(name: str) -> ToolSpec | None:
    """Registry lookup by tool name."""
    return TOOL_BY_NAME.get(name)


def tool_names() -> tuple[str, ...]:
    return tuple(spec.name for spec in TOOLS)


def l3_tool_names() -> tuple[str, ...]:
    return tuple(spec.name for spec in TOOLS if spec.level >= 3)


__all__ = [
    "FORBIDDEN_TOOL_FRAGMENTS",
    "L3_CANDIDATE_TOOLS",
    "TOOLS",
    "TOOL_BY_NAME",
    "ToolSpec",
    "WORKFLOW_KEYS",
    "canonical_inputs",
    "default_idempotency_key",
    "get",
    "inputs_hash",
    "l3_tool_names",
    "tool_names",
]
