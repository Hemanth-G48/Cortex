"""Idea 97 / P8-02 — the one recommendation list.

Candidates come from the unified context (``context.build_sources``) and the
Phase 6 learner state: study topics (``next_action``), exam and overdue
deadlines, a workload check against the user's budget, unfinished projects,
Second Brain notes (keyword retrieval), and the older revisit, read and practice
candidates. Each item carries action, reason, evidence, priority, expected
benefit, estimated minutes, deadline, confidence and an expiry or reevaluation
condition (report 2.3). Dismissals, restores and acceptances are stored in
``intel_states`` and hide an item only while its evidence fingerprint is
unchanged and its reappearance time has not come.

Deterministic: no LLM call, so it works without AI and under KB_LOCAL_ONLY.
Note titles are untrusted text; they are shown as labels and never executed.
"""

from __future__ import annotations

import hashlib
import logging
import re
from datetime import date, datetime, time, timedelta

from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.services.kb.day_window import local_today
from app.config import settings
from app.models import (
    Assignment,
    Course,
    Exam,
    KbDocument,
    KbEdge,
    Project,
    Task,
    Topic,
    UserMemory,
)
from app.models.kb.intel_state import IntelState
from app.schemas.intel import RecommendationItem
from app.services.project_progress import task_counts
from app.services.kb import ai_log as ai_log_service
from app.services.kb import context as context_service
from app.services.kb import next_action as next_action_service
from app.services.kb import revision as revision_service
from app.services.kb import utcnow
from app.services.kb.intel_state import add_state_if_absent, delete_state, payload_of, put_state
from app.services.kb.mastery import WEAK_LIST_STATES, gates_for_topics, mastery_by_topic
from app.services.kb.preferences import preference_view

logger = logging.getLogger(__name__)

# Domain labels (phrase 62). ``deadline`` is the Phase 8 addition (report 2.3).
DOMAINS = ("study", "revisit", "read", "practice")
# Emitted domains that a preference switch covers under an older group name (W-A2).
PREF_GROUP = {"project": "study", "workload": "deadline"}
# Confidence multiplier when any evidence is stale. Shortcut: a fixed halving, owner to calibrate.
STALE_CONFIDENCE_FACTOR = 0.5
# Fixed per-source confidences for candidates without a stored gate. Shortcut: owner to calibrate.
CONF_NOTE_MATCH = 0.5
CONF_MEMORY = 0.5
CONF_PRACTICE = 0.5
CONF_PROJECT = 0.5
CONF_CONFLICT = 0.5
# Priority of an unfinished project and of a keyword note match. Shortcut: fixed, no urgency evidence.
PRIORITY_PROJECT = 0.4
PRIORITY_NOTE = 0.5
# Deadline priority runs from the window edge (floor) to overdue (1.0). Shortcut: lateness saturates at a year, owner to calibrate.
DEADLINE_PRIORITY_FLOOR = 0.9
OVERDUE_SATURATION_DAYS = 365
# Covered states for an accepted topic to count as completed (the Phase 6 gate decides "cleared").
COVERED_STATES = ("proficient", "strong")
# Action verbs per legacy domain.
LEGACY_ACTION = {
    "study": "Study {t}",
    "revisit": "Revisit note: {t}",
    "read": "Read {t}",
    "practice": "Practise {t}",
}


# --------------------------------------------------------------------------- #
# Legacy candidate pool (kept for the Phase 6 tests and the ranking formula)
# --------------------------------------------------------------------------- #


def candidates(db: Session, user_id: int, *, limit: int = 8, apply_dismissals: bool = True) -> list[dict]:
    """Ranked cross-domain candidates with explainable reasons (phrases 62–64)."""
    pool = _legacy_pool(db, user_id, apply_dismissals=apply_dismissals)
    pool.sort(key=lambda c: (-c["score"], c["id"]))
    return pool[:limit]


def _legacy_pool(db: Session, user_id: int, *, apply_dismissals: bool) -> list[dict]:
    weights = settings.kb_recommendation_weights
    pool = (
        _study_candidates(db, user_id, apply_dismissals=apply_dismissals)
        + _revisit_candidates(db, user_id)
        + _read_candidates(db, user_id)
        + _practice_candidates(db, user_id)
    )
    for c in pool:
        c["score"] = round(
            weights.get("urgency", 0.4) * c["urgency"]
            + weights.get("weakness", 0.3) * c["weakness"]
            + weights.get("readiness", 0.3) * c["readiness"],
            4,
        )
    return pool


