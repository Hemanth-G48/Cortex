"""Phase 7 mock tests & exam simulations (Idea 64, phrases 31–40).

``build_paper`` assembles a MockTest from the subject's grading scheme
(section weights) and topic difficulty: approved bank questions are reused
first, missing ones are generated on demand (budget-capped, phrase 35).
Generated candidates enter a paper only after the pipeline's validate step
(F2), labelled ``source=generated``, and stay ``pending`` (never approved here).
A paper that cannot be filled is shorter, and ``short_by`` says by how much.
``start``/``submit`` run a server-side-timed attempt (phrase 36) and return
per-section + per-topic accuracy analytics (phrase 37).
"""

from __future__ import annotations

import logging

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.config import settings
from app.models import MockTest, MockTestAttempt, PracticeQuestion, SubjectProfile, Topic
from app.services.kb import KbService, utcnow
from app.services.kb import question_pipeline
from app.services.kb import questions as questions_service
from app.services.kb.mastery import log_event

logger = logging.getLogger(__name__)

PENDING, ACTIVE, COMPLETED = "draft", "active", "completed"


def _validated(row) -> bool:
    """F2: a generated candidate passes the pipeline's validate step, or it is not used in a paper."""
    raw = {
        "question": row.question,
        "options": KbService.json_loads(row.options) or [],
        "answer": row.answer,
        "explanation": row.explanation,
        "bloom_level": row.bloom_level,
        "accepted_answers": KbService.json_loads(row.accepted_answers_json) or [],
    }
    candidate, _ = question_pipeline.validate_candidate(raw, row.question_type or "choice")
    return candidate is not None


def _subject_topics(db: Session, user_id: int, subject_id: int) -> list[Topic]:
    return (
        db.query(Topic)
        .filter(Topic.user_id == user_id, Topic.subject_id == subject_id)
        .all()
    )


def _topic_weight(topic: Topic) -> float:
    """Section/question weight from topic difficulty (E=1, M=2, H=3)."""
    return {"E": 1.0, "M": 2.0, "H": 3.0}.get(topic.difficulty, 2.0)


def _unit_sections(db: Session, user_id: int, subject_id: int, topics: list[Topic]) -> list[dict]:
    """Section titles from the subject's units (Phase 5 parsed structure)."""
    profile = (
        db.query(SubjectProfile)
        .filter(
            SubjectProfile.user_id == user_id,
            SubjectProfile.curriculum_subject_id == subject_id,
        )
        .first()
    )
    units: list[dict] = []
    if profile is not None:
        parsed = KbService.json_loads(profile.parsed_json) or {}
        units = parsed.get("units") or []
    if not units:
        return [{"title": f"Section {i + 1}", "topic_ids": []} for i in range(1)]
    return [{"title": u.get("title") or f"Unit {i + 1}", "topic_ids": []} for i, u in enumerate(units)]


