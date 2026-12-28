"""Workflow 1 -- Daily Startup (PHASE9 §2.7, §5.1 decision 1).

Fixed template: ``context.bundle`` (L0) -> ``recommendations.list`` (L0) ->
``plan.propose_day`` (L1, ``plan_day(mode="propose")``) -> user approves ->
``plan.apply_day`` (L2, ``plan_day(mode="apply")``; only unlocked undone
planner rows change -- ``day_plan._replaceable`` skips locked rows).

Output: proposal, conflicts from ``plan_feasibility`` (the proposal's
``feasibility`` object), rows written. Verify: planner rows for the date match
the approved proposal.
"""

from __future__ import annotations

from datetime import date as DateType

from pydantic import Field

from app.services.autonomy.workflows.base import (
    StepTemplate,
    WorkflowParams,
    WorkflowTemplate,
)


class DailyStartupParams(WorkflowParams):
    """Typed inputs for Daily Startup: the day (default today, Asia/Calcutta)."""

    date: DateType | None = Field(
        default=None,
        description=(
            "Owner-local calendar day (ISO date) in the app's owner zone "
            "(Asia/Calcutta); None = today."
        ),
    )


DAILY_STARTUP = WorkflowTemplate(
    workflow_key="daily_startup",
    title="Daily Startup",
    summary=(
        "Today's schedule, deadlines, unfinished tasks and priorities -> "
        "recommended daily plan."
    ),
    params_model=DailyStartupParams,
    steps=(
        StepTemplate(
            step_key="context",
            tool="context.bundle",
            purpose=(
                "Load the Phase 8 context bundle for the owner with provenance, "
                "freshness and per-section status."
            ),
            input_expectation="No inputs (empty object: ContextBundleInput).",
            verify_expectation=(
                "The bundle carries its sources sections and an active_subject key; "
                "unavailable sections keep their status."
            ),
        ),
        StepTemplate(
            step_key="recommendations",
            tool="recommendations.list",
            purpose="Read the unified recommendation list (dismissals and caps applied).",
            input_expectation=(
                "No user inputs; tool default limit (RecommendationsListInput limit=5)."
            ),
            verify_expectation=(
                "List items have ids, total equals the item count and stays within the limit."
            ),
        ),
        StepTemplate(
            step_key="propose_day",
            tool="plan.propose_day",
            purpose=(
                "Propose the day's plan via plan_day(mode='propose'); writes no "
                "schedule row."
            ),
            input_expectation='{"date": params.date} -- None resolves to the owner-local today.',
            verify_expectation=(
                "An intel-state proposal for the date exists with status proposed and "
                "the proposal's block count."
            ),
        ),
        StepTemplate(
            step_key="apply_day",
            tool="plan.apply_day",
            purpose=(
                "Apply the approved proposal via plan_day(mode='apply'); only unlocked, "
                "undone planner rows change."
            ),
            input_expectation=(
                '{"date": params.date} -- the approved proposal\'s stored inputs are '
                "what run."
            ),
            verify_expectation=(
                "Planner rows for the date match the approved proposal; locked and done "
                "rows are untouched."
            ),
        ),
    ),
    outputs=("proposal", "conflicts", "rows_written"),
    verify_expectation=(
        "Planner rows for the date match the approved proposal; only unlocked undone "
        "rows change."
    ),
    default_auto_level=1,
    invariants=(
        "locked planner rows and done rows are never changed (day_plan._replaceable skips locked rows)",
        "plan.apply_day (L2) runs only after explicit approval for the exact inputs",
    ),
    notes=(
        "Conflicts come from plan_feasibility through the proposal's feasibility object; "
        "rows_written comes from plan.apply_day's scheduled rows."
    ),
)

def plan_steps(db, user_id: int, params: dict) -> list[dict]:
    """Compile the Daily Startup template with the requested day filled in.

    ``plan.propose_day`` and ``plan.apply_day`` share the same ``date`` input
    (None resolves to the owner-local today inside the tool), so the approved
    proposal's stored inputs are exactly what ``plan.apply_day`` runs (A-3).
    """
    day = params.get("date")
    return [
        {"tool": "context.bundle", "inputs": {}},
        {"tool": "recommendations.list", "inputs": {}},
        {"tool": "plan.propose_day", "inputs": {"date": day}},
        {"tool": "plan.apply_day", "inputs": {"date": day}},
    ]


__all__ = ["DAILY_STARTUP", "DailyStartupParams", "plan_steps"]