_ID_LIKE = re.compile(r"^[0-9a-f-]{16,}$", re.I)


def _human_title(title: str | None, fallback: str) -> str:
    """A title a person can read. A stored id or hash (an upload with no filename keeps its uuid) or a blank title gets the fallback."""
    text = (title or "").strip()
    return fallback if not text or _ID_LIKE.match(text) else text


def _base(domain: str, target_id: int, title: str) -> dict:
    return {
        "id": f"{domain}:{target_id}",
        "domain": domain,
        "target": target_id,
        "title": title,
        "reason": "",
        "urgency": 0.0,
        "weakness": 0.5,
        "readiness": 0.5,
    }


def _iso(value) -> str | None:
    return value.isoformat() if value is not None else None


# --------------------------------------------------------------------------- #
# Candidate sources (phrase 62)
# --------------------------------------------------------------------------- #


def _study_candidates(db: Session, user_id: int, *, apply_dismissals: bool = True) -> list[dict]:
    """Study-next topics from the Phase 6 recommender. Every surface reads this one source (R5)."""
    out: list[dict] = []
    pool = next_action_service.ranked_pool(db, user_id, apply_dismissals=apply_dismissals)[:5]
    for rec in pool:
        c = _base("study", rec["topic_id"], rec["topic_name"])
        c["weakness"] = 1.0 - rec["reasons"].get("weakness", 0.5)
        c["urgency"] = max(
            rec["reasons"].get("due_reviews", 0.0),
            rec["reasons"].get("exam_proximity", 0.0),
            rec["reasons"].get("concept_gaps", 0.0),
        )
        c["readiness"] = 1.0 if rec.get("ready") else 0.3
        c["reason"] = _study_reason(rec)
        c["reason_text"] = rec.get("reason_text") or c["reason"]
        c["confidence"] = rec["confidence"] or 0.0
        c["expected_minutes"] = rec.get("session_length_mins") or 0
        c["expected_text"] = f"Improves {rec['topic_name']} readiness (estimate)"
        c["facts"] = rec["facts"]
        c["evidence_sources"] = rec["evidence_sources"]
        c["exam"] = rec.get("exam")
        c["state"] = rec["state"]
        out.append(c)
    return out


def _study_reason(rec: dict) -> str:
    reasons = rec.get("reasons") or {}
    bits = []
    if reasons.get("due_reviews", 0) > 0:
        bits.append("has due reviews")
    if reasons.get("concept_gaps", 0) > 0:
        bits.append("has knowledge gaps")
    if reasons.get("exam_proximity", 0) > 0:
        bits.append("exam is near")
    if reasons.get("weakness", 0) > 0.5:
        bits.append("mastery is low")
    return "because " + (" and ".join(bits) or "it's the highest-scoring topic")


def _revisit_candidates(db: Session, user_id: int) -> list[dict]:
    """Revisit notes: concepts the user has met but not anchored (strength>0)."""
    from app.models import KbConcept

    rows = (
        db.query(UserMemory, KbConcept, KbDocument)
        .join(KbConcept, KbConcept.id == UserMemory.concept_id)
        .join(
            KbEdge,
            (KbEdge.target_concept_id == UserMemory.concept_id)
            & (KbEdge.relation == "MENTIONS")
            & (KbEdge.user_id == user_id),
        )
        .join(KbDocument, KbDocument.id == KbEdge.source_document_id)
        .filter(
            UserMemory.user_id == user_id,
            KbDocument.user_id == user_id,
            UserMemory.strength > 0,
            UserMemory.strength < settings.kb_memory_anchor_min,
        )
        .order_by(UserMemory.strength.asc())
        .all()
    )
    # Dedupe by document — one concept may be mentioned by several notes.
    seen_docs: set[int] = set()
    out: list[dict] = []
    for mem, concept, doc in rows:
        if doc.id in seen_docs:
            continue
        seen_docs.add(doc.id)
        c = _base("revisit", doc.id, _human_title(doc.title, "Untitled note"))
        c["weakness"] = 1.0 - (mem.strength or 0.0)
        c["urgency"] = 1.0 - (mem.strength or 0.0)
        c["readiness"] = 1.0  # user has met the concept
        c["reason"] = f"because you've seen '{concept.canonical_name}' but haven't anchored it yet"
        c["confidence"] = CONF_MEMORY
        c["facts"] = {"strength": round(mem.strength or 0.0, 2)}
        c["evidence_sources"] = [[f"kb_documents:{doc.id}", _iso(doc.updated_at or doc.created_at), f"Note: {c['title']}"]]
        out.append(c)
        if len(out) >= 4:
            break
    return out