def build_paper(
    db: Session,
    user_id: int,
    subject_id: int,
    *,
    title: str | None = None,
    question_count: int | None = None,
    duration_mins: int | None = None,
) -> MockTest:
    """Assemble a mock paper from the grading scheme + bank (phrases 34–35)."""
    topics = _subject_topics(db, user_id, subject_id)
    if not topics:
        raise HTTPException(400, "No topics found for this subject — generate topics first")

    total = max(3, min(50, question_count or settings.KB_MOCK_DEFAULT_QUESTIONS))
    duration = max(5, duration_mins or settings.KB_MOCK_DEFAULT_DURATION_MINS)

    # Weight topics by difficulty → question counts.
    weights = [_topic_weight(t) for t in topics]
    total_w = sum(weights) or 1.0
    counts = [max(1, round(total * w / total_w)) for w in weights]
    # Trim to exactly `total` by reducing the heaviest bucket.
    diff = sum(counts) - total
    for i in range(diff):
        counts[counts.index(max(counts))] -= 1

    sections = _unit_sections(db, user_id, subject_id, topics)
    section_questions: dict[int, list[int]] = {s["title"]: [] for s in sections}
    # Assign topics to the first section that shares a unit (or section 0).
    by_unit: dict[int, str] = {}
    for i, t in enumerate(topics):
        unit_title = sections[0]["title"] if sections else "Section 1"
        for s in sections:
            if s["title"] == (f"Unit {i + 1}"):
                unit_title = s["title"]
        by_unit[t.id] = unit_title

    qids: list[int] = []
    generated_ids: set[int] = set()
    for topic, count in zip(topics, counts):
        bank = questions_service.approved_for_topic(db, user_id, topic.id)
        picked = 0
        for q in bank:
            if picked >= count:
                break
            qids.append(q.id)
            picked += 1
        # Generate missing on demand (phrase 35). Default applied by the orchestrator, owner not yet
        # decided: validated generated questions may enter the paper, labelled source=generated; they stay
        # pending, so the approval rule (P6-26) still holds for practice. Invalid candidates are skipped.
        while picked < count:
            generated = questions_service.generate_for_topic(
                db, user_id, topic, count=count - picked, difficulty=topic.difficulty or "M"
            )
            if not generated:
                break
            valid = [q for q in generated if _validated(q)]
            if not valid:
                break
            for q in valid[: count - picked]:
                qids.append(q.id)
                generated_ids.add(q.id)
                picked += 1

    questions = db.query(PracticeQuestion).filter(PracticeQuestion.id.in_(qids)).all()
    q_by_id = {q.id: q for q in questions}
    paper_questions = [
        {"id": q.id, "topic_id": q.topic_id, "question": q.question,
         "options": KbService.json_loads(q.options) or [], "answer": q.answer,
         "explanation": q.explanation, "difficulty": q.difficulty,
         "source": "generated" if q.id in generated_ids else "approved"}
        for q in questions
    ]

    structure = {
        "sections": [
            {"title": s["title"], "question_ids": [qid for qid in qids if q_by_id.get(qid) and by_unit.get(q_by_id[qid].topic_id) == s["title"]]}
            for s in sections
        ],
        "questions": paper_questions,
        # F2: a paper that could not be filled with validated questions says how many short it is.
        "requested": total,
        "short_by": total - len(qids),
    }
    # Fallback: put all questions in section 0 when unit mapping is empty.
    if not any(s["question_ids"] for s in structure["sections"]):
        structure["sections"] = [{"title": "Full Paper", "question_ids": qids}]

    mock = MockTest(
        user_id=user_id,
        subject_id=subject_id,
        title=(title or f"Mock {subject_id}").strip()[:300],
        structure_json=KbService.json_dumps(structure),
        duration_mins=duration,
        status=PENDING,
    )
    db.add(mock)
    db.flush()
    return mock


def start_attempt(db: Session, user_id: int, mock_test_id: int) -> MockTestAttempt:
    """Open a timed attempt, or resume the active one (phrase 36)."""
    mock = _owned_mock(db, user_id, mock_test_id)
    active = (
        db.query(MockTestAttempt)
        .filter(
            MockTestAttempt.user_id == user_id,
            MockTestAttempt.mock_test_id == mock.id,
            MockTestAttempt.finished_at.is_(None),
        )
        .order_by(MockTestAttempt.id.desc())
        .first()
    )
    if active is not None:
        if mock.status == PENDING:
            mock.status = ACTIVE
        db.flush()
        return active
    attempt = MockTestAttempt(user_id=user_id, mock_test_id=mock.id)
    db.add(attempt)
    mock.status = ACTIVE
    db.flush()
    return attempt


