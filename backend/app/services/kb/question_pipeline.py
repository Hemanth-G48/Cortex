"""Three-phase practice-question pipeline (GAP-06).

explore -> plan -> generate. Explore gathers the topic's notes and outcomes
(deterministic, no model call). Plan spreads the requested count over the
requested question types (deterministic). Generate asks the model for one
question at a time, validates it strictly, allows one repair attempt for an
invalid reply, and skips duplicates. Each model call is budget-checked first
and recorded after. When no valid question comes back the labelled template
fallback is used and the metadata says why.

The prompts are written for this module; no DeepTutor prompt or code is copied.
"""

from __future__ import annotations

import logging

from sqlalchemy.orm import Session

from app.models import PracticeQuestion, Topic
from app.services import ai_client, ai_fallback
from app.services.deeptutor.grading import numeric_equivalent
from app.services.kb import KbService
from app.services.kb.budget import budget_allows, record_generation
from app.services.kb.tutor import retrieve_chunks

logger = logging.getLogger(__name__)

QUESTION_TYPES = ("choice", "short_answer", "fill_in_blank", "numeric")
DEFAULT_TYPES = ("choice",)
BLOOM_LEVELS = ("Remember", "Understand", "Apply", "Analyze", "Evaluate", "Create")
MAX_REPAIRS = 1  # one repair attempt per invalid reply
RECENT_LIMIT = 20

_TYPE_SPEC = {
    "choice": (
        "a multiple-choice question with exactly 4 distinct options",
        'JSON keys: "question" (string), "options" (exactly 4 strings), "answer" '
        '(the correct option, copied exactly from "options"), "explanation" (one sentence), '
        '"bloom_level".',
    ),
    "short_answer": (
        "a short-answer question with one correct answer of a few words",
        'JSON keys: "question", "answer", "accepted_answers" (other correct phrasings, may be empty), '
        '"bloom_level".',
    ),
    "fill_in_blank": (
        "a fill-in-the-blank sentence whose blank is written as ____",
        'JSON keys: "question" (the sentence containing ____), "answer" (what fills the blank), '
        '"accepted_answers" (other correct fillers, may be empty), "bloom_level".',
    ),
    "numeric": (
        "a question whose answer is a single number",
        'JSON keys: "question", "answer" (the number only, for example "42" or "3.5"), "bloom_level".',
    ),
}


def plan_types(count: int, question_types: list[str] | tuple[str, ...] | None) -> list[str]:
    """Spread ``count`` questions over the requested types, in order (deterministic)."""
    types = list(question_types or DEFAULT_TYPES)
    return [types[i % len(types)] for i in range(count)]


def _clean(value: object, limit: int) -> str:
    return str(value or "").strip()[:limit]


def validate_candidate(raw: object, question_type: str) -> tuple[dict | None, str]:
    """Strictly validate one model reply. Returns (candidate, "") or (None, reason)."""
    if question_type not in QUESTION_TYPES:
        return None, f"unknown question type {question_type!r}"
    if not isinstance(raw, dict):
        return None, "the reply was not one JSON object"
    question = _clean(raw.get("question") or raw.get("q"), 1000)
    if not question:
        return None, "the question text was empty"
    bloom = _clean(raw.get("bloom_level"), 30).capitalize()
    base = {
        "question": question,
        "question_type": question_type,
        "explanation": _clean(raw.get("explanation"), 800),
        "bloom_level": bloom if bloom in BLOOM_LEVELS else "Understand",
        "accepted_answers": [],
    }
    if question_type == "choice":
        options_raw = raw.get("options")
        if not isinstance(options_raw, list) or len(options_raw) != 4:
            return None, "a choice question needs exactly 4 options"
        options = [_clean(o, 500) for o in options_raw]
        if any(not o for o in options) or len(set(options)) != 4:
            return None, "the options must be 4 distinct non-empty strings"
        answer = _clean(raw.get("answer"), 500)
        if answer not in options:
            return None, "the answer must be copied exactly from the options"
        return {**base, "options": options, "answer": answer}, ""
    answer = _clean(raw.get("answer"), 300)
    if not answer:
        return None, "the answer was empty"
    if question_type == "numeric":
        num = numeric_equivalent(answer, answer)
        if not (num.comparable and not num.ambiguous):
            return None, "the numeric answer must be a single number"
        return {**base, "options": None, "answer": answer}, ""
    accepted_raw = raw.get("accepted_answers")
    accepted = []
    if isinstance(accepted_raw, list):
        accepted = [_clean(a, 300) for a in accepted_raw if _clean(a, 300)][:10]
    return {**base, "options": None, "answer": answer, "accepted_answers": accepted}, ""


def question_prompt(
    topic_name: str,
    outcomes: list[str],
    chunks: str,
    question_type: str,
    difficulty: str,
    recent: list[str],
    rejection: str | None = None,
) -> str:
    """One per-question prompt: the type's contract, the notes, what not to repeat, any rejection."""
    kind, keys = _TYPE_SPEC[question_type]
    outcome_line = "; ".join(outcomes) or "none listed"
    parts = [
        f'Write {kind} about "{topic_name}" at {difficulty} difficulty. Test one learning outcome. '
        "Ground it in the notes.",
        f"Return STRICT JSON only, one object. {keys}",
        f"Topic: {topic_name}\nOutcomes: {outcome_line}\n\nNotes:\n{chunks}",
    ]
    if recent:
        parts.append("Do not repeat these questions:\n- " + "\n- ".join(recent[-RECENT_LIMIT:]))
    if rejection:
        parts.append(f"Your previous reply was rejected: {rejection}. Return a corrected reply in the same STRICT JSON format.")
    return "\n\n".join(parts)