def _read_candidates(db: Session, user_id: int) -> list[dict]:
    """Read: documents without a cached summary (fresh material)."""
    from app.models import KbSummary

    summarized = {
        s.document_id
        for s in db.query(KbSummary).filter(KbSummary.user_id == user_id).all()
    }
    docs = (
        db.query(KbDocument)
        .filter(
            KbDocument.user_id == user_id,
            KbDocument.status != "deleted",
        )
        .order_by(KbDocument.updated_at.desc())
        .limit(20)
        .all()
    )
    out: list[dict] = []
    for doc in docs:
        if doc.id in summarized:
            continue
        c = _base("read", doc.id, _human_title(doc.title, "Untitled note"))
        c["weakness"] = 0.5
        c["urgency"] = 0.6
        c["readiness"] = 1.0
        c["reason"] = "because it's a new note you haven't summarized yet"
        c["confidence"] = 1.0  # the note exists; no inference involved
        c["facts"] = {"summarized": False}
        c["evidence_sources"] = [[f"kb_documents:{doc.id}", _iso(doc.updated_at or doc.created_at), f"Note: {c['title']}"]]
        out.append(c)
    return out[:3]


def _practice_candidates(db: Session, user_id: int) -> list[dict]:
    """Practice: weak topics with approved/pending practice questions."""
    from app.models import PracticeQuestion

    topics = (
        db.query(Topic)
        .filter(Topic.user_id == user_id, Topic.status.in_(("pending", "confirmed")))
        .all()
    )
    mastery = mastery_by_topic(db, user_id, [t.id for t in topics])
    due = {d["topic_id"] for d in revision_service.due_reviews(db, user_id, on=local_today())}
    out: list[dict] = []
    for topic in topics:
        m = mastery.get(topic.id, {})
        if m.get("state") not in WEAK_LIST_STATES:
            continue
        has_questions = (
            db.query(PracticeQuestion)
            .filter(
                PracticeQuestion.user_id == user_id,
                PracticeQuestion.topic_id == topic.id,
                PracticeQuestion.status == "approved",
            )
            .count()
            > 0
        )
        if not has_questions:
            continue
        c = _base("practice", topic.id, topic.name)
        c["weakness"] = 1.0 - m.get("score", 0.0)
        c["urgency"] = 0.8 if topic.id in due else 0.4
        c["readiness"] = 0.9
        c["reason"] = "because this weak topic has a ready practice set"
        c["confidence"] = CONF_PRACTICE
        c["facts"] = {"classification": m.get("state")}
        c["evidence_sources"] = [[f"topics:{topic.id}", _iso(topic.mastery_updated_at), f"Topic: {topic.name}"]]
        out.append(c)
    return out[:3]


# --------------------------------------------------------------------------- #
# Phase 8 candidates from the unified context
# --------------------------------------------------------------------------- #


def _deadline_priority(days: int, window: int) -> float:
    """Strictly falls with days to due, so each overdue day outranks the one before and overdue outranks due today."""
    pressure = (window - max(days, -OVERDUE_SATURATION_DAYS)) / (window + OVERDUE_SATURATION_DAYS)
    return round(DEADLINE_PRIORITY_FLOOR + (1 - DEADLINE_PRIORITY_FLOOR) * pressure, 4)


