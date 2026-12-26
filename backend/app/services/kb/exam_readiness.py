"""Transparent exam readiness (Phase 6, P6-27, D20). Buckets, never a grade.

``readiness_for_subject`` reads the learner states (P6-08), unmet prerequisites (``next_action._prereqs``), the review
queue (P6-15) and the nearest exam (``forecast._exam_days``). It returns evidence buckets and limitations. It has no
percentage or grade field and writes nothing. ``what_if`` (P6-28) is a pure estimate on that output.

Default applied by the orchestrator, owner not yet decided: the state-to-bucket map, the precedence that puts a topic
with an open prerequisite in ``prerequisite_gaps`` (D18), and the confidence labels.
"""

from __future__ import annotations

from sqlalchemy.orm import Session

from app.models import Course, Topic
from app.models.grade import CourseWeight
from app.services.kb import learner_state, revision
from app.services.kb.forecast import _exam_days
from app.services.kb.next_action import _prereqs

METHOD = "exam-readiness-buckets/v1 (default applied by the orchestrator, owner not yet decided)"
BUCKET_OF_STATE = {
    "not_assessed": "insufficient_evidence",
    "insufficient_evidence": "insufficient_evidence",
    "learning": "weak",
    "developing": "weak",
    "proficient": "strong",
    "strong": "strong",
}
ASSESSED_STATES = ("proficient", "strong", "learning", "developing")
PREREQUISITE_GAPS = "prerequisite_gaps"


def _bucket(state: str | None, unmet: int) -> str:
    """An open prerequisite comes first (D18); otherwise the learner-state label decides."""
    if unmet:
        return PREREQUISITE_GAPS
    return BUCKET_OF_STATE.get(state or "not_assessed", "insufficient_evidence")


def _confidence(assessed: int, total: int, has_evidence: bool, weighting: str) -> str:
    if total == 0 or not has_evidence:
        return "none"
    share = assessed / total
    if share == 1 and weighting == "known":
        return "high"
    return "medium" if share >= 0.5 else "low"


def readiness_buckets(db: Session, user_id: int, topics: list[Topic], states: dict[int, dict]) -> dict[str, list[dict]]:
    """Evidence buckets for one subject's topics. ``states`` maps topic id to its learner-state payload (P6-08).

    Split out so callers that already hold the states (learning analytics) skip the review queue and exam lookups.
    """
    names = {t.id: t.name for t in topics}
    buckets: dict[str, list[dict]] = {b: [] for b in ("strong", "weak", "insufficient_evidence", PREREQUISITE_GAPS)}
    for t in topics:
        own = states.get(t.id, {"state": None, "n_raw": 0, "n_days": 0, "state_reason": ""})
        unmet = sum(1 for pid in _prereqs(db, user_id, t.id) if not states.get(pid, {"cleared": True})["cleared"])
        buckets[_bucket(own.get("state"), unmet)].append({
            "topic_id": t.id,
            "name": names[t.id],
            "state": own.get("state"),
            "n_raw": own.get("n_raw", 0),
            "n_days": own.get("n_days", 0),
            "unmet_prerequisites": unmet,
            "reason": own.get("state_reason", ""),
        })
    return buckets


def readiness_for_subject(db: Session, user_id: int, subject_id: int) -> dict:
    """Readiness buckets for one subject. Read-only; no grade, no percentage."""
    topics = db.query(Topic).filter(Topic.user_id == user_id, Topic.subject_id == subject_id).order_by(Topic.id).all()
    names = {t.id: t.name for t in topics}
    all_states = learner_state.user_states(db, user_id)  # one read for every subject; the review queue needs them too
    states = {s["topic_id"]: s for s in all_states.get(subject_id, [])}
    exam_days = _exam_days(db, user_id, subject_id)
    weighting = "known" if _has_course_weights(db, user_id, subject_id) else "unknown"
    buckets = readiness_buckets(db, user_id, topics, states)

    review = [
        {"topic_id": i["topic_id"], "name": i["topic_name"], "priority": i["priority"],
         "reason": i["priority_reason"], "overdue_days": i["overdue_days"]}
        for i in revision.revision_queue(db, user_id, states=all_states)["due"] if i["topic_id"] in names
    ]

    assessed = sum(1 for s in states.values() if s.get("state") in ASSESSED_STATES)
    has_evidence = any((s.get("n_raw") or 0) > 0 for s in states.values())
    limitations = _limitations(len(topics), assessed, has_evidence, weighting, exam_days)
    return {
        "subject_id": subject_id,
        "method": METHOD,
        "topic_count": len(topics),
        "buckets": buckets,
        "priority_revision": review,
        "days_remaining": exam_days,
        "weighting": weighting,
        "confidence": _confidence(assessed, len(topics), has_evidence, weighting),
        "data_limitations": limitations,
    }


def _has_course_weights(db: Session, user_id: int, subject_id: int) -> bool:
    return db.query(CourseWeight.id).join(Course, Course.id == CourseWeight.course_id).filter(
        Course.user_id == user_id,
        Course.curriculum_subject_id == subject_id,
        CourseWeight.weight > 0,
    ).first() is not None


def _limitations(total: int, assessed: int, has_evidence: bool, weighting: str, exam_days: int | None) -> list[str]:
    if total == 0:
        return ["no topics for this subject: no readiness buckets"]
    notes = []
    if not has_evidence:
        notes.append("no observed results for this subject: every topic is insufficient evidence")
    elif assessed < total:
        notes.append(f"{total - assessed} of {total} topics have too little observed evidence")
    if weighting == "unknown":
        notes.append("weighting unknown: no course weights recorded for this subject")
    if exam_days is None:
        notes.append("no upcoming exam date: days_remaining is null")
    notes.append("buckets come from observed results only; they are not a prediction of an exam result")
    return notes


WHAT_IF_SCENARIOS = ("complete_due_revision", "less_study_time")
LESS_STUDY_FACTOR = 0.5  # half the slots (P6-28)
# shortcut: one topic per unit of study time is an assumption, not calibrated; upgrade when slot data is modelled.
WHAT_IF_ASSUMPTION = "one topic per unit of study time (default applied by the orchestrator, owner not yet decided)"


def what_if(readiness: dict, scenario: str) -> dict:
    """Labelled estimate on a readiness result (P6-28). Pure: nothing is read from or written to the database."""
    if scenario not in WHAT_IF_SCENARIOS:
        raise ValueError(f"unknown what-if scenario: {scenario!r}")
    base = {"estimate": True, "persisted": False, "scenario": scenario, "method": readiness["method"]}
    if scenario == "complete_due_revision":
        return {**base, "reviews_cleared": len(readiness["priority_revision"]), "buckets_changed": [],
                "note": "a completed review is not observed evidence (D3), so buckets do not move"}
    needing = sum(len(readiness["buckets"][b]) for b in ("weak", "insufficient_evidence", PREREQUISITE_GAPS))
    reachable = int(needing * LESS_STUDY_FACTOR)
    return {**base, "topics_needing_work": needing, "reachable": reachable,
            "out_of_reach": needing - reachable, "assumption": WHAT_IF_ASSUMPTION}


__all__ = ["readiness_for_subject", "what_if", "WHAT_IF_SCENARIOS"]
