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

from datetime import timedelta
from typing import Annotated

from pydantic import Field

from app.models import Task
from app.services import day_plan
from app.services.autonomy.tools import tasks as task_tools
from app.services.autonomy.tools.common import iso, local_today
from app.services.autonomy.workflows.base import (
    StepTemplate,
    WorkflowParams,
    WorkflowPlanError,
    WorkflowTemplate,
)
from app.services.kb.preferences import get_preferences

#: At most nine per-task reschedule steps fit the 12-step run limit after the
#: three planning steps (decision 8: MAX_STEPS=12 in P9-C runs.py).
MAX_RESCHEDULE_STEPS = 9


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

def _normalized_priority(value: str | None) -> str | None:
    """Priority tag on ``study_priority``'s existing High/Medium/Low scale."""
    cleaned = str(value or "").strip().capitalize()
    return cleaned if cleaned in ("High", "Medium", "Low") else None


def _rank_items(overdue: list[Task]) -> list[dict]:
    """Rank items built from the overdue tasks (same rows ``tasks.overdue`` returns)."""
    items: list[dict] = []
    for task in overdue[:50]:  # TasksOverdueInput default limit=50
        item: dict = {"key": f"task:{task.id}"}
        priority = _normalized_priority(task.priority_tag)
        if priority is not None:
            item["priority"] = priority
        if task.due_date is not None:
            item["due_date"] = iso(task.due_date)
        items.append(item)
    return items


def _planned_proposals(
    db, user_id: int, task_ids: list[int] | None, horizon_days: int
) -> list[dict]:
    """Mirror ``tasks.propose_reschedule``'s deterministic draft dates for planning.

    The run still executes ``tasks.propose_reschedule`` itself (its handler and
    verify are the source of truth); the planner needs the proposed dates up
    front to build the per-task L2 ``tasks.reschedule`` steps of the same fixed
    template. It reuses the P9-B adapter's pure helpers over the same services
    (``day_plan.busy_intervals``, preferences) so both computations agree.
    """
    today = local_today()
    if task_ids is not None:
        wanted = list(dict.fromkeys(task_ids))
        rows = db.query(Task).filter(Task.user_id == user_id, Task.id.in_(wanted)).all()
        by_id = {task.id: task for task in rows}
        missing = [tid for tid in wanted if tid not in by_id]
        if missing:
            raise WorkflowPlanError("task_not_found", f"task not found: {missing[0]}")
        tasks = [
            task
            for task in (by_id[tid] for tid in wanted)
            if (task.status or "").strip() not in task_tools.DONE_STATUSES
        ]
    else:
        tasks = task_tools._overdue_tasks(db, user_id, today)
    tasks.sort(
        key=lambda task: (
            task_tools._PRIORITY_RANK.get(task_tools._priority(task), 1),
            task.due_date or today,
            task.id,
        )
    )

    prefs = get_preferences(db, user_id)
    start_min = task_tools._hhmm(prefs.get("work_start"), 9 * 60)
    end_min = task_tools._hhmm(prefs.get("work_end"), 21 * 60)
    daily_cap = int(prefs.get("max_daily_study_minutes") or 240)
    days = [today + timedelta(days=offset) for offset in range(horizon_days)]
    slots_by_day: list[int] = []
    for day in days:
        busy = day_plan.busy_intervals(db, user_id, day)
        free = min(task_tools._free_minutes(busy, start_min, end_min), daily_cap)
        slots_by_day.append(free // task_tools.TASK_SLOT_MINUTES)

    proposals: list[dict] = []
    cursor = 0
    for task in tasks:
        while cursor < len(days) and slots_by_day[cursor] <= 0:
            cursor += 1
        if cursor >= len(days):
            break
        slots_by_day[cursor] -= 1
        proposals.append(
            {
                "task_id": task.id,
                "proposed_due_date": days[cursor].isoformat(),
            }
        )
    return proposals


def plan_steps(db, user_id: int, params: dict) -> list[dict]:
    """Compile Missed Task Recovery: planning reads + one L2 step per proposal.

    Assignment and exam deadlines are never touched: the only mutating tool in
    this template is ``tasks.reschedule``, which writes a user task's due date.
    """
    today = local_today()
    overdue = task_tools._overdue_tasks(db, user_id, today)
    task_ids = params.get("task_ids")
    horizon_days = int(params.get("horizon_days") or 7)
    proposals = _planned_proposals(db, user_id, task_ids, horizon_days)

    steps: list[dict] = [
        {"tool": "tasks.overdue", "inputs": {}},
        {"tool": "study.rank_topics", "inputs": {"items": _rank_items(overdue)}},
        {
            "tool": "tasks.propose_reschedule",
            "inputs": {"task_ids": task_ids, "horizon_days": horizon_days},
        },
    ]
    for proposal in proposals[:MAX_RESCHEDULE_STEPS]:
        steps.append(
            {
                "tool": "tasks.reschedule",
                "inputs": {
                    "task_id": int(proposal["task_id"]),
                    "due_date": proposal["proposed_due_date"],
                },
            }
        )
    return steps


__all__ = ["MISSED_TASK_RECOVERY", "MissedTaskRecoveryParams", "plan_steps"]