def _deadline_candidates(db: Session, user_id: int, sources: dict, today: date) -> list[dict]:
    """Assignments and exams that are due or overdue inside the window. Conflicting dates are flagged, not picked."""
    window = settings.KB_INTEL_DEADLINE_WINDOW_DAYS
    refs = {item["source"]: item for item in sources["assignments"]["items"]}
    a_ids = [int(s.split(":", 1)[1]) for s in refs if s.startswith("assignments:")]
    e_ids = [int(s.split(":", 1)[1]) for s in refs if s.startswith("exams:")]
    assignments = db.query(Assignment).filter(Assignment.id.in_(a_ids)).all() if a_ids else []
    exams = db.query(Exam).filter(Exam.id.in_(e_ids)).all() if e_ids else []
    course_ids = {r.course_id for r in [*assignments, *exams] if r.course_id}
    credits = dict(db.query(Course.id, Course.credits).filter(Course.id.in_(course_ids)).all()) if course_ids else {}
    out: list[dict] = []
    for kind, row in [("assignment", a) for a in assignments] + [("exam", e) for e in exams]:
        source = f"{'assignments' if kind == 'assignment' else 'exams'}:{row.id}"
        item = refs.get(source)
        due = row.due_date if kind == "assignment" else row.date
        if item is None or due is None:
            continue
        days = (due - today).days
        if days > window:
            continue
        conflicts = bool(item.get("conflicts"))
        if days < 0:
            reason = f"because it was due {-days} day(s) ago and is not completed"
        elif days == 0:
            reason = "because it is due today" if kind == "assignment" else "because the exam is today"
        else:
            reason = f"because it is due in {days} day(s)" if kind == "assignment" else f"because the exam is in {days} day(s)"
        reason += "; ranked by urgency (days to due, overdue first, then course credits)"
        if conflicts:
            reason += "; another record gives a different date, so confirm it"
        title = row.title
        out.append(
            {
                "id": f"deadline:{source}",
                "domain": "deadline",
                "target": source,
                "title": title,
                "action": f"Finish {title}" if kind == "assignment" else f"Prepare for {title}",
                "reason": reason,
                "reason_text": reason,
                "priority": _deadline_priority(days, window),
                "tiebreak": credits.get(row.course_id) or 0,
                "confidence": CONF_CONFLICT if conflicts else 1.0,
                "deadline": datetime.combine(due, time(23, 59)),
                "expected_minutes": (getattr(row, "time_estimate", None) or 0) if kind == "assignment" else 0,
                "expected_text": f"Keeps {title} from slipping past {due.isoformat()} (estimate)",
                "facts": {"kind": kind, "due": due.isoformat(), "conflict": conflicts},
                "evidence_sources": [[source, _iso(row.updated_at), item["label"]]],
                "score": 0.0,
            }
        )
    out += _workload_candidates(db, user_id, assignments, refs, today, window)
    return out


def _workload_candidates(db: Session, user_id: int, assignments, refs: dict, today: date, window: int) -> list[dict]:
    """Due work in the window whose known estimates exceed the user's daily budget times the days covered.

    Only user-entered estimates count; nothing is invented for items without one.
    """
    days = window + 1
    due = [a for a in assignments if a.due_date is not None and (a.due_date - today).days <= window]
    known = [a for a in due if a.time_estimate]
    if not known:
        return []
    budget_per_day = preference_view(db, user_id)["values"]["max_daily_study_minutes"]
    budget = budget_per_day * days
    total = sum(a.time_estimate for a in known)
    if total <= budget:
        return []
    return [
        {
            "id": f"deadline:workload:{today.isoformat()}",
            "domain": "workload",
            "target": f"workload:{today.isoformat()}",
            "title": f"Work due in the next {days} days",
            "action": f"Re-plan the next {days} days",
            "reason": (
                f"because {total} minutes of estimated work are due within {days} days, "
                f"above your {budget} minute budget ({budget_per_day} a day)"
            ),
            "reason_text": "",
            "priority": 0.7,
            "confidence": round(len(known) / len(due), 2),
            "deadline": None,
            "expected_minutes": total,
            "expected_text": f"Spreads {total} estimated minutes across {days} days (estimate)",
            "facts": {"total": total, "budget": budget, "known": len(known), "due": len(due)},
            "evidence_sources": [[f"assignments:{a.id}", _iso(a.updated_at), refs[f"assignments:{a.id}"]["label"]] for a in known],
            "score": 0.0,
        }
    ]


