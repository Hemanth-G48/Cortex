"""Phase 7 — Practice & Assessment router (Ideas 63–68).

- ``POST /api/kb/practice/generate|approve|reject|list`` — question bank (Idea 63)
- ``POST /api/kb/practice/session|answer`` — adaptive practice (Idea 67)
- ``POST /api/kb/practice/mistake-analysis`` — explain-my-mistake (Idea 68)
- ``/api/kb/mocks/...`` — mock tests & exam simulations (Idea 64)
- ``/api/kb/interview/...`` — interview prep (Idea 65)

Every endpoint is user-scoped and budget-capped.
"""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Response, UploadFile
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import MockTest, MockTestAttempt, PracticeQuestion, Topic, User
from app.services.kb import adaptive as adaptive_service
from app.services.kb import assessment as assessment_service
from app.services.kb import interview as interview_service
from app.services.kb import mistakes as mistakes_service
from app.services.kb import mocks as mocks_service
from app.services.kb import practice_review as review_service
from app.services.kb import question_import as import_service
from app.services.kb import questions as questions_service
from app.services.users import current_user

router = APIRouter(prefix="/api/kb", tags=["kb-practice"])


def _topic_or_404(db: Session, user_id: int, topic_id: int) -> Topic:
    topic = db.get(Topic, topic_id)
    if topic is None or topic.user_id != user_id:
        raise HTTPException(404, "Topic not found")
    return topic


# --------------------------------------------------------------------------- #
# Idea 63 — practice question bank
# --------------------------------------------------------------------------- #
class GenerateRequest(BaseModel):
    topic_id: int
    count: int | None = Field(default=None, ge=1, le=20)
    difficulty: str | None = Field(default=None, pattern="^[EMH]$")


class GenerateQuestionsRequest(GenerateRequest):
    question_types: list[Literal["choice", "short_answer", "fill_in_blank", "numeric"]] | None = Field(
        default=None, min_length=1, max_length=4
    )


