"""Phase 7 practice-question bank (Idea 63, phrases 21–30).

``generate_for_topic`` produces reviewable candidates (``status=pending``,
nothing auto-committed), hash-deduped per user. ``approve``/``reject`` move
questions in and out of the reusable bank consumed by mock tests (Idea 64)
and adaptive practice (Idea 67). Deterministic fallback builds template
questions from the topic's learning outcomes (phrase 27).
"""

from __future__ import annotations

import hashlib
import logging
import re

from sqlalchemy.orm import Session

from app.config import settings
from app.models import PracticeInteraction, PracticeQuestion, Topic
from app.services import ai_client, ai_fallback
from app.services.kb import KbService
from app.services.kb.budget import budget_allows, record_generation
from app.services.kb.tutor import retrieve_chunks

logger = logging.getLogger(__name__)

PENDING, APPROVED, REJECTED = "pending", "approved", "rejected"

BLOOM_LEVELS = ("Remember", "Understand", "Apply", "Analyze", "Evaluate", "Create")
DIFFICULTY_TIERS = ("E", "M", "H")


def question_hash(question: str) -> str:
    """Normalized question-text hash — the dedupe key (phrase 25)."""
    norm = re.sub(r"\s+", " ", (question or "").strip().lower())
    return hashlib.sha256(norm.encode("utf-8")).hexdigest()


def _normalize_candidates(raw: object) -> list[dict]:
    """Validate + normalize LLM output into candidate dicts."""
    out: list[dict] = []
    if isinstance(raw, dict):
        raw = raw.get("questions")
    if not isinstance(raw, list):
        return out
    for q in raw:
        if not isinstance(q, dict):
            continue
        question = str(q.get("q") or "").strip()
        options = q.get("options")
        if not question or not isinstance(options, list) or len(options) < 2:
            continue
        answer = str(q.get("answer") or (options[0] if options else "")).strip()
        bloom = str(q.get("bloom_level") or "Understand").capitalize()
        if bloom not in BLOOM_LEVELS:
            bloom = "Understand"
        out.append(
            {
                "question": question[:1000],
                "options": [str(o).strip()[:500] for o in options[:6]],
                "answer": answer[:500],
                "explanation": str(q.get("explanation") or "")[:800],
                "bloom_level": bloom,
                "difficulty": str(q.get("difficulty") or "M").upper()[:1] or "M",
            }
        )
    return out


def generate_for_topic_with_pipeline(
    db: Session,
    user_id: int,
    topic: Topic,
    *,
    count: int | None = None,
    difficulty: str | None = None,
    question_types: list[str] | None = None,
) -> tuple[list[PracticeQuestion], dict]:
    """Generate candidate questions through the GAP-06 pipeline and persist them as pending.

    Nothing enters the reusable bank until approved (phrase 24). Duplicate question
    hashes are skipped. Returns the created rows and the pipeline metadata.
    """
    from app.services.kb import question_pipeline

    count = max(1, min(20, count or settings.KB_PRACTICE_DEFAULT_COUNT))
    difficulty = (difficulty or "M").upper()[:1]
    if difficulty not in DIFFICULTY_TIERS:
        difficulty = "M"
    types = list(question_types or question_pipeline.DEFAULT_TYPES)

    candidates, pipeline = question_pipeline.run(
        db, user_id, topic, count=count, difficulty=difficulty, question_types=types
    )

    generation_source = "demo" if pipeline.get("fallback") else "ai"
    created: list[PracticeQuestion] = []
    existing_hashes = {
        row.question_hash
        for row in db.query(PracticeQuestion)
        .filter(PracticeQuestion.user_id == user_id)
        .all()
    }
    for c in candidates[:count]:
        h = question_hash(c["question"])
        if h in existing_hashes:
            continue
        row = PracticeQuestion(
            user_id=user_id,
            topic_id=topic.id,
            question=c["question"],
            question_type=c["question_type"],
            options=KbService.json_dumps(c["options"]) if c["options"] else None,
            answer=c["answer"],
            accepted_answers_json=KbService.json_dumps(c["accepted_answers"]) if c["accepted_answers"] else None,
            explanation=c["explanation"],
            bloom_level=c["bloom_level"],
            difficulty=difficulty,
            status=PENDING,
            question_hash=h,
            generation_source=generation_source,
        )
        db.add(row)
        existing_hashes.add(h)
        created.append(row)
    db.flush()
    pipeline["persisted"] = len(created)
    return created, pipeline


def generate_for_topic(
    db: Session,
    user_id: int,
    topic: Topic,
    *,
    count: int | None = None,
    difficulty: str | None = None,
) -> list[PracticeQuestion]:
    """Generate candidate questions for a topic (phrases 23–24); see ``generate_for_topic_with_pipeline``."""
    created, _ = generate_for_topic_with_pipeline(db, user_id, topic, count=count, difficulty=difficulty)
    return created


