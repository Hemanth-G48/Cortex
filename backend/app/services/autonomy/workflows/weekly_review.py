"""Workflow 5 -- Weekly Review (PHASE9 §2.7, §5.1 decision 1).

Fixed template: ``weekly.review`` (L0, ``weekly_review.weekly_review``) ->
``analytics.summary`` (L0, ``learning_analytics.analytics_for_user``) ->
``weekly.draft_next`` (L1, next-week recommendations as draft text).

Confirmation goes through the existing goals/confirm route
(``/api/kb/weekly-review/goals/confirm``), which is not a tool.

Input is the week (default current). The frozen P9-B weekly tools all take
``EmptyInput`` and read the current week only, so the typed ``week`` parameter
accepts only a date in the current week (or None); a historical week is
rejected explicitly rather than silently answered with the current week's data
(contract note in the P9-E part 1 report).
"""

from __future__ import annotations

from datetime import date as DateType

from pydantic import Field, field_validator

from app.services.autonomy.workflows.base import (
    StepTemplate,
    WorkflowParams,
    WorkflowTemplate,
)
from app.services.kb.reflections import week_start


class WeeklyReviewParams(WorkflowParams):
    """Typed inputs for Weekly Review: the week (default current)."""

    week: DateType | None = Field(
        default=None,
        description=(
            "Any day in the target week; None = current week. The frozen weekly.* "
            "tools take EmptyInput and read the current week only."
        ),
    )

    @field_validator("week")
    @classmethod
    def _current_week_only(cls, value: DateType | None) -> DateType | None:
        if value is None:
            return None
        if week_start(value) != week_start():
            raise ValueError(
                "the frozen weekly.* tools read the current week only; omit week or "
                "pass a date in the current week"
            )
        return value


WEEKLY_REVIEW = WorkflowTemplate(
    workflow_key="weekly_review",
    title="Weekly Review",
    summary=(
        "Completed and unfinished work, academic progress, bottlenecks and "
        "next-week recommendations."
    ),
    params_model=WeeklyReviewParams,
    steps=(
        StepTemplate(
            step_key="weekly_review",
            tool="weekly.review",
            purpose="Assemble the weekly review payload via weekly_review.weekly_review (no writes).",
            input_expectation="{} (WeeklyReviewInput; current week).",
            verify_expectation=(
                "week bounds and activity are present and derived_goals is in the payload."
            ),
        ),
        StepTemplate(
            step_key="analytics_summary",
            tool="analytics.summary",
            purpose=(
                "Read evidence-only learning analytics via "
                "learning_analytics.analytics_for_user."
            ),
            input_expectation="{} (AnalyticsSummaryInput).",
            verify_expectation=(
                "Metrics are well-formed: each carries a definition and a value."
            ),
        ),
        StepTemplate(
            step_key="draft_next",
            tool="weekly.draft_next",
            purpose=(
                "Next-week recommendations as draft text only (no row written; "
                "confirmation is the existing goals/confirm route)."
            ),
            input_expectation="{} (WeeklyDraftNextInput): deterministic draft text in the result.",
            verify_expectation="Draft text is non-empty and text_only is true.",
        ),
    ),
    outputs=("weekly_review", "analytics_summary", "next_week_draft"),
    verify_expectation=(
        "Weekly review has week bounds and activity; analytics metrics are well-formed; "
        "draft text is non-empty and text_only."
    ),
    default_auto_level=1,
    confirmation_route="/api/kb/weekly-review/goals/confirm",
    invariants=(
        "confirmation goes through the existing goals/confirm route, which is not a tool",
        "no L2 steps: weekly.draft_next writes draft text only",
    ),
    notes=(
        "week defaults to the current week; the frozen weekly.review / analytics.summary / "
        "weekly.draft_next tools take EmptyInput and cannot select a historical week "
        "(contract note in the P9-E part 1 report)."
    ),
)

def plan_steps(db, user_id: int, params: dict) -> list[dict]:
    """Compile the Weekly Review template; all three tools take ``EmptyInput``.

    The ``week`` parameter is validated by ``WeeklyReviewParams`` (current week
    only). Confirmation stays the existing goals/confirm route, never a tool.
    """
    return [
        {"tool": "weekly.review", "inputs": {}},
        {"tool": "analytics.summary", "inputs": {}},
        {"tool": "weekly.draft_next", "inputs": {}},
    ]


__all__ = ["WEEKLY_REVIEW", "WeeklyReviewParams", "plan_steps"]
