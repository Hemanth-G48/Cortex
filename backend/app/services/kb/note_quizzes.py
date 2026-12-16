"""Note-generated quizzes (Phase 4, Idea 33).

A content adapter over the existing ``Quiz`` machinery: gathers the document's
chunk text (heading-prefixed), reuses ``quiz_prompt`` + ``demo_quiz``, applies
the same <50-char gateway, and records a ``KbQuizLink`` for provenance
(phrases 22–26). Budget-capped via ``KB_DAILY_GEN_LIMIT``.

Reading-quiz source check: AI questions must carry an ``evidence`` quote that
is really in the note (``evidence_key`` containment); ungrounded questions
are dropped, and a response with none left is retried once, then 422s —
never falling back to the demo quiz. When AI is enabled and generation raises,
the API returns 503 and persists nothing; the deterministic demo quiz is only
used when AI is disabled, and is labelled ``generation_source="demo"``.
"""

from __future__ import annotations

import logging

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.models import KbDocument, KbQuizLink, Quiz
from app.services.ai_fallback import demo_quiz
from app.services.deeptutor.reading_grounding import evidence_key
from app.services.kb import KbService
from app.services.kb.budget import budget_allows, record_generation
from app.services.kb.summarize import document_content

logger = logging.getLogger(__name__)

# Provider answers that arrived but are unusable (422). Any other failure kind from
# ai_client.generate_checked is an outage (503). Same rule as services/quizzes.py.
_UNUSABLE_OUTPUT_KINDS = frozenset({"empty_output", "malformed_output"})


def _grounded_questions(
    raw: object,
    source_key: str,
) -> list[dict]:
    """Keep only AI questions whose evidence quote is really in the note.

    A kept question has a non-empty question, 4 non-empty distinct options,
    an integer ``correct_index`` in 0..3, and an ``evidence`` phrase of
    8..600 characters whose key is inside the note's key. Kept questions
    store the evidence and append it to the explanation as a source line.
    """
    kept: list[dict] = []
    for q in raw if isinstance(raw, list) else []:
        if not isinstance(q, dict):
            continue
        question_text = str(q.get("question", ""))
        if not question_text.strip():
            continue
        options_raw = q.get("options", [])
        if not isinstance(options_raw, list) or len(options_raw) != 4:
            continue
        options = [str(o) for o in options_raw]
        if any(not o.strip() for o in options) or len(set(options)) != len(options):
            continue
        correct_index = q.get("correct_index")
        # bool is an int subclass — never a valid index.
        if not isinstance(correct_index, int) or isinstance(correct_index, bool):
            continue
        if not 0 <= correct_index <= 3:
            continue
        evidence = q.get("evidence")
        if not isinstance(evidence, str):
            continue
        evidence = evidence.strip()
        if not 8 <= len(evidence) <= 600:
            continue
        quote_key = evidence_key(evidence)
        if not quote_key or quote_key not in source_key:
            continue
        explanation = str(q.get("explanation", ""))
        if explanation:
            explanation = f'{explanation} Source: "{evidence}"'
        else:
            explanation = f'Source: "{evidence}"'
        kept.append(
            {
                "question": question_text,
                "options": options,
                "correct_index": correct_index,
                "explanation": explanation,
                "evidence": evidence,
            }
        )
    return kept


