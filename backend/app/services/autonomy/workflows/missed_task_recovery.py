"""Workflow 2 -- Missed Task Recovery (PHASE9 §2.7, §5.1 decision 1).

Fixed template: ``tasks.overdue`` (L0) -> importance from the priority field
and deadline (``study.rank_topics`` L0, ``study_priority``) ->
``tasks.propose_reschedule`` (L1, draft dates in free time from
``busy_intervals``) -> per-task approval -> ``tasks.reschedule`` (L2).

Assignment and exam deadlines are NEVER changed; the workflow only proposes a
plan around them and marks the conflict (``proposals[].deadline_conflict``).
Verify: task due dates equal the approved dates.
"""

from __future__ import annotations

from typing import Annotated

from pydantic import Field

from app.services.autonomy.workflows.base import (
    StepTemplate,
    WorkflowParams,
    WorkflowTemplate,
)


class MissedTaskRecoveryParams(WorkflowParams):
    """Typed inputs for Missed Task Recovery: none, or specific task ids."""

    task_ids: list[Annotated[int, Field(ge=1)]] | None = Field(
        default=None,
        max_length=50,
        description=(
            "Specific user task ids to consider; None = every overdue, undone task."
        ),
    )
    horizon_days: int = Field(
        default=7,
        ge=1,
        le=14,
        description=(
            "Days ahead within which draft due dates are proposed "
            "(tasks.propose_reschedule schema bound 1..14)."
        ),
    )


MISSED_TASK_RECOVERY = WorkflowTemplate(
    workflow_key="missed_task_recovery",
    title="Missed Task Recovery",
    summary=(
        "Identify overdue tasks, score their importance from priority and deadline, "
        "and propose revised scheduling without touching approved deadlines."
    ),
    params_model=MissedTaskRecoveryParams,
    steps=(
        StepTemplate(
            step_key="overdue",
            tool="tasks.overdue",
            purpose="List tasks past due and not done, oldest first.",
            input_expectation=(
                "No user inputs; tool default limit (TasksOverdueInput limit=50)."
            ),
            verify_expectation=(
                "Read-back overdue total and item count equal the handler result for today."
            ),
        ),
        StepTemplate(
            step_key="rank_importance",
            tool="study.rank_topics",
            purpose=(
                "Score overdue tasks for importance from the priority field and the "
                "deadline via study_priority."
            ),
            input_expectation=(
                'items built from tasks.overdue: {"key": "task:<task_id>", '
                '"priority": priority_tag, "due_date": due_date}.'
            ),
            verify_expectation=(
                "Ranked items have numeric scores and reasons, non-increasing, one per "
                "input item."
            ),
        ),
        StepTemplate(
            step_key="propose_reschedule",
            tool="tasks.propose_reschedule",
            purpose=(
                "Draft reschedule dates in free time from busy_intervals; assignment "
                "and exam deadlines are only marked as conflicts, never changed."
            ),
            input_expectation=(
                '{"task_ids": params.task_ids, "horizon_days": params.horizon_days}.'
            ),
            verify_expectation=(
                "Every proposed date lies within the horizon; proposals carry "
                "deadline_conflict for days with assignment or exam deadlines."
            ),
        ),
        StepTemplate(
            step_key="reschedule",
            tool="tasks.reschedule",
            purpose=(
                "Set each approved task's due date after its own approval (per-task "
                "approval, L2)."
            ),
            input_expectation=(
                '{"task_id": proposal.task_id, "due_date": proposal.proposed_due_date} '
                "for each approved proposal: one invocation and one approval per task."
            ),
            verify_expectation="The task's due_date equals the approved date.",
            per_item=True,
        ),
    ),
    outputs=(
        "ranked_tasks",
        "proposals",
        "unscheduled",
        "deadline_conflicts",
        "rescheduled_task_ids",
    ),
    verify_expectation=(
        "Task due dates equal the approved dates; assignment and exam deadlines are "
        "never changed."
    ),
    default_auto_level=1,
    invariants=(
        "assignment and exam deadlines are never changed; the workflow only proposes around them and marks the conflict",
        "tasks.reschedule (L2) runs with per-task approval for each exact task/date input",
    ),
    notes=(
        "Draft dates come from free time (day_plan.busy_intervals); "
        "proposals[].deadline_conflict marks a day that already carries an assignment "
        "or exam deadline. unscheduled lists tasks with no free 30-minute slot."
    ),
)

__all__ = ["MISSED_TASK_RECOVERY", "MissedTaskRecoveryParams"]
