"""Quiz generation and scoring service."""
from __future__ import annotations

import logging

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.models import Quiz

logger = logging.getLogger(__name__)

# Provider answers that arrived but are unusable (422). Any other failure kind
# from ai_client.generate_checked is an outage (503).
_UNUSABLE_OUTPUT_KINDS = frozenset({"empty_output", "malformed_output"})


def generate_quiz(
    db: Session,
    unit_id: int,
    num_questions: int = 10,
    difficulty: str = "medium",
) -> Quiz:
    """Generate a quiz for a curriculum unit.

    AI enabled: the model's questions are saved, or nothing is saved and the
    request fails: 503 when the provider is down or errors, 422 when it answered
    with nothing usable. AI disabled: the demo quiz is saved, labelled "demo".
    """
    from app.services.ingestion import extract_text_for_units
    from app.services.ai_client import ai_available, extract_json, generate_checked
    from app.services.ai_fallback import demo_quiz
    from app.services.kb.budget import budget_allows, record_generation
    from app.services.prompts import quiz_prompt
    from app.services.users import current_user_id

    # Check the unit has enough material.
    content = extract_text_for_units(db, [unit_id])
    if len(content or "") < 50:
        raise HTTPException(422, "Not enough material to generate a quiz")

    # X-meter: a spent interactive cap takes the demo path, like AI being off.
    owner = current_user_id(db)
    generation_source = "ai"
    if not ai_available() or not budget_allows(db, owner):
        generation_source = "demo"
        questions = _demo_questions(demo_quiz(content))
    else:
        prompt = quiz_prompt(content, num_questions, difficulty)
        try:
            text, error_kind, error_detail = generate_checked(
                prompt, max_tokens=4000, temperature=0.7
            )
        except Exception as exc:  # noqa: BLE001
            logger.warning("Unit-quiz generation failed for unit %s: %s", unit_id, exc)
            raise HTTPException(
                503, "Quiz generation failed — no quiz was saved. Try again."
            ) from exc
        if text is None and error_kind not in _UNUSABLE_OUTPUT_KINDS:
            # The provider failed (outage, timeout, auth, ...): not unusable output.
            logger.warning(
                "Unit-quiz provider failure for unit %s (%s): %s",
                unit_id,
                error_kind,
                error_detail,
            )
            raise HTTPException(
                503, "Quiz generation failed — no quiz was saved. Try again."
            )
        if text is not None:
            record_generation(db, owner, "quiz")
        questions = _usable_questions(extract_json(text))
        if not questions:
            raise HTTPException(422, "No usable questions were generated. Try again.")

    quiz = Quiz(
        unit_id=unit_id,
        questions=questions,
        difficulty=difficulty,
        generation_source=generation_source,
    )
    db.add(quiz)
    db.commit()
    db.refresh(quiz)
    return quiz


def _demo_questions(demo: list[dict]) -> list[dict]:
    return [
        {
            "question": q.get("q", ""),
            "options": q.get("opts", []),
            "correct_index": q.get("ans", 0),
            "explanation": "",
        }
        for q in demo
    ]


def _usable_questions(parsed: object) -> list[dict]:
    """Normalise model output into question dicts; skips non-dict entries."""
    questions: list[dict] = []

    if isinstance(parsed, dict) and isinstance(parsed.get("questions"), list):
        raw_questions = parsed["questions"]
    elif isinstance(parsed, list):
        raw_questions = parsed
    else:
        raw_questions = []

    for q in raw_questions:
        if not isinstance(q, dict):
            continue
        question_text = q.get("question", "")
        options = q.get("options", [])
        if not isinstance(options, list) or len(options) != 4:
            # Pad or trim to exactly 4.
            options = list(options)[:4]
            while len(options) < 4:
                options.append("")
        correct_index = q.get("correct_index", 0)
        try:
            correct_index = int(correct_index)
        except (TypeError, ValueError):
            correct_index = 0
        correct_index = max(0, min(3, correct_index))
        explanation = q.get("explanation", "")

        questions.append(
            {
                "question": question_text,
                "options": options,
                "correct_index": correct_index,
                "explanation": explanation,
            }
        )
    return questions


def public_questions(questions: list[dict] | None) -> list[dict]:
    """Questions as a learner sees them before submitting: no key, explanation or evidence.

    Order is kept so answer indexes still line up with the stored quiz.
    """
    return [
        {"question": (q or {}).get("question", ""), "options": list((q or {}).get("options") or [])}
        for q in questions or []
    ]


def score_attempt(db: Session, quiz: Quiz, answers: list[int]) -> dict:
    """Score a quiz attempt and return detailed results."""
    questions = quiz.questions or []
    total = len(questions)
    results = []
    score = 0

    for i, q in enumerate(questions):
        correct_index = q.get("correct_index", 0)
        selected = answers[i] if i < len(answers) else None
        correct = selected is not None and selected == correct_index
        if correct:
            score += 1
        results.append(
            {
                "question_index": i,
                "selected": selected,
                "correct": correct,
                "correct_index": correct_index,
                "explanation": q.get("explanation", ""),
                "evidence": q.get("evidence") or "",
            }
        )

    percentage = round((score / total) * 100, 1) if total > 0 else 0.0

    return {
        "score": score,
        "total": total,
        "percentage": percentage,
        "results": results,
    }
