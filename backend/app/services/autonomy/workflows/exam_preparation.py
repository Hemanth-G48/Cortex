"""Workflow 4 -- Examination Preparation (PHASE9 §2.7, §5.1 decision 1).

Fixed template: ``exam.readiness`` (L0, ``readiness_for_subject``) ->
``exam.prep_draft`` (L1, ``plans.generate_exam_prep``) -> approval ->
``exam.materialize_tasks`` (L2, ``plans.materialize_exam_tasks``, creates task
rows) -> ``exam.progress`` (L0; completion and gaps, re-read after each
completion).

Input is the exam id. The frozen P9-B exam tools take ``subject_id`` (required)
plus optional ``exam_id``; the workflow resolves ``subject_id`` from the exam
through the existing link ``Exam.course_id -> Course.curriculum_subject_id``
(the same resolver ``forecast.next_exam`` uses). When both are omitted the run
planner falls back to the owner's nearest upcoming exam (``forecast.next_exam``).
"""

from __future__ import annotations

from pydantic import Field

from app.models import Course, Exam
from app.services.autonomy.workflows.base import (
    StepTemplate,
    WorkflowParams,
    WorkflowPlanError,
    WorkflowTemplate,
)
from app.services.kb.day_window import local_today


class ExamPreparationParams(WorkflowParams):
    """Typed inputs for Examination Preparation: the exam id."""

    exam_id: int | None = Field(
        default=None,
        ge=1,
        description=(
            "Exams row id; the subject is resolved via Exam.course_id -> "
            "Course.curriculum_subject_id."
        ),
    )
    subject_id: int | None = Field(
        default=None,
        ge=1,
        description=(
            "Curriculum subject id; resolved from exam_id when omitted and required "
            "by the frozen exam tools."
        ),
    )


EXAM_PREPARATION = WorkflowTemplate(
    workflow_key="exam_preparation",
    title="Examination Preparation",
    summary=(
        "Subjects, topics, study time and roadmap -> exam prep draft, materialised "
        "exam-prep tasks and completion/gap tracking."
    ),
    params_model=ExamPreparationParams,
    steps=(
        StepTemplate(
            step_key="exam_readiness",
            tool="exam.readiness",
            purpose="Read exam readiness buckets via exam_readiness.readiness_for_subject.",
            input_expectation=(
                '{"subject_id": resolved subject} -- subject_id comes from '
                "params.subject_id or Exam.course_id -> Course.curriculum_subject_id; "
                "when both params are empty the planner uses the next upcoming exam."
            ),
            verify_expectation=(
                "subject_id and topic_count match the owner's Topic rows for the subject."
            ),
        ),
        StepTemplate(
            step_key="exam_prep_draft",
            tool="exam.prep_draft",
            purpose="Build the exam prep draft via plans.generate_exam_prep (draft data only).",
            input_expectation='{"subject_id": resolved subject, "exam_id": params.exam_id}.',
            verify_expectation=(
                "exam_date parses as a date and every daily_task entry is well formed."
            ),
        ),
        StepTemplate(
            step_key="exam_materialize_tasks",
            tool="exam.materialize_tasks",
            purpose=(
                "Create the exam-prep task rows via plans.materialize_exam_tasks after "
                "explicit approval (L2)."
            ),
            input_expectation='{"subject_id": resolved subject, "exam_id": params.exam_id}.',
            verify_expectation=(
                "Exam-prep task pairs are present for every prep day and the present "
                "count matches daily_tasks."
            ),
        ),
        StepTemplate(
            step_key="exam_progress",
            tool="exam.progress",
            purpose=(
                "Read completion and gaps; re-read after each completion via task rows "
                "and readiness."
            ),
            input_expectation='{"subject_id": resolved subject, "exam_id": params.exam_id}.',
            verify_expectation=(
                "Completed count and total match the task rows; gaps come from the "
                "readiness buckets."
            ),
        ),
    ),
    outputs=("readiness", "prep_draft", "created_task_ids", "progress", "gaps"),
    verify_expectation=(
        "Exam-prep task rows exist for every prep day; progress re-read matches the task "
        "rows and gaps."
    ),
    default_auto_level=1,
    invariants=(
        "exam.materialize_tasks (L2) creates task rows only after explicit approval",
        "exam.progress re-reads completion and gaps; no success without a read-back",
    ),
    notes=(
        "The frozen P9-B ExamPrepInput requires subject_id and accepts optional exam_id; "
        "the workflow input is the exam id and resolves the subject through the existing "
        "Exam.course_id -> Course.curriculum_subject_id link."
    ),
)

def _resolve_subject_and_exam(db, user_id: int, params: dict) -> tuple[int, int | None]:
    """Resolve the frozen exam tools' required ``subject_id`` (+ ``exam_id``).

    Order: explicit ``subject_id`` wins; otherwise ``exam_id`` resolves through
    ``Exam.course_id -> Course.curriculum_subject_id`` (the same link
    ``forecast.next_exam`` uses); when both params are omitted the owner's
    nearest upcoming exam is selected. A missing link fails the plan clearly
    instead of inventing a subject.
    """
    exam_id = params.get("exam_id")
    explicit_subject = params.get("subject_id")

    if exam_id is not None:
        row = (
            db.query(Exam, Course)
            .join(Course, Course.id == Exam.course_id)
            .filter(Exam.id == exam_id, Course.user_id == user_id)
            .first()
        )
        if row is None:
            raise WorkflowPlanError("exam_not_found", f"exam {exam_id} was not found for the owner")
        exam, course = row
        subject_id = explicit_subject if explicit_subject is not None else course.curriculum_subject_id
        if subject_id is None:
            raise WorkflowPlanError(
                "exam_subject_unresolved",
                f"exam {exam_id} has no linked curriculum subject; pass subject_id",
            )
        return int(subject_id), int(exam.id)

    if explicit_subject is not None:
        return int(explicit_subject), None

    row = (
        db.query(Exam, Course)
        .join(Course, Course.id == Exam.course_id)
        .filter(Course.user_id == user_id, Exam.date >= local_today())
        .order_by(Exam.date.asc(), Exam.id.asc())
        .first()
    )
    if row is None:
        raise WorkflowPlanError(
            "exam_not_found", "no upcoming exam; pass exam_id or subject_id"
        )
    exam, course = row
    if course.curriculum_subject_id is None:
        raise WorkflowPlanError(
            "exam_subject_unresolved",
            f"next exam {exam.id} has no linked curriculum subject; pass subject_id",
        )
    return int(course.curriculum_subject_id), int(exam.id)


def plan_steps(db, user_id: int, params: dict) -> list[dict]:
    """Compile Examination Preparation with the exam's subject resolved."""
    subject_id, exam_id = _resolve_subject_and_exam(db, user_id, params)
    exam_inputs = {"subject_id": subject_id, "exam_id": exam_id}
    return [
        {"tool": "exam.readiness", "inputs": {"subject_id": subject_id}},
        {"tool": "exam.prep_draft", "inputs": dict(exam_inputs)},
        {"tool": "exam.materialize_tasks", "inputs": dict(exam_inputs)},
        {"tool": "exam.progress", "inputs": dict(exam_inputs)},
    ]


__all__ = ["EXAM_PREPARATION", "ExamPreparationParams", "plan_steps"]
