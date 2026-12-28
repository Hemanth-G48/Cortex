"""Catalog of the six fixed Phase 9 workflow templates (PHASE9 §2.7, §3.1 P9-E).

One file per workflow: ``daily_startup.py``, ``missed_task_recovery.py``,
``adaptive_study_planning.py``, ``exam_preparation.py``, ``weekly_review.py``
and ``second_brain_research.py``. The catalog order matches the frozen
``registry.WORKFLOW_KEYS`` so the template keys and the deterministic NL
intent table share one closed enum.
"""

from __future__ import annotations

from app.services.autonomy import registry
from app.services.autonomy.workflows.adaptive_study_planning import (
    ADAPTIVE_STUDY_PLANNING,
    AdaptiveStudyPlanningParams,
)
from app.services.autonomy.workflows.base import (
    StepTemplate,
    WorkflowParams,
    WorkflowTemplate,
)
from app.services.autonomy.workflows.daily_startup import (
    DAILY_STARTUP,
    DailyStartupParams,
)
from app.services.autonomy.workflows.exam_preparation import (
    EXAM_PREPARATION,
    ExamPreparationParams,
)
from app.services.autonomy.workflows.missed_task_recovery import (
    MISSED_TASK_RECOVERY,
    MissedTaskRecoveryParams,
)
from app.services.autonomy.workflows.second_brain_research import (
    SECOND_BRAIN_RESEARCH,
    SecondBrainResearchParams,
)
from app.services.autonomy.workflows.weekly_review import (
    WEEKLY_REVIEW,
    WeeklyReviewParams,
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


__all__ = [
    "ADAPTIVE_STUDY_PLANNING",
    "AdaptiveStudyPlanningParams",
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
    "WorkflowTemplate",
    "get_workflow",
    "workflow_keys",
]