@router.post("/practice/generate")
def generate_questions(
    body: GenerateQuestionsRequest,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    topic = _topic_or_404(db, current_user.id, body.topic_id)
    created, pipeline = questions_service.generate_for_topic_with_pipeline(
        db,
        current_user.id,
        topic,
        count=body.count,
        difficulty=body.difficulty,
        question_types=body.question_types,
    )
    db.commit()
    return {
        "items": [questions_service.question_dict(q, topic) for q in created],
        "generated": len(created),
        "deduped_skipped": True,
        "pipeline": pipeline,
    }


@router.get("/practice/questions")
def list_questions(
    topic_id: int | None = Query(default=None),
    status: str | None = Query(default=None),
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    rows = questions_service.list_questions(db, current_user.id, topic_id=topic_id, status=status)
    topic_names = {
        t.id: t.name
        for t in db.query(Topic).filter(Topic.user_id == current_user.id).all()
    }
    items = []
    for q in rows:
        d = questions_service.question_dict(q)
        d["topic_name"] = topic_names.get(q.topic_id)
        items.append(d)
    return {"items": items}


@router.post("/practice/{question_id}/approve")
def approve_question(
    question_id: int,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    row = questions_service.approve_question(db, current_user.id, question_id)
    topic = db.get(Topic, row.topic_id)
    db.commit()
    return {"ok": True, "question": questions_service.question_dict(row, topic)}


@router.post("/practice/{question_id}/reject")
def reject_question(
    question_id: int,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    row = questions_service.reject_question(db, current_user.id, question_id)
    db.commit()
    return {"ok": True, "question": questions_service.question_dict(row)}


# --------------------------------------------------------------------------- #
# Idea 67 — adaptive practice
# --------------------------------------------------------------------------- #
@router.post("/practice/session")
def practice_session(
    body: GenerateRequest,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    topic = _topic_or_404(db, current_user.id, body.topic_id)
    tier = adaptive_service.select_tier(db, current_user.id, body.topic_id)
    # GAP-05: a due mistake is served before the adaptive pick.
    selected = review_service.next_due_question(db, current_user.id, body.topic_id)
    source = "review" if selected else "adaptive"
    if selected is None:
        selected = adaptive_service.select_question(
            db, current_user.id, body.topic_id, tier["tier"]
        )
    question = questions_service.public_question_dict(selected, topic) if selected else None
    interaction_id = None
    if selected:
        interaction_id = assessment_service.open_interaction(
            db, current_user.id, selected, tier["tier"]
        ).id
    db.commit()
    return {"session": tier, "question": question, "interaction_id": interaction_id, "source": source}


class PracticeAnswerRequest(BaseModel):
    """A learner's answer to a served interaction. Grading happens on the server."""

    interaction_id: int = Field(gt=0)
    answer: str = Field(min_length=1, max_length=2000)
    idempotency_key: str | None = Field(default=None, min_length=1, max_length=64)


@router.post("/practice/answer")
def practice_answer(
    body: PracticeAnswerRequest,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    try:
        result = assessment_service.grade_interaction(
            db, current_user.id, body.interaction_id, body.answer, body.idempotency_key
        )
    except assessment_service.AssessmentRejected as exc:
        db.rollback()
        raise HTTPException(422, str(exc)) from exc
    except assessment_service.AssessmentUnavailable as exc:
        db.rollback()
        raise HTTPException(503, str(exc)) from exc
    db.commit()
    return result


# --------------------------------------------------------------------------- #
# GAP-05 — mistake queue and spaced review
# --------------------------------------------------------------------------- #
@router.get("/practice/review/queue")
def review_queue(
    topic_id: int | None = Query(default=None, gt=0),
    limit: int = Query(default=20, ge=1, le=50),
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    items = []
    for state, question in review_service.due_items(db, current_user.id, topic_id=topic_id, limit=limit):
        topic = db.get(Topic, question.topic_id)
        items.append({
            "question_id": question.id,
            "question": questions_service.public_question_dict(question, topic),
            "due_at": state.due_at.isoformat() if state.due_at else None,
            "interval_days": state.interval_days,
            "ease": state.ease,
            "lapses": state.lapses,
            "review_count": state.review_count,
        })
    return {"items": items, "count": len(items)}


class ReviewRequest(BaseModel):
    """Either a self-rating or a typed answer that can be checked deterministically, never both."""

    rating: Literal["again", "hard", "good", "easy"] | None = None
    answer: str | None = Field(default=None, min_length=1, max_length=2000)
    request_id: str = Field(min_length=1, max_length=64)

    @model_validator(mode="after")
    def _exactly_one_of_rating_or_answer(self):
        if (self.rating is None) == (self.answer is None):
            raise ValueError("Send exactly one of rating or answer.")
        return self


@router.post("/practice/review/{question_id}")
def review_question(
    question_id: int,
    body: ReviewRequest,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    question = db.get(PracticeQuestion, question_id)
    if question is None or question.user_id != current_user.id:
        raise HTTPException(404, "Question not found")
    rating = body.rating
    if rating is None:
        # Objective check only; open text is not graded here (no model call in the review path).
        verdict = assessment_service.objective_verdict(question, body.answer)
        if verdict is None:
            raise HTTPException(422, "Open answers are not checked here. Rate it yourself.")
        rating = "good" if verdict.correct else "again"
    try:
        result = review_service.apply_review(db, current_user.id, question_id, rating, body.request_id)
    except HTTPException:
        db.rollback()
        raise
    db.commit()
    return result


def _upload_rows(upload: UploadFile) -> list[dict]:
    data = upload.file.read(import_service.MAX_BYTES + 1)
    if len(data) > import_service.MAX_BYTES:
        raise HTTPException(413, "The file is larger than 2 MB.")
    try:
        return import_service.parse_import_file(upload.filename or "", data)
    except import_service.ImportFileError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("/practice/import/template")
def import_template(current_user: User = Depends(current_user)):
    return Response(
        content=import_service.TEMPLATE_CSV,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="cortex-practice-import-template.csv"'},
    )


@router.post("/practice/import/preview")
def import_preview(
    file: UploadFile = File(...),
    topic_id: int = Form(..., gt=0),
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    _topic_or_404(db, current_user.id, topic_id)
    return import_service.preview(db, current_user.id, _upload_rows(file))


@router.post("/practice/import/commit")
def import_commit(
    file: UploadFile = File(...),
    topic_id: int = Form(..., gt=0),
    client_request_id: str = Form(..., min_length=1, max_length=64),
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    topic = _topic_or_404(db, current_user.id, topic_id)
    rows = _upload_rows(file)
    try:
        result = import_service.commit(db, current_user.id, topic, rows, client_request_id, file.filename)
    except HTTPException:
        db.rollback()
        raise
    db.commit()
    return result


@router.get("/practice/review/analytics")
def review_analytics(
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    return review_service.analytics(db, current_user.id)


# --------------------------------------------------------------------------- #
# Idea 68 — mistake analysis
# --------------------------------------------------------------------------- #
class MistakeRequest(BaseModel):
    question_id: int
    student_answer: str = Field(min_length=1, max_length=4000)


@router.post("/practice/mistake-analysis")
def mistake_analysis(
    body: MistakeRequest,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    result = mistakes_service.analyze(db, current_user.id, body.question_id, body.student_answer)
    db.commit()
    return result


# --------------------------------------------------------------------------- #
# Idea 64 — mock tests
# --------------------------------------------------------------------------- #
class BuildPaperRequest(BaseModel):
    subject_id: int
    title: str | None = None
    question_count: int | None = Field(default=None, ge=3, le=50)
    duration_mins: int | None = Field(default=None, ge=5, le=240)


@router.post("/mocks/build")
def build_mock(
    body: BuildPaperRequest,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    mock = mocks_service.build_paper(
        db, current_user.id, body.subject_id,
        title=body.title, question_count=body.question_count, duration_mins=body.duration_mins,
    )
    db.commit()
    return {"mock": mocks_service.mock_dict(mock)}


@router.get("/mocks")
def list_mocks(
    status: str | None = Query(
        default=None,
        description="Filter by paper status (draft | active | completed). Omit for all.",
    ),
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    """List mock papers, optionally filtered server-side (audit defect #75).

    Each item also carries ``attempt_count`` so the UI does not have to fetch
    and filter every paper's attempt history to know whether it was attempted.
    """
    q = db.query(MockTest).filter(MockTest.user_id == current_user.id)
    if status:
        q = q.filter(MockTest.status == status)
    rows = q.order_by(MockTest.id.desc()).limit(50).all()

    counts = dict(
        db.query(MockTestAttempt.mock_test_id, func.count(MockTestAttempt.id))
        .filter(MockTestAttempt.user_id == current_user.id)
        .group_by(MockTestAttempt.mock_test_id)
        .all()
    )
    active_rows = (
        db.query(MockTestAttempt)
        .filter(
            MockTestAttempt.user_id == current_user.id,
            MockTestAttempt.finished_at.is_(None),
        )
        .order_by(MockTestAttempt.id.asc())
        .all()
    )
    active_by_mock = {a.mock_test_id: a for a in active_rows}
    items = []
    for m in rows:
        payload = mocks_service.mock_dict(m)
        payload["attempt_count"] = counts.get(m.id, 0)
        active = active_by_mock.get(m.id)
        payload["active_attempt"] = (
            mocks_service.attempt_dict(active, m) if active is not None else None
        )
        items.append(payload)
    return {"items": items}


@router.post("/mocks/{mock_id}/start")
def start_mock(
    mock_id: int,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    attempt = mocks_service.start_attempt(db, current_user.id, mock_id)
    db.commit()
    return {"attempt": mocks_service.attempt_dict(attempt)}


class SubmitRequest(BaseModel):
    answers: dict[int, str]


@router.post("/mocks/attempts/{attempt_id}/progress")
def save_mock_progress(
    attempt_id: int,
    body: SubmitRequest,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    """Persist in-progress answers so a reloaded runner can resume (M7)."""
    attempt = mocks_service.save_progress(db, current_user.id, attempt_id, body.answers)
    db.commit()
    return {"attempt": mocks_service.attempt_dict(attempt)}


@router.post("/mocks/attempts/{attempt_id}/submit")
def submit_mock(
    attempt_id: int,
    body: SubmitRequest,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    result = mocks_service.submit_attempt(db, current_user.id, attempt_id, body.answers)
    db.commit()
    return result


@router.get("/mocks/{mock_id}/attempts")
def mock_attempts(
    mock_id: int,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    rows = (
        db.query(MockTestAttempt)
        .filter(
            MockTestAttempt.user_id == current_user.id,
            MockTestAttempt.mock_test_id == mock_id,
        )
        .order_by(MockTestAttempt.id.desc())
        .all()
    )
    return {"items": [mocks_service.attempt_dict(a) for a in rows]}


# --------------------------------------------------------------------------- #
# Idea 65 — interview prep
# --------------------------------------------------------------------------- #
class InterviewStartRequest(BaseModel):
    skill: str = Field(min_length=1, max_length=200)
    level: str | None = Field(default=None, pattern="^(beginner|intermediate|advanced)$")


@router.post("/interview/start")
def interview_start(
    body: InterviewStartRequest,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    session = interview_service.start(db, current_user.id, body.skill, body.level)
    db.commit()
    return {"session": interview_service.session_dict(session)}


class InterviewAnswerRequest(BaseModel):
    index: int = Field(ge=0)
    answer: str = Field(min_length=1, max_length=6000)


@router.post("/interview/{session_id}/answer")
def interview_answer(
    session_id: int,
    body: InterviewAnswerRequest,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    result = interview_service.answer(db, current_user.id, session_id, body.index, body.answer)
    db.commit()
    return result


@router.post("/interview/{session_id}/finish")
def interview_finish(
    session_id: int,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    result = interview_service.finish(db, current_user.id, session_id)
    db.commit()
    return result
