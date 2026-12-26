"""Phase 6 "what should I study right now" engine (Idea 59), extended in
Phase 8 (Idea 75) to cross-subject scope.

Scores every confirmed/pending topic on readiness (prerequisites mastered),
weakness (the learner state and its confidence; P6-12), due reviews, concept gaps (Group 2), exam proximity, and
subject coverage. Blocked topics (an unmastered prerequisite) are never
recommended — the missing prerequisite is offered instead (phrase 84). The
weights live in ``settings.kb_recommend_weights`` (phrase 43) and the user's
preferred session length shapes the suggested duration (phrase 50).
"""

from __future__ import annotations

from datetime import date

from sqlalchemy.orm import Session

from app.config import settings
from app.models import Exam, Topic, TopicDependency
from app.services.kb.gaps import _topic_concept_index, concept_gaps
from app.services.kb.mastery import gates_for_topics
from app.services.kb.preferences import get_preferences
from app.services.kb.revision import due_reviews

# Concept-gap scores above this saturate the normalized gap factor at 1.0.
GAP_NORM_DENOM = 0.5
# P6-12 (W4 R2): weakness comes from the learner state and its confidence, never from study time or
# self-ratings. The numbers are a default applied by the orchestrator, owner not yet decided.
# An unassessed topic is uncertain, not weak and not strong, so it sits at UNCERTAIN_WEAKNESS; an
# assessed state is blended toward that value by how little evidence backs it.
UNCERTAIN_WEAKNESS = 0.7
STATE_WEAKNESS = {"learning": 1.0, "developing": 0.6, "proficient": 0.3, "strong": 0.0}
# A topic counts as subject "coverage" in these learner states.
COVERED_STATES = frozenset({"proficient", "strong"})
# F6: a covered topic is not recommended as filler at this confidence or higher. Default applied by the
# orchestrator, owner not yet decided (same 0.6 as the E05 "false recommendation" check).
COVERED_CONFIDENCE = 0.6
# F5: fixed machine-readable reason codes on every recommendation (the UI and the metric classify on these).
# A proficient or strong topic below COVERED_CONFIDENCE is recommended because its evidence gate is open.
REASON_BLOCKED = "blocked_by_prerequisite"
REASON_DEFERRED = "blocked_by_deferred_prerequisite"
REASON_LOW_CONFIDENCE = "evidence_below_threshold"
REASON_WEAK = "weak_state"
# F2: a covered qualitative prerequisite (concept/design) that blocks a dependent. Accuracy cannot clear it; only a
# manual mark does (an explanation check is not built yet), so it is recommended for that, not skipped as covered.
REASON_NEEDS_CHECK = "needs_explanation_check"
RECOMMEND_REASON_CODES = frozenset(
    {REASON_BLOCKED, REASON_DEFERRED, REASON_LOW_CONFIDENCE, REASON_WEAK, REASON_NEEDS_CHECK}
)
QUALITATIVE_CLEAR_HINT = (
    "Clear it with Mark mastered on the mastery map (an explanation check is not available yet)."
)


def _prereqs(db: Session, user_id: int, topic_id: int) -> list[int]:
    return [
        d.prereq_topic_id
        for d in db.query(TopicDependency)
        .filter(
            TopicDependency.user_id == user_id,
            TopicDependency.postreq_topic_id == topic_id,
        )
        .all()
    ]


def _unmet(gates: dict[int, dict], prereq_ids: list[int]) -> list[int]:
    """Prerequisites whose evidence gate is still open (a passing score is not enough)."""
    return [pid for pid in prereq_ids if not gates.get(pid, {"cleared": True})["cleared"]]


def _gap_scores(db: Session, user_id: int) -> dict[int, float]:
    """topic_id -> best concept-gap score (0 when the topic has no gap)."""
    gaps = {g["concept_id"]: g for g in concept_gaps(db, user_id, limit=100)}
    if not gaps:
        return {}
    out: dict[int, float] = {}
    for tid, concept_ids in _topic_concept_index(db, user_id).items():
        scores = [gaps[c]["score"] for c in concept_ids if c in gaps]
        if scores:
            out[tid] = max(scores)
    return out


def _weakness(gate: dict) -> float:
    """0..1 need for study from the learner state: confidence x state weakness + the rest x uncertainty."""
    base = STATE_WEAKNESS.get(gate["state"])
    if base is None:  # not_assessed, insufficient_evidence
        return UNCERTAIN_WEAKNESS
    confidence = gate["confidence"]
    return confidence * base + (1.0 - confidence) * UNCERTAIN_WEAKNESS