def _project_candidates(db: Session, user_id: int, sources: dict) -> list[dict]:
    """Unfinished projects from the context's task group. Domain ``project``; ids stay ``study:project:<id>``."""
    ids = [int(i["source"].split(":", 1)[1]) for i in sources["tasks"]["items"] if i["source"].startswith("projects:")]
    if not ids:
        return []
    rows = db.query(Project).filter(Project.id.in_(ids), Project.user_id == user_id).all()
    out: list[dict] = []
    for p in rows:
        open_tasks = task_counts(db, [p.id]).get(p.id, (0, 0))[1]
        source = f"projects:{p.id}"
        status = p.status or "Not started"
        out.append(
            {
                "id": f"study:project:{p.id}",
                "domain": "project",
                "target": source,
                "title": p.name,
                "action": f"Continue {p.name}",
                "reason": f"because project {p.name} is {status} with {open_tasks} open task(s)",
                "reason_text": "",
                "priority": PRIORITY_PROJECT,
                "confidence": CONF_PROJECT,
                "deadline": datetime.combine(p.deadline, time(23, 59)) if p.deadline else None,
                "expected_minutes": 0,
                "expected_text": f"Moves {p.name} forward (estimate)",
                "facts": {"kind": "project", "status": status, "open_tasks": open_tasks},
                "evidence_sources": [[source, _iso(p.updated_at), f"Project: {p.name}"]],
                "score": PRIORITY_PROJECT,
            }
        )
    return out[:3]


def _note_candidates(db: Session, user_id: int, queries: list[str], seen: set[str]) -> list[dict]:
    """Second Brain notes that match a deadline or weak-topic title (keyword retrieval, no LLM)."""
    out: list[dict] = []
    for query in queries[:2]:
        section = context_service.retrieve_notes(db, user_id, query, limit=1)
        for item in section.get("items", []):
            doc_id = item["source"].split(":", 1)[1]
            key = f"revisit:{doc_id}"
            if key in seen:
                continue
            seen.add(key)
            title = _human_title(item["label"].removeprefix("Note: "), "Untitled note")
            reason = f"because your note matches '{query}'"
            out.append(
                {
                    "id": key,
                    "domain": "revisit",
                    "target": int(doc_id),
                    "title": title,
                    "action": f"Revisit note: {title}",
                    "reason": reason,
                    "reason_text": reason,
                    "priority": PRIORITY_NOTE,
                    "confidence": CONF_NOTE_MATCH,
                    "deadline": None,
                    "expected_minutes": 0,
                    "expected_text": "Brings the matching note into your revision (estimate)",
                    "facts": {"query": query},
                    "evidence_sources": [[item["source"], item.get("as_of"), item["label"]]],
                    "score": PRIORITY_NOTE,
                }
            )
    return out


# --------------------------------------------------------------------------- #
# The unified list
# --------------------------------------------------------------------------- #


def _legacy_item(c: dict) -> dict:
    """Give a Phase 6 pool candidate the fields the unified list needs."""
    c.setdefault("facts", {"kind": c["domain"]})
    c.setdefault("evidence_sources", [[f"{c['domain']}:{c['target']}", None, c["title"]]])
    c.setdefault("confidence", 0.5)
    c.setdefault("expected_minutes", 0)
    c.setdefault("reason_text", c["reason"])
    c.setdefault("expected_text", f"Moves {c['title']} forward (estimate)")
    c.setdefault("deadline", None)
    c.setdefault("exam", None)
    c.setdefault("state", None)
    c.setdefault("action", LEGACY_ACTION[c["domain"]].format(t=c["title"]))
    c["priority"] = min(1.0, max(0.0, c["score"]))
    return c


def _all_items(db: Session, user_id: int, today: date) -> list[dict]:
    """Every current candidate, before dismissals and the cap. Each has ``id``, ``facts``, ``evidence_sources``
    and ``fingerprint`` (report 2.3)."""
    sources = context_service.build_sources(db, user_id)
    pool = [_legacy_item(c) for c in _legacy_pool(db, user_id, apply_dismissals=False)]
    items = pool + _deadline_candidates(db, user_id, sources, today) + _project_candidates(db, user_id, sources)
    queries = [i["title"] for i in items if i["id"].startswith("deadline:assignments:")]
    queries += [c["title"] for c in pool if c["domain"] == "study"]
    seen = {i["id"] for i in items}
    items += _note_candidates(db, user_id, queries, seen)
    for item in items:
        next_action_service.with_fingerprint(item)
    return items


