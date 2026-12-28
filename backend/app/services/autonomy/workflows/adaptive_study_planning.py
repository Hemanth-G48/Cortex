"""Workflow 3 -- Adaptive Study Planning (PHASE9 §2.7, §5.1 decision 1).

Fixed template: ``learner.states`` (L0, ``learner_state.user_states``) ->
``study.rank_topics`` (L0, ``study_priority.rank_topics``) ->
``revision.queue`` (L0) -> ``plan.propose_study`` (L1, a
``roadmap_schedule`` proposal or intel-state draft) -> approval ->
``plan.accept_study`` (L2, the existing ``roadmap_schedule.accept_proposal``).

Re-plan trigger: the ``assessment_completed`` event (draft only, L1; never
applies by itself).

Schema-fit note for the report: the frozen P9-B ``plan.propose_study`` /
``plan.accept_study`` schemas take an existing ``plan_id`` (ProposeStudyInput /
AcceptStudyInput) and have no horizon field, while §2.7 inputs this workflow by
subject and horizon. ``horizon_days`` is therefore carried as a workflow
parameter (None = the existing plan's own horizon) and ``plan_id`` is resolved
by the run planner (P9-E part 2) when omitted; a missing/historical subject
plan fails the plan steps clearly rather than inventing one.
"""

from __future__ import annotations

from typing import Literal

from pydantic import Field

from app.services.autonomy.workflows.base import (
    StepTemplate,
    WorkflowParams,
    WorkflowTemplate,
)


class AdaptiveStudyPlanningParams(WorkflowParams):
    """Typed inputs for Adaptive Study Planning: subject or all, horizon in days."""

    subject_id: int | None = Field(
        default=None,
        ge=1,
        description="Curriculum subject id; None = all subjects.",
    )
    horizon_days: int | None = Field(
        default=None,
        ge=1,
        le=365,
        description=(
            "Planning horizon in days; None = the existing plan's own schedule horizon."
        ),
    )
    plan_id: int | None = Field(
        default=None,
        ge=1,
        description=(
            "Existing LearningPlan id for plan.propose_study / plan.accept_study "
            "(the frozen P9-B schema requires an existing plan)."
        ),
    )
    mode: Literal[
        "daily_hours", "modules_per_day", "time_slots", "hybrid", "ai_instruction"
    ] = Field(
        default="daily_hours",
        description="Schedule build mode forwarded to plan.propose_study.",
    )
    daily_hours: float | None = Field(
        default=None,
        gt=0,
        le=24,
        description=(
            "Daily study hours when mode='daily_hours' (forwarded to plan.propose_study)."
        ),
    )


ADAPTIVE_STUDY_PLANNING = WorkflowTemplate(
    workflow_key="adaptive_study_planning",
    title="Adaptive Study Planning",
    summary=(
        "Learner progress, weak topics and upcoming exams -> adaptive revision and "
        "study schedule, updated on verified progress."
    ),
    params_model=AdaptiveStudyPlanningParams,
    steps=(
        StepTemplate(
            step_key="learner_states",
            tool="learner.states",
            purpose="Read the learner state facade (learner_state.user_states).",
            input_expectation='{"subject_id": params.subject_id} -- None = all subjects.',
            verify_expectation=(
                "topic_count matches the owner's Topic rows for the subject filter."
            ),
        ),
        StepTemplate(
            step_key="rank_topics",
            tool="study.rank_topics",
            purpose="Rank study topics through study_priority.rank_topics.",
            input_expectation=(
                "items built from learner.states rows: key=str(topic_id) with state, "
                "confidence, blocks, unmet and review_priority when present."
            ),
            verify_expectation=(
                "Non-increasing ranked scores with a reason for every input item."
            ),
        ),
        StepTemplate(
            step_key="revision_queue",
            tool="revision.queue",
            purpose="Read the capped revision queue for today.",
            input_expectation="{} (RevisionQueueInput; on defaults to the owner's today).",
            verify_expectation=(
                "Due/upcoming counts and cap match a fresh read of the revision queue."
            ),
        ),
        StepTemplate(
            step_key="propose_study",
            tool="plan.propose_study",
            purpose=(
                "Draft a study schedule proposal via roadmap_schedule (proposal stored "
                "or intel-state draft); the accepted schedule is untouched."
            ),
            input_expectation=(
                '{"plan_id": params.plan_id, "mode": params.mode, '
                '"daily_hours": params.daily_hours} -- draft/proposal data only.'
            ),
            verify_expectation=(
                "The proposal is present (roadmap proposal marker or intel-state draft) "
                "and the stored schedule is unchanged."
            ),
        ),
        StepTemplate(
            step_key="accept_study",
            tool="plan.accept_study",
            purpose=(
                "Apply the approved study schedule via the existing "
                "roadmap_schedule.accept_proposal."
            ),
            input_expectation='{"plan_id": params.plan_id} -- only after approval.',
            verify_expectation=(
                "The stored schedule equals the accepted proposal and the proposed "
                "marker / intel proposal is cleared."
            ),
        ),
    ),
    outputs=(
        "learner_states",
        "ranked_topics",
        "revision_queue",
        "schedule_proposal",
        "accepted_schedule",
    ),
    verify_expectation=(
        "The stored schedule equals the accepted proposal; the proposed marker and "
        "intel proposal are cleared."
    ),
    default_auto_level=1,
    replan_events=("assessment_completed",),
    invariants=(
        "assessment_completed re-plan is draft only (L1) and never applies a schedule by itself",
        "plan.accept_study (L2) runs only after explicit approval for the exact plan input",
    ),
    notes=(
        "Re-plan trigger: assessment_completed event -> draft only, L1, never applies by "
        "itself. horizon_days is a workflow-level horizon; the frozen P9-B plan.propose_study "
        "schema takes plan_id/mode/daily_hours and no horizon field (contract note in the "
        "P9-E part 1 report)."
    ),
)

__all__ = ["ADAPTIVE_STUDY_PLANNING", "AdaptiveStudyPlanningParams"]
