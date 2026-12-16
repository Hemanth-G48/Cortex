"""Quiz generation, attempts, and analytics router."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, model_validator
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import User, Quiz, QuizAttempt
from app.schemas.quiz import (
    QuizCreate,
    QuizResponse,
    QuizAttemptRequest,
    QuizAttemptResult,
    HistoryItem,
)
from app.services.users import current_user
from app.services.quizzes import generate_quiz, public_questions, score_attempt
from app.services.quiz_stats import grant_quiz_xp, reviewer_summary
from app.services.kb import practice_review as review_service

router = APIRouter(prefix="/api/quizzes", tags=["quizzes"])


class QuizResponseWithSource(QuizResponse):
    """QuizResponse plus provenance label (Wave 1 W1-4, additive field)."""

    generation_source: str = "ai"


@router.post("", response_model=QuizResponseWithSource)
def create_quiz(
    data: QuizCreate,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> QuizResponseWithSource:
    quiz = generate_quiz(db, data.unit_id, data.num_questions, data.difficulty)
    return QuizResponseWithSource(
        id=quiz.id,
        unit_id=quiz.unit_id,
        questions=public_questions(quiz.questions),
        difficulty=quiz.difficulty,
        generation_source=str(quiz.generation_source or "ai"),
        created_at=quiz.created_at,
    )


@router.post("/{quiz_id}/attempt", response_model=QuizAttemptResult)
def attempt_quiz(
    quiz_id: int,
    data: QuizAttemptRequest,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict:
    quiz = db.query(Quiz).filter(Quiz.id == quiz_id).first()
    if quiz is None:
        raise HTTPException(404, "Quiz not found")

    result = score_attempt(db, quiz, data.answers)

    # A wrong quiz answer joins the practice review queue when the same question is in this user's bank.
    for item, q in zip(result["results"], quiz.questions or []):
        if not item["correct"]:
            review_service.enqueue_by_question_text(db, current_user.id, q.get("question", ""))

    # G13 (Phase 85): grant XP for a passing attempt, once per quiz.
    # Runs before persisting so the fresh attempt doesn't count as "prior".
    xp_awarded = grant_quiz_xp(db, current_user, quiz.id, result["percentage"])
    result["xp_awarded"] = xp_awarded

    # Persist the attempt.
    attempt = QuizAttempt(
        user_id=current_user.id,
        quiz_id=quiz.id,
        answers=data.answers,
        score=result["score"],
        total_questions=result["total"],
    )
    db.add(attempt)
    db.commit()

    return result


@router.get("/history", response_model=list[HistoryItem])
def quiz_history(
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    attempts = (
        db.query(QuizAttempt)
        .filter(QuizAttempt.user_id == current_user.id)
        .order_by(QuizAttempt.created_at.desc())
        .limit(50)
        .all()
    )
    return attempts


@router.get("/analytics")
def quiz_analytics(
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict:
    return reviewer_summary(db, current_user.id)


@router.get("/{quiz_id}", response_model=QuizResponseWithSource)
def get_quiz(
    quiz_id: int,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> QuizResponseWithSource:
    quiz = db.query(Quiz).filter(Quiz.id == quiz_id).first()
    if quiz is None:
        raise HTTPException(404, "Quiz not found")
    return QuizResponseWithSource(
        id=quiz.id,
        unit_id=quiz.unit_id,
        questions=public_questions(quiz.questions),
        difficulty=quiz.difficulty,
        generation_source=str(quiz.generation_source or "ai"),
        created_at=quiz.created_at,
    )


# ── Quiz history mutations (defect #77 fix) ──────────────────────────────
#
# POST /api/quizzes/history creates a lightweight attempt record so the
# quiz history page is the server truth, not localStorage.

class QuizHistoryCreateRequest(BaseModel):
    # W1-4 / H5: a history row must reference a real quiz — never quiz_id=0.
    quiz_id: int = Field(gt=0)
    score: int = Field(ge=0)
    total_questions: int = Field(ge=1, le=200)

    @model_validator(mode="after")
    def _score_within_total(self):
        # H5: a score cannot exceed the number of questions it was out of.
        if self.score > self.total_questions:
            raise ValueError("score cannot exceed total_questions")
        return self


@router.post("/history", response_model=HistoryItem | None)
def create_quiz_history(
    body: QuizHistoryCreateRequest,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> HistoryItem | None:
    """Persist a quiz attempt summary (defect #77 fix).

    A ``quiz_id`` that names no quiz is 404, as on the attempt endpoint; rows
    can never be orphaned with ``quiz_id=0`` (rejected as 422 by validation).
    """
    if db.get(Quiz, body.quiz_id) is None:
        raise HTTPException(404, "Quiz not found")
    attempt = QuizAttempt(
        user_id=current_user.id,
        quiz_id=body.quiz_id,
        answers=[],
        score=body.score,
        total_questions=body.total_questions,
    )
    db.add(attempt)
    db.commit()
    db.refresh(attempt)
    return attempt