def _payload(item: dict, now: datetime, prefs_minutes: int, ttl_days: int) -> dict | None:
    """RecommendationItem dict, or None when the candidate cannot be shown with its evidence."""
    evidence = []
    for source, as_of_iso, label in item["evidence_sources"]:
        as_of = datetime.fromisoformat(as_of_iso) if as_of_iso else None
        evidence.append(
            {"source": source, "as_of": as_of, "freshness": context_service._freshness(as_of), "label": label}
        )
    if not evidence:
        return None
    confidence = item["confidence"]
    if any(e["freshness"] == "stale" for e in evidence):
        confidence *= STALE_CONFIDENCE_FACTOR
    deadline = item.get("deadline")
    expires = now + timedelta(days=ttl_days)
    if deadline is not None and now < deadline < expires:
        expires = deadline
    payload = {
        "id": item["id"],
        "domain": item["domain"],
        "action": item["action"],
        "title": item["title"],
        "reason": item["reason"],
        "reason_text": item.get("reason_text") or item["reason"],
        "evidence": evidence,
        "priority": round(min(1.0, max(0.0, item["priority"])), 4),
        "rank": 1,
        "expected_benefit": {"text": item["expected_text"], "estimate": True},
        "estimated_minutes": int(item.get("expected_minutes") or prefs_minutes),
        "deadline": deadline,
        "confidence": round(min(1.0, max(0.0, confidence)), 4),
        "expires_at": expires,
        "reevaluate_when": "deadline_passed" if deadline is not None else "evidence_changed",
    }
    try:
        model = RecommendationItem.model_validate(payload)
    except Exception:  # noqa: BLE001
        logger.warning("recommendation %s dropped: payload incomplete", item["id"], exc_info=True)
        return None
    out = model.model_dump(mode="json")
    # Earlier clients read these fields; they stay for compatibility.
    out.update(
        {
            "target": item.get("target"),
            "urgency": item.get("urgency", 0.0),
            "weakness": item.get("weakness", 0.0),
            "readiness": item.get("readiness", 0.0),
            "score": item.get("score", 0.0),
            "fingerprint": item["fingerprint"],
        }
    )
    return out


def _ranked(db: Session, user_id: int, *, cap: int | None) -> list[dict]:
    """Ranked payloads after dismissals, the domain preference and expiry. ``cap=None`` keeps them all."""
    now = utcnow()
    view = preference_view(db, user_id)
    # Only a domain the user switched off explicitly is honoured; inferred or unknown values are not applied.
    off = (
        set(view["values"]["recommendation_domains_off"])
        if view["provenance"]["recommendation_domains_off"]["source"] == "explicit"
        else set()
    )
    # Preference switches are the four learning groups. A project belongs to "study" and a workload to "deadline".
    items = [i for i in _all_items(db, user_id, local_today()) if PREF_GROUP.get(i["domain"], i["domain"]) not in off]
    items = next_action_service.apply_suppression(db, user_id, items, now)
    items.sort(key=lambda i: (-i["priority"], -i.get("tiebreak", 0), i["id"]))
    minutes = view["values"]["session_length_mins"]
    ttl = settings.KB_INTEL_RECOMMENDATION_EXPIRY_DAYS
    payloads = [p for p in (_payload(i, now, minutes, ttl) for i in items) if p is not None]
    return payloads if cap is None else payloads[:cap]


def list_recommendations(db: Session, user_id: int, *, limit: int = 5, commit_impressions: bool = False) -> dict:
    """The single recommendation list: dismissals, the domain preference, the cap and expiry all applied.

    Serving it logs an impression per item (once per fingerprint and day). ``commit_impressions`` persists that
    now; a GET route passes True, a caller mid-turn does not.
    """
    payloads = _ranked(db, user_id, cap=min(limit, settings.KB_INTEL_RECOMMENDATION_CAP))
    for rank, p in enumerate(payloads, start=1):
        p["rank"] = rank
    record_impressions(db, user_id, payloads, commit=commit_impressions)
    return {"items": payloads, "total": len(payloads), "weights": settings.kb_recommendation_weights}


def next_items(db: Session, user_id: int, *, limit: int = 1, commit_impressions: bool = False) -> list[dict]:
    """GET /api/kb/recommend/next, derived from the unified list (R5).

    Only topic items come back: the card reads ``ready``, ``blocked_by`` and ``reasons``, which only a topic has.
    A topic keeps every key ``next_action.recommend`` returned (its values win), and the unified fields are added
    to it, so existing clients read the same values as before.
    """
    topics = {
        f"study:{rec['topic_id']}": rec
        for rec in next_action_service.ranked_pool(db, user_id, apply_dismissals=True)
    }
    out: list[dict] = []
    for item in _ranked(db, user_id, cap=None):
        rec = topics.get(item["id"])
        if rec is None:
            continue
        legacy = {k: v for k, v in rec.items() if k not in next_action_service.INTERNAL_KEYS}
        out.append({**{k: v for k, v in item.items() if k not in legacy}, **legacy})
        if len(out) == limit:
            break
    for rank, row in enumerate(out, start=1):
        row["rank"] = rank
    record_impressions(db, user_id, out, commit=commit_impressions)
    return out