def approve_question(db: Session, user_id: int, question_id: int) -> PracticeQuestion:
    row = _owned(db, user_id, question_id)
    row.status = APPROVED
    db.flush()
    return row


def reject_question(db: Session, user_id: int, question_id: int) -> PracticeQuestion:
    row = _owned(db, user_id, question_id)
    row.status = REJECTED
    db.flush()
    return row


def _owned(db: Session, user_id: int, question_id: int) -> PracticeQuestion:
    row = db.get(PracticeQuestion, question_id)
    if row is None or row.user_id != user_id:
        from fastapi import HTTPException

        raise HTTPException(404, "Question not found")
    return row


def list_questions(
    db: Session,
    user_id: int,
    *,
    topic_id: int | None = None,
    status: str | None = None,
) -> list[PracticeQuestion]:
    q = db.query(PracticeQuestion).filter(PracticeQuestion.user_id == user_id)
    if topic_id:
        q = q.filter(PracticeQuestion.topic_id == topic_id)
    if status:
        q = q.filter(PracticeQuestion.status == status)
    return q.order_by(PracticeQuestion.id.desc()).limit(200).all()


def question_dict(row: PracticeQuestion, topic: Topic | None = None) -> dict:
    return {
        "id": row.id,
        "topic_id": row.topic_id,
        "topic_name": topic.name if topic else None,
        "question": row.question,
        "question_type": row.question_type or "choice",
        "generation_source": row.generation_source,
        "options": KbService.json_loads(row.options) or [],
        "answer": row.answer,
        "explanation": row.explanation,
        "bloom_level": row.bloom_level,
        "difficulty": row.difficulty,
        "status": row.status,
        "created_at": row.created_at.isoformat() if row.created_at else None,
    }


def public_question_dict(row: PracticeQuestion, topic: Topic | None = None) -> dict:
    """What a learner may see while answering: no answer key, no explanation (GAP-04)."""
    d = question_dict(row, topic)
    d.pop("answer", None)
    d.pop("explanation", None)
    d.pop("status", None)
    return d


def approved_for_topic(db: Session, user_id: int, topic_id: int) -> list[PracticeQuestion]:
    return (
        db.query(PracticeQuestion)
        .filter(
            PracticeQuestion.user_id == user_id,
            PracticeQuestion.topic_id == topic_id,
            PracticeQuestion.status == APPROVED,
        )
        .all()
    )


def ordered_approved_for_topic(
    db: Session,
    user_id: int,
    topic_id: int,
    *,
    difficulty: str | None = None,
    exclude_ids: set[int] | None = None,
) -> list[PracticeQuestion]:
    """Approved questions for a topic in stable id order (H2 rotation pool).

    ``exclude_ids`` drops questions answered recently (P6-23); an empty or missing set drops nothing.
    """
    q = db.query(PracticeQuestion).filter(
        PracticeQuestion.user_id == user_id,
        PracticeQuestion.topic_id == topic_id,
        PracticeQuestion.status == APPROVED,
    )
    if difficulty is not None:
        q = q.filter(PracticeQuestion.difficulty == difficulty)
    if exclude_ids:
        q = q.filter(PracticeQuestion.id.notin_(exclude_ids))
    return q.order_by(PracticeQuestion.id.asc()).all()


def recent_question_ids(db: Session, user_id: int, topic_id: int, window: int) -> set[int]:
    """Question ids of the last ``window`` answered practice interactions on the topic (P6-23)."""
    if window <= 0:
        return set()
    rows = (
        db.query(PracticeInteraction.question_id)
        .filter(
            PracticeInteraction.user_id == user_id,
            PracticeInteraction.topic_id == topic_id,
            PracticeInteraction.status == "answered",
        )
        .order_by(PracticeInteraction.id.desc())
        .limit(window)
        .all()
    )
    return {r[0] for r in rows}


def next_in_rotation(
    pool: list[PracticeQuestion],
    last_question_id: int | None = None,
) -> PracticeQuestion | None:
    """Pick the next question after ``last_question_id``, wrapping at the end.

    A single-question pool repeats that question; once the pool is exhausted
    the rotation wraps around and asks the first question again.
    """
    if not pool:
        return None
    ordered = sorted(pool, key=lambda item: item.id)
    if last_question_id is not None:
        for row in ordered:
            if row.id > last_question_id:
                return row
    return ordered[0]


__all__ = [
    "generate_for_topic",
    "generate_for_topic_with_pipeline",
    "approve_question",
    "reject_question",
    "list_questions",
    "question_dict",
    "public_question_dict",
    "approved_for_topic",
    "ordered_approved_for_topic",
    "recent_question_ids",
    "next_in_rotation",
    "question_hash",
]