def _explore(db: Session, user_id: int, topic: Topic) -> tuple[str, list[str], int]:
    """Phase 1: notes and outcomes for the topic. Deterministic; no model call."""
    items = retrieve_chunks(db, user_id, topic.name, limit=4)
    snippets = [(i.get("snippet") or "")[:300] for i in items if i.get("snippet")]
    outcomes = [o.get("text", "") for o in (KbService.json_loads(topic.outcomes) or []) if isinstance(o, dict)]
    if snippets:
        chunks = "\n".join(f"- {s}" for s in snippets)
    else:
        chunks = "\n".join(f"- {o}" for o in outcomes) or f"- Study topic: {topic.name}"
    return chunks, outcomes, len(snippets)


def _recent_questions(db: Session, user_id: int, topic_id: int) -> list[str]:
    rows = (
        db.query(PracticeQuestion.question)
        .filter(PracticeQuestion.user_id == user_id, PracticeQuestion.topic_id == topic_id)
        .order_by(PracticeQuestion.id.desc())
        .limit(RECENT_LIMIT)
        .all()
    )
    return [r[0] for r in rows]


def _fallback(topic: Topic, count: int, difficulty: str) -> list[dict]:
    out = []
    for d in ai_fallback.demo_practice_questions(topic.name, count, difficulty)[:count]:
        options = list(d.get("options") or [])
        out.append({
            "question": _clean(d.get("question"), 1000),
            "question_type": "choice",
            "options": options,
            "answer": _clean(d.get("answer") or (options[0] if options else ""), 500),
            "explanation": _clean(d.get("explanation"), 800),
            "bloom_level": d.get("bloom_level") or "Understand",
            "accepted_answers": [],
        })
    return out


def run(
    db: Session,
    user_id: int,
    topic: Topic,
    *,
    count: int,
    difficulty: str,
    question_types: list[str] | None = None,
    existing_hashes: set[str] | None = None,
    recent_questions: list[str] | None = None,
) -> tuple[list[dict], dict]:
    """Run explore -> plan -> generate. Returns (candidates, pipeline metadata)."""
    from app.services.kb.questions import question_hash

    plan = plan_types(count, question_types)
    if existing_hashes is None:
        existing_hashes = {
            h for (h,) in db.query(PracticeQuestion.question_hash).filter(PracticeQuestion.user_id == user_id).all()
        }
    if recent_questions is None:
        recent_questions = _recent_questions(db, user_id, topic.id)

    meta = {
        "mode": "ai",
        "fallback_reason": None,
        "stopped_early": None,
        "explored_chunks": 0,
        "planned": plan,
        "calls": 0,
        "repaired": 0,
        "rejected": 0,
        "duplicates": 0,
    }
    seen = set(existing_hashes)
    candidates: list[dict] = []

    if not ai_client.ai_available():
        # No explore, budget or model work when AI is off: the template fallback is all we need.
        meta["fallback_reason"] = "ai_unavailable"
    else:
        # Phase 1 runs only when a model will read it (keeps the AI-off path free of retrieval writes).
        chunks, outcomes, meta["explored_chunks"] = _explore(db, user_id, topic)
        for question_type in plan:
            if not budget_allows(db, user_id):
                meta["stopped_early"] = "budget"
                break
            rejection: str | None = None
            cand: dict | None = None
            for attempt in range(1 + MAX_REPAIRS):
                if attempt and not budget_allows(db, user_id):
                    meta["stopped_early"] = "budget"
                    break
                prompt = question_prompt(topic.name, outcomes, chunks, question_type, difficulty,
                                         recent_questions, rejection)
                try:
                    parsed = ai_client.generate_json(prompt, max_tokens=600, temperature=0.6)
                except Exception as exc:  # noqa: BLE001 - a failed call is a rejected reply
                    logger.warning("Practice question call failed: %s", exc)
                    parsed = None
                meta["calls"] += 1
                record_generation(db, user_id, "practice")
                cand, rejection = validate_candidate(parsed, question_type)
                if cand is not None and question_hash(cand["question"]) in seen:
                    meta["duplicates"] += 1
                    cand, rejection = None, "it repeats a question that already exists"
                if cand is not None:
                    if attempt:
                        meta["repaired"] += 1
                    break
                rejection = rejection or "the reply was empty"
            if meta["stopped_early"]:
                break
            if cand is None:
                meta["rejected"] += 1
                continue
            seen.add(question_hash(cand["question"]))
            recent_questions = [cand["question"], *recent_questions][:RECENT_LIMIT]
            candidates.append(cand)

    if not candidates:
        if meta["fallback_reason"] is None:
            meta["fallback_reason"] = meta["stopped_early"] or "no_valid_output"
        meta["mode"] = "fallback"
        candidates = _fallback(topic, count, difficulty)
    meta["generated"] = len(candidates)
    return candidates, meta


__all__ = ["QUESTION_TYPES", "plan_types", "validate_candidate", "question_prompt", "run"]