IMPRESSION_KIND = "impression"


def _impression_key(item_id: str, fingerprint: str, day: str) -> str:
    return hashlib.sha256(f"{item_id}|{fingerprint}|{day}".encode("utf-8")).hexdigest()


def record_impressions(
    db: Session, user_id: int, items: list[dict], *, day: date | None = None, commit: bool = False
) -> int:
    """Log that these items were served: one row per item, fingerprint and day. Repeat reads add nothing.

    Flushes only unless ``commit`` is set: a caller mid-turn (the tutor) keeps its own transaction boundary, and a
    GET route asks for ``commit`` so its impressions persist. Returns the number of new rows.
    """
    day_str = (day or local_today()).isoformat()
    try:
        written = 0
        for item in items:
            key = _impression_key(item["id"], item["fingerprint"], day_str)
            written += add_state_if_absent(
                db, user_id, IMPRESSION_KIND, key,
                status="shown", fingerprint=item["fingerprint"], payload={"item": item["id"], "day": day_str},
            )
        if written and commit:
            db.commit()
    except SQLAlchemyError:
        # Best-effort: a GET route must still serve its list. Only a route that owns the transaction (commit) may
        # roll back; a mid-turn caller keeps its own transaction and sees the error.
        if not commit:
            raise
        db.rollback()
        logger.warning("recommendation impressions not logged for user %s", user_id, exc_info=True)
        return 0
    return written


# --------------------------------------------------------------------------- #
# State: dismiss, restore, accept, completion (P8-09 inputs)
# --------------------------------------------------------------------------- #


def _find_current(db: Session, user_id: int, item_id: str) -> dict | None:
    for item in _all_items(db, user_id, local_today()):
        if item["id"] == item_id:
            return item
    return None


def _expires_for(item: dict, now: datetime) -> datetime:
    expires = now + timedelta(days=settings.KB_INTEL_RECOMMENDATION_EXPIRY_DAYS)
    deadline = item.get("deadline")
    if deadline is not None and now < deadline < expires:
        expires = deadline
    return expires


def _store(db: Session, user_id: int, item: dict, status: str) -> dict:
    row = put_state(
        db,
        user_id,
        next_action_service.SUPPRESS_KIND,
        item["id"],
        status=status,
        fingerprint=item["fingerprint"],
        payload={"evidence": [s[0] for s in item["evidence_sources"]]},
        reevaluate_after=_expires_for(item, utcnow()),
    )
    return _state_result(row)


def dismiss(db: Session, user_id: int, item_id: str) -> dict:
    """Hide a current item until its evidence changes or it expires. Raises LookupError when it is not current."""
    item = _find_current(db, user_id, item_id)
    if item is None:
        raise LookupError(item_id)
    return _store(db, user_id, item, "dismissed")


def restore(db: Session, user_id: int, item_id: str) -> dict:
    """Remove the dismissal or acceptance. The item comes back at once if it is still a candidate."""
    delete_state(db, user_id, next_action_service.SUPPRESS_KIND, item_id)
    return {
        "kind": next_action_service.SUPPRESS_KIND,
        "item_key": item_id,
        "status": "active",
        "fingerprint": None,
        "reevaluate_after": None,
    }


def dismissed(db: Session, user_id: int, now: datetime | None = None) -> list[dict]:
    """Dismissals that still hide a current item, by the list's own rule (status, fingerprint, time).

    Lets the owner restore an item after a reload. The item's title and reevaluation condition come
    from the current candidate, so the list shows exactly what the list endpoint hides.
    """
    now = now or utcnow()
    rows = next_action_service.suppressing_rows(db, user_id)
    out = []
    for item in _all_items(db, user_id, local_today()):
        row = rows.get(item["id"])
        if row is None or row.status != "dismissed" or not next_action_service.is_suppressed(row, item["fingerprint"], now):
            continue
        out.append({
            "id": item["id"],
            "title": item["title"],
            "domain": item["domain"],
            "dismissed_at": _iso(row.updated_at),
            "reevaluate_after": _iso(row.reevaluate_after),
            "reevaluate_when": "deadline_passed" if item.get("deadline") is not None else "evidence_changed",
        })
    out.sort(key=lambda d: d["dismissed_at"] or "", reverse=True)
    return out