def save_progress(
    db: Session,
    user_id: int,
    attempt_id: int,
    answers: dict[int, str],
) -> MockTestAttempt:
    """Persist in-progress answers so a running attempt can be resumed."""
    attempt = db.get(MockTestAttempt, attempt_id)
    if attempt is None or attempt.user_id != user_id:
        raise HTTPException(404, "Attempt not found")
    if attempt.finished_at is not None:
        raise HTTPException(400, "Attempt already submitted")
    attempt.answers = KbService.json_dumps({str(k): str(v) for k, v in (answers or {}).items()})
    db.flush()
    return attempt


def submit_attempt(
    db: Session,
    user_id: int,
    attempt_id: int,
    answers: dict[int, str],
) -> dict:
    """Score an attempt with per-topic analytics (phrases 36–37)."""
    attempt = db.get(MockTestAttempt, attempt_id)
    if attempt is None or attempt.user_id != user_id:
        raise HTTPException(404, "Attempt not found")
    if attempt.finished_at is not None:
        raise HTTPException(400, "Attempt already submitted")

    mock = _owned_mock(db, user_id, attempt.mock_test_id)
    structure = KbService.json_loads(mock.structure_json) or {"questions": []}
    paper_questions = structure.get("questions", [])

    # Normalize submitted answers to {question_id: value}; unknown ids are
    # ignored, and every question in the paper counts toward the total —
    # unanswered questions are simply wrong (H1).
    submitted: dict[int, str] = {}
    for key, value in (answers or {}).items():
        try:
            qid = int(key)
        except (TypeError, ValueError):
            continue
        submitted[qid] = value

    score = 0
    total = 0
    missed: list[int] = []  # wrong or unanswered; they join the practice review queue
    item_results: list[tuple[int, object, bool]] = []  # (question, topic, correct): one event each (P6-05)
    per_topic: dict[int, dict] = {}
    # Numbers are graded by value, not spelling ("1,250.00" == "1250");
    # text answers still need the exact match below.
    from app.services.deeptutor.grading import is_correct_answer

    for q in paper_questions:
        qid = int(q["id"])
        total += 1
        tid = q.get("topic_id")
        bucket = per_topic.setdefault(tid, {"correct": 0, "total": 0})
        bucket["total"] += 1
        selected = submitted.get(qid)
        if selected is None or not str(selected).strip():
            missed.append(qid)
            item_results.append((qid, tid, False))  # timed mock: unanswered is wrong (H1, D6)
            continue
        if is_correct_answer(
            str(selected),
            str(q.get("answer") or ""),
            exact_match=str(selected).strip() == str(q.get("answer") or "").strip(),
        ):
            score += 1
            bucket["correct"] += 1
            item_results.append((qid, tid, True))
        else:
            missed.append(qid)
            item_results.append((qid, tid, False))

    # Server-side duration check (phrase 36): late submissions are flagged.
    late = False
    if attempt.started_at is not None:
        elapsed = (utcnow() - attempt.started_at).total_seconds() / 60.0
        late = elapsed > (mock.duration_mins or settings.KB_MOCK_DEFAULT_DURATION_MINS)

    attempt.answers = KbService.json_dumps({str(k): str(v) for k, v in submitted.items()})
    attempt.score = score
    attempt.total = total
    attempt.per_topic = KbService.json_dumps(per_topic)
    attempt.finished_at = utcnow()
    mock.status = COMPLETED

    # One observed item event per question (P6-05, W4 D-1). Keyed, so a replay cannot double count.
    # The old per-topic aggregate is no longer written; existing rows are not rewritten (D14, D31).
    # F1: log_event writes nothing for a question that is not approved, so such an item is not evidence.
    observed_topics: set[int] = set()
    item_evidence: list[dict] = []
    for qid, tid, correct in item_results:
        event = log_event(
            db, user_id, event_type="quiz",
            topic_id=None if tid is None else int(tid),
            value=1.0 if correct else 0.0,
            source_type="mock_attempt", source_id=attempt.id, evidence_kind="observed",
            event_key=f"mock_item:{attempt.id}:{qid}", question_id=qid,
        )
        counted = event is not None
        # FIX_G R4-2: each item says whether it counts, so the learner can see the unverified ones.
        item_evidence.append({
            "question_id": qid,
            "evidence_status": "approved" if counted else "unverified",
            "counts_toward_mastery": counted,
        })
        if counted and tid is not None:
            observed_topics.add(int(tid))
    from app.services.kb import practice_review as review_service
    from app.services.kb.revision import enter_from_evidence

    # First observed result puts the topic into the revision schedule (P6-13); idempotent per topic.
    for tid in observed_topics:
        enter_from_evidence(db, user_id, tid)
    for qid in missed:
        review_service.enqueue_wrong_answer(db, user_id, qid)
    db.flush()

    return {
        "attempt_id": attempt.id,
        "mock_test_id": mock.id,
        "score": score,
        "total": total,
        "percentage": round(score / total * 100, 1) if total else 0.0,
        "late_submission": late,
        "per_topic": {
            str(tid): bucket for tid, bucket in per_topic.items()
        },
        # FIX_G R4-2: the score is shown; only approved items count toward mastery.
        "item_evidence": item_evidence,
        "unverified_items": sum(1 for row in item_evidence if not row["counts_toward_mastery"]),
        "evidence_note": (
            "Items marked unverified are not approved questions: they are scored for this attempt "
            "but do not count toward mastery."
        ),
    }