def _reason(gate: dict, unmet: list[int], gates: dict[int, dict], names: dict[int, str]) -> str:
    """One fixed-template sentence: what blocks the topic, else why the state is what it is."""
    if unmet:
        # D18 (W4 D-3, default applied by the orchestrator, owner not yet decided): a deferred
        # prerequisite keeps its dependents blocked until the learner reopens it.
        deferred = [p for p in unmet if gates[p]["deferred"]]
        if deferred:
            return "Waiting on deferred prerequisite: " + ", ".join(names.get(p, f"topic {p}") for p in deferred)
        text = "Waiting on prerequisite: " + ", ".join(names.get(p, f"topic {p}") for p in unmet)
        # F2: a qualitative prerequisite cannot clear on accuracy, so the text says what does.
        if any(_qualitative_open(gates[p]) for p in unmet):
            text += ". " + QUALITATIVE_CLEAR_HINT
        return text
    return gate["state_reason"]


def _qualitative_open(gate: dict) -> bool:
    """A concept/design topic (no accuracy threshold) whose gate is still open."""
    return gate.get("threshold") is None and not gate.get("cleared")


def _reason_code(gate: dict, unmet: list[int], gates: dict[int, dict]) -> str:
    """F5: why the topic is recommended, as a code. Blocked first, then the covered-but-unconfirmed case."""
    if unmet:
        return REASON_DEFERRED if any(gates[p]["deferred"] for p in unmet) else REASON_BLOCKED
    if gate["state"] in COVERED_STATES:  # only reached below COVERED_CONFIDENCE (higher ones are skipped)
        return REASON_LOW_CONFIDENCE
    return REASON_WEAK


def _reason_text(code: str, gate: dict, reason: str) -> str:
    if code == REASON_LOW_CONFIDENCE:
        return (
            f"{gate['state'].capitalize()} at confidence {(gate['confidence'] or 0.0):.2f}, "
            f"below {COVERED_CONFIDENCE:.2f}: practise to confirm it."
        )
    return reason


def _needs_check_text(gate: dict, dependents: list[str]) -> str:
    """F2: covered, but a qualitative topic is cleared only by a manual mark; says which dependents it releases."""
    return (
        f"{gate['state'].capitalize()} at confidence {(gate['confidence'] or 0.0):.2f}, but a qualitative topic "
        f"is cleared only by a manual mark. Clearing it releases: {', '.join(dependents)}. "
        f"{QUALITATIVE_CLEAR_HINT}"
    )


def _subject_coverage(gates: dict[int, dict], topics: list[Topic]) -> dict[int, float]:
    """subject_id -> fraction of its topics in a covered learner state."""
    total: dict[int, int] = {}
    covered: dict[int, int] = {}
    for t in topics:
        total[t.subject_id] = total.get(t.subject_id, 0) + 1
        if gates[t.id]["state"] in COVERED_STATES:
            covered[t.subject_id] = covered.get(t.subject_id, 0) + 1
    return {sid: covered.get(sid, 0) / total for sid, total in total.items()}


def _exam_days(db: Session, subject_ids: set[int]) -> dict[int, int]:
    """subject_id -> days until the nearest upcoming exam (excluded when none)."""
    out: dict[int, int] = {}
    for subject_id in subject_ids:
        exams = (
            db.query(Exam)
            .filter(Exam.course_id == subject_id, Exam.date >= date.today())
            .order_by(Exam.date.asc())
            .all()
        )
        if exams:
            out[subject_id] = max(1, (exams[0].date - date.today()).days)
    return out