def _state_result(row: IntelState) -> dict:
    return {
        "kind": row.kind,
        "item_key": row.item_key,
        "status": row.status,
        "fingerprint": row.fingerprint,
        "reevaluate_after": row.reevaluate_after,
    }


def record_feedback(db: Session, user_id: int, item_id: str, action: str) -> dict:
    """Log accept/skip feedback (phrase 66) and store it: skip dismisses, accept records acceptance.

    The item must be a current candidate to store state; otherwise only the log row is written.
    """
    action = (action or "skip").lower()
    if action not in ("accept", "skip"):
        raise ValueError("action must be accept|skip")
    # Look the item up before any write: the note search runs on its own engine connection, and a write
    # still pending on this session is lost when it runs (CONTRACT REQUEST for W-B, see the W-C log).
    item = _find_current(db, user_id, item_id)
    feedback = 1 if action == "accept" else -1
    ai_log_service.log_event(
        db, user_id,
        feature="recommend",
        request=item_id,
        response=action,
        feedback=feedback,
    )
    if item is not None:
        _store(db, user_id, item, "accepted" if action == "accept" else "dismissed")
    return {"ok": True, "item_id": item_id, "action": action}


def _rate(part: int, whole: int) -> float | None:
    return round(part / whole, 4) if whole else None


def outcome_counts(db: Session, user_id: int) -> dict:
    """Counts and rates for P8-09.

    ``shown`` is the number of distinct items served at least once (impression rows). ``acceptance_rate`` and
    ``dismissal_rate`` divide by ``shown``, and their numerators count shown items only, so they stay in [0, 1].
    ``completion_rate`` is completed over accepted. A rate is None while its denominator is 0.

    Completion is derived, not stored: an accepted item counts as completed when a source it was built from
    is now completed (assignment, task, project) or its topic is covered and cleared.
    """
    shown = {
        (payload_of(r) or {}).get("item")
        for r in db.query(IntelState).filter(IntelState.user_id == user_id, IntelState.kind == IMPRESSION_KIND)
    }
    shown.discard(None)
    rows = (
        db.query(IntelState)
        .filter(IntelState.user_id == user_id, IntelState.kind == next_action_service.SUPPRESS_KIND)
        .all()
    )
    accepted = [r for r in rows if r.status == "accepted"]
    dismissed = [r for r in rows if r.status == "dismissed"]
    completed = sum(1 for row in accepted if _resolved(db, user_id, (payload_of(row) or {}).get("evidence", [])))
    shown_accepted = sum(1 for r in accepted if r.item_key in shown)
    shown_dismissed = sum(1 for r in dismissed if r.item_key in shown)
    return {
        "shown": len(shown),
        "accepted": len(accepted),
        "completed": completed,
        "dismissed": len(dismissed),
        "acceptance_rate": _rate(shown_accepted, len(shown)),
        "dismissal_rate": _rate(shown_dismissed, len(shown)),
        "completion_rate": _rate(completed, len(accepted)),
    }


def _resolved(db: Session, user_id: int, sources: list[str]) -> bool:
    for source in sources:
        kind, _, raw = source.partition(":")
        if not raw.isdigit():
            continue
        ident = int(raw)
        if kind == "assignments" and db.query(Assignment.id).filter(Assignment.id == ident, Assignment.status == "Completed").first():
            return True
        if kind == "tasks" and db.query(Task.id).filter(Task.id == ident, Task.user_id == user_id, Task.status == "Completed").first():
            return True
        if kind == "projects" and db.query(Project.id).filter(Project.id == ident, Project.user_id == user_id, Project.status == "Completed").first():
            return True
        if kind == "topics":
            topic = db.query(Topic).filter(Topic.id == ident, Topic.user_id == user_id).first()
            gate = gates_for_topics(db, user_id, [topic]).get(topic.id) if topic is not None else None
            if gate and gate["state"] in COVERED_STATES and gate["cleared"]:
                return True
    return False


__all__ = [
    "candidates",
    "dismiss",
    "dismissed",
    "list_recommendations",
    "outcome_counts",
    "record_feedback",
    "restore",
]