def _owned_mock(db: Session, user_id: int, mock_test_id: int) -> MockTest:
    mock = db.get(MockTest, mock_test_id)
    if mock is None or mock.user_id != user_id:
        raise HTTPException(404, "Mock test not found")
    return mock


def mock_dict(mock: MockTest) -> dict:
    """Public shape of a mock paper (answers stay server-side until submit)."""
    structure = KbService.json_loads(mock.structure_json) or {}
    return {
        "id": mock.id,
        "subject_id": mock.subject_id,
        "title": mock.title,
        "duration_mins": mock.duration_mins,
        "status": mock.status,
        "sections": structure.get("sections", []),
        "question_count": len(structure.get("questions", [])),
        "requested_count": structure.get("requested"),
        "short_by": structure.get("short_by", 0),
        # Exam-run surface: id/topic/question/options/difficulty/source only — the
        # answer + explanation are stripped so the frontend can't leak them.
        "questions": [
            {k: q[k] for k in ("id", "topic_id", "question", "options", "difficulty", "source") if k in q}
            for q in structure.get("questions", [])
        ],
        "created_at": mock.created_at.isoformat() if mock.created_at else None,
    }


def attempt_dict(attempt: MockTestAttempt, mock: MockTest | None = None) -> dict:
    if mock is None:
        from sqlalchemy.orm import object_session

        session = object_session(attempt)
        if session is not None:
            mock = session.get(MockTest, attempt.mock_test_id)
    remaining_secs: int | None = None
    if attempt.finished_at is not None:
        remaining_secs = 0
    elif mock is not None and attempt.started_at is not None:
        duration_secs = (mock.duration_mins or settings.KB_MOCK_DEFAULT_DURATION_MINS) * 60
        elapsed = (utcnow() - attempt.started_at).total_seconds()
        remaining_secs = max(0, int(duration_secs - elapsed))
    return {
        "id": attempt.id,
        "mock_test_id": attempt.mock_test_id,
        "started_at": attempt.started_at.isoformat() if attempt.started_at else None,
        "finished_at": attempt.finished_at.isoformat() if attempt.finished_at else None,
        "score": attempt.score,
        "total": attempt.total,
        "per_topic": KbService.json_loads(attempt.per_topic) or {},
        # Saved in-progress answers + server-side clock for resume (M7).
        "answers": KbService.json_loads(attempt.answers) or {},
        "remaining_secs": remaining_secs,
    }


__all__ = [
    "build_paper",
    "start_attempt",
    "save_progress",
    "submit_attempt",
    "mock_dict",
    "attempt_dict",
]