def recommend(
    db: Session,
    user_id: int,
    subject_ids: list[int] | None = None,
    *,
    limit: int = 3,
    gates: dict[int, dict] | None = None,
    states: dict[int, list[dict]] | None = None,
) -> list[dict]:
    """Top cross-subject recommendations with explainable reasons (phrase 45).

    Optional ``gates`` (must cover the user's topics and their prerequisites) and ``states`` (``user_states``)
    let a caller that already loaded them skip those reads. Output is the same either way.
    """
    q = db.query(Topic).filter(
        Topic.user_id == user_id,
        Topic.status.in_(("pending", "confirmed")),
    )
    if subject_ids:
        q = q.filter(Topic.subject_id.in_(subject_ids))
    topics = q.all()
    if not topics:
        return []

    topic_ids = [t.id for t in topics]
    prereqs = {t.id: _prereqs(db, user_id, t.id) for t in topics}
    # Prerequisites outside the subject filter still gate their dependents.
    outside = {p for ps in prereqs.values() for p in ps} - set(topic_ids)
    extra = (
        db.query(Topic).filter(Topic.user_id == user_id, Topic.id.in_(outside)).all() if outside else []
    )
    gates = gates_for_topics(db, user_id, topics + extra) if gates is None else gates
    names = {t.id: t.name for t in topics + extra}
    due = {d["topic_id"] for d in due_reviews(db, user_id, on=date.today(), states=states)}
    weights = settings.kb_recommend_weights
    gap_scores = _gap_scores(db, user_id)
    coverage = _subject_coverage(gates, topics)
    exam_days = _exam_days(db, {t.subject_id for t in topics})
    session_mins = get_preferences(db, user_id).get("session_length_mins", 30)

    # F2: an open qualitative prerequisite that blocks dependents, and the dependents it releases.
    released: dict[int, list[str]] = {}
    for t in topics:
        for p in _unmet(gates, prereqs[t.id]):
            if _qualitative_open(gates[p]) and not gates[p]["deferred"]:
                released.setdefault(p, []).append(names.get(t.id, f"topic {t.id}"))

    candidates: list[dict] = []
    for t in topics:
        gate = gates[t.id]
        if gate["deferred"]:
            # GAP-01: a learner-deferred objective is not recommended until resumed.
            continue
        needs_check = t.id in released and gate["state"] in COVERED_STATES
        if gate["state"] in COVERED_STATES and (gate["confidence"] or 0) >= COVERED_CONFIDENCE and not needs_check:
            # F6: already covered, so it is not filler. Read from the same gate the learner-state facade reports.
            continue
        # GAP-01: gate-aware readiness; every prerequisite's evidence gate must be cleared.
        unmet = _unmet(gates, prereqs[t.id])
        ready = not unmet
        readiness = 1.0 if ready else 0.0
        weakness = _weakness(gate)
        due_score = 1.0 if t.id in due else 0.0
        gap_norm = min(1.0, gap_scores.get(t.id, 0.0) / GAP_NORM_DENOM)
        days = exam_days.get(t.subject_id)
        proximity = 1.0 if days is None else max(0.0, 1.0 - days / 30.0)
        coverage_factor = 1.0 - coverage.get(t.subject_id, 0.0)
        score = (
            readiness * weights.get("readiness", 0.25)
            + weakness * weights.get("weakness", 0.2)
            + due_score * weights.get("due_reviews", 0.15)
            + gap_norm * weights.get("concept_gaps", 0.2)
            + proximity * weights.get("exam_proximity", 0.1)
            + coverage_factor * weights.get("subject_coverage", 0.1)
        )
        reason = _reason(gate, unmet, gates, names)
        code = _reason_code(gate, unmet, gates)
        text = _reason_text(code, gate, reason)
        if needs_check and not unmet:
            code = REASON_NEEDS_CHECK
            text = _needs_check_text(gate, released[t.id])
        candidates.append(
            {
                "topic_id": t.id,
                "topic_name": t.name,
                "subject_id": t.subject_id,
                "score": round(score, 4),
                "stage": gate["stage"],
                "state": gate["state"],
                "confidence": gate["confidence"],
                "reason": reason,
                "reason_code": code,
                "reason_text": text,
                "next_action": gate["next_action"],
                "gate_cleared": gate["cleared"],
                "override": gate["override"],
                "gate": {
                    key: gate[key]
                    for key in ("threshold", "score", "n_raw", "n_days", "cleared", "cleared_by", "missing", "reason")
                },
                "ready": ready,
                "blocked_by": unmet,
                "session_length_mins": session_mins,
                "reasons": {
                    "readiness": round(readiness, 2),
                    "weakness": round(weakness, 2),
                    "due_reviews": round(due_score, 2),
                    "concept_gaps": round(gap_norm, 2),
                    "exam_proximity": round(proximity, 2),
                    "subject_coverage": round(coverage_factor, 2),
                },
            }
        )

    # Blocked topics sink to the bottom; only ready topics are recommended
    # unless nothing at all is ready (then the first unready is a fallback hint).
    ready_items = [c for c in candidates if c["ready"]]
    pool = ready_items or candidates
    pool.sort(key=lambda c: c["score"], reverse=True)
    return pool[:limit]