def generate_note_quiz(
    db: Session,
    user_id: int,
    document_id: int,
    num_questions: int = 10,
    difficulty: str = "medium",
) -> Quiz:
    """Generate a quiz from a vault document and record the provenance link."""
    doc = (
        db.query(KbDocument)
        .filter(KbDocument.id == document_id, KbDocument.user_id == user_id)
        .first()
    )
    if doc is None:
        raise HTTPException(404, "Document not found")

    content = document_content(db, doc)
    if len(content or "") < 50:
        raise HTTPException(422, "Not enough material to generate a quiz")

    num_questions = max(1, min(int(num_questions), 20))

    from app.services.ai_client import ai_available

    ai_disabled = not ai_available()
    if not ai_disabled and not budget_allows(db, user_id):
        raise HTTPException(429, "Daily generation budget exhausted — try again tomorrow.")

    questions: list[dict] = []
    generation_source = "ai"
    if ai_disabled:
        # AI is disabled on purpose: persist the deterministic demo questions,
        # labelled with generation_source="demo".
        generation_source = "demo"
        demo = demo_quiz(content)
        questions = [
            {
                "question": q.get("q", ""),
                "options": q.get("opts", []),
                "correct_index": q.get("ans", 0),
                "explanation": "",
            }
            for q in demo
        ]
    else:
        # quiz_prompt sends exactly content[:15000]; ground evidence against
        # that same slice the model saw.
        source_key = evidence_key(content[:15000])
        grounding_rule = (
            ' Each question object must also have "evidence": an exact phrase '
            "of 8 to 600 characters copied from the content that supports the "
            "correct option."
        )
        try:
            from app.services.ai_client import extract_json, generate_checked
            from app.services.prompts import quiz_prompt

            def _call_grounded(attempt: int) -> list[dict]:
                """One model call + grounding filter; records every real call."""
                text, error_kind, error_detail = generate_checked(
                    quiz_prompt(content, num_questions, difficulty) + grounding_rule,
                    max_tokens=4000,
                    temperature=0.7,
                )
                if text is None and error_kind not in _UNUSABLE_OUTPUT_KINDS:
                    # The provider failed (outage, timeout, auth, ...): not unusable output.
                    logger.warning(
                        "Note-quiz provider failure for doc %s (%s): %s",
                        doc.id,
                        error_kind,
                        error_detail,
                    )
                    raise HTTPException(
                        503,
                        "Quiz generation failed — no quiz was saved. Try again.",
                    )
                parsed = extract_json(text) if text is not None else None
                record_generation(db, user_id, "quiz")
                raw = parsed.get("questions") if isinstance(parsed, dict) else parsed
                grounded = _grounded_questions(raw, source_key)
                if not grounded and isinstance(raw, list) and raw:
                    logger.warning(
                        "Note-quiz doc %s attempt %s: %s model questions, "
                        "none grounded in the note",
                        doc.id,
                        attempt,
                        len(raw),
                    )
                return grounded

            questions = _call_grounded(1)
            if not questions:
                # The model answered but nothing could be checked against the
                # note: retry once. The retry is a real generation, so check
                # the budget (and record it) before spending it.
                if not budget_allows(db, user_id):
                    raise HTTPException(
                        429,
                        "Daily generation budget exhausted — try again tomorrow.",
                    )
                questions = _call_grounded(2)
                if not questions:
                    raise HTTPException(
                        422,
                        "No question could be checked against the note. Try again.",
                    )
        except HTTPException:
            raise
        except Exception as exc:  # noqa: BLE001
            # AI is enabled but generation failed. Never persist or serve the
            # ungrounded demo fallback here — surface an explicit failure.
            logger.warning("Note-quiz generation failed for doc %s: %s", doc.id, exc)
            raise HTTPException(
                503,
                "Quiz generation failed — no quiz was saved. Try again.",
            ) from exc

    quiz = Quiz(
        unit_id=None,
        questions=questions,
        difficulty=difficulty,
        generation_source=generation_source,
    )
    db.add(quiz)
    db.flush()

    # Provenance link (phrase 26): the generating note stays traceable.
    db.add(
        KbQuizLink(user_id=user_id, quiz_id=quiz.id, document_id=document_id)
    )
    db.commit()
    db.refresh(quiz)
    return quiz


def quiz_source_document(db: Session, user_id: int, quiz_id: int) -> KbDocument | None:
    """Reverse lookup: the document a quiz was generated from (phrase 26)."""
    link = (
        db.query(KbQuizLink)
        .filter(KbQuizLink.user_id == user_id, KbQuizLink.quiz_id == quiz_id)
        .first()
    )
    if link is None:
        return None
    return (
        db.query(KbDocument)
        .filter(KbDocument.id == link.document_id, KbDocument.user_id == user_id)
        .first()
    )
