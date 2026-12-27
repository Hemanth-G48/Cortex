"""Idea 95 — context-aware responses.

``build_bundle`` assembles the per-user context bundle: active subject,
upcoming exams/deadlines, recent topics, question history, session length, and
a memory summary. ``save_override`` lets the user pin values (phrase 44);
``context_prompt_block`` renders the bundle as a compact prompt block so
exam-week vs mid-semester answers differ and deadlines shape prioritization
(phrase 43). The bundle is always per-user (phrase 50).

All derived signals are deterministic (no LLM calls).

``bundle["sources"]`` (P8-01) adds one section per source group. Each section is
``{status, items, as_of, freshness, source_refs}`` and each item carries
``source`` (table:id), ``as_of``, ``freshness``, ``confidence`` (confirmed or
inferred) and ``conflicts``. Every top-level key above is unchanged.
"""

from __future__ import annotations

import logging
from collections import defaultdict
from datetime import date, datetime, time, timedelta

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.services.kb.day_window import local_today
from app.config import settings
from app.models import (
    Assignment,
    ContextOverride,
    Course,
    CurriculumSubject,
    DailyScheduleItem,
    DayReview,
    Exam,
    Grade,
    KbConcept,
    KbDocument,
    LearningEvent,
    Project,
    StudyPlan,
    SubjectProfile,
    Task,
    Topic,
    UserMemory,
    UserPreference,
)
from app.services.kb import KbService, learner_state, study_priority, utcnow
from app.services.kb.preferences import get_preferences

logger = logging.getLogger(__name__)


# --------------------------------------------------------------------------- #
# Override storage (phrase 44)
# --------------------------------------------------------------------------- #


def get_override(db: Session, user_id: int) -> dict:
    row = db.query(ContextOverride).filter(ContextOverride.user_id == user_id).first()
    data = KbService.json_loads(row.data_json) if row else None
    return data or {}


def save_override(db: Session, user_id: int, data: dict) -> dict:
    """Persist user-pinned context fields (active subject)."""
    clean: dict = {}
    if data.get("active_subject_id"):
        try:
            clean["active_subject_id"] = int(data["active_subject_id"])
        except (ValueError, TypeError):
            pass
    if data.get("active_subject_name"):
        clean["active_subject_name"] = str(data["active_subject_name"])[:200]
    row = db.query(ContextOverride).filter(ContextOverride.user_id == user_id).first()
    if row is None:
        row = ContextOverride(user_id=user_id)
        db.add(row)
    row.data_json = KbService.json_dumps(clean)
    row.updated_at = utcnow()
    db.flush()
    return clean


# --------------------------------------------------------------------------- #
# Derivation (phrase 46)
# --------------------------------------------------------------------------- #


def _active_subject(db: Session, user_id: int) -> dict | None:
    """Active subject from the most recent learning event's topic subject.

    Falls back to the most recently confirmed SubjectProfile. Deterministic.
    """
    event = (
        db.query(LearningEvent)
        .filter(LearningEvent.user_id == user_id, LearningEvent.topic_id.is_not(None))
        .order_by(LearningEvent.created_at.desc(), LearningEvent.id.desc())
        .first()
    )
    if event is not None and event.topic_id:
        topic = db.query(Topic).filter(Topic.id == event.topic_id, Topic.user_id == user_id).first()
        if topic is not None and topic.subject_id:
            return {"subject_id": topic.subject_id, "subject_name": _subject_name(db, user_id, topic.subject_id)}
    profile = (
        db.query(SubjectProfile)
        .filter(SubjectProfile.user_id == user_id, SubjectProfile.status == "confirmed")
        .order_by(SubjectProfile.updated_at.desc(), SubjectProfile.id.desc())
        .first()
    )
    if profile is None:
        return None
    sid = profile.curriculum_subject_id
    return {"subject_id": sid, "subject_name": profile.parsed_title or f"subject {sid}"} if sid else None


def _subject_name(db: Session, user_id: int, subject_id: int) -> str:
    from app.models import CurriculumSubject

    row = db.query(CurriculumSubject).filter(CurriculumSubject.id == subject_id).first()
    return row.name if row else f"subject {subject_id}"


def _upcoming_exams(db: Session, user_id: int, limit: int = 5) -> list[dict]:
    """Upcoming exams for the user's subjects.

    ``Exam.course_id`` points at ``courses.id``; subjects are resolved through
    ``Course.curriculum_subject_id`` (Exam → Course → curriculum subject).
    """
    subject_ids = {
        t.subject_id
        for t in db.query(Topic).filter(Topic.user_id == user_id).all()
        if t.subject_id
    }
    if not subject_ids:
        return []
    exams = (
        db.query(Exam)
        .join(Course, Course.id == Exam.course_id)
        .filter(
            Course.curriculum_subject_id.in_(subject_ids),
            Course.user_id == user_id,
            Exam.date >= local_today(),
        )
        .order_by(Exam.date.asc())
        .limit(limit)
        .all()
    )
    return [
        {
            "exam_id": e.id,
            "title": e.title,
            "subject_id": e.course_id,
            "days_until": max(0, (e.date - local_today()).days),
            "date": e.date.isoformat(),
        }
        for e in exams
    ]


def _recent_topics(db: Session, user_id: int, days: int = 14, limit: int = 5) -> list[dict]:
    since = utcnow() - timedelta(days=days)
    topic_ids = [
        e.topic_id
        for e in db.query(LearningEvent)
        .filter(
            LearningEvent.user_id == user_id,
            LearningEvent.topic_id.is_not(None),
            LearningEvent.created_at >= since,
        )
        .order_by(LearningEvent.created_at.desc())
        .all()
    ]
    seen: set[int] = set()
    out: list[dict] = []
    for tid in topic_ids:
        if tid in seen:
            continue
        seen.add(tid)
        topic = db.query(Topic).filter(Topic.id == tid, Topic.user_id == user_id).first()
        if topic is None:
            continue
        out.append({"topic_id": topic.id, "topic_name": topic.name, "subject_id": topic.subject_id})
        if len(out) >= limit:
            break
    return out


def _question_history(db: Session, user_id: int, days: int = 7) -> dict:
    since = utcnow() - timedelta(days=days)
    rows = (
        db.query(LearningEvent.event_type, LearningEvent.value)
        .filter(
            LearningEvent.user_id == user_id,
            LearningEvent.event_type.in_(("quiz", "revision", "practice")),
            LearningEvent.created_at >= since,
        )
        .all()
    )
    total = len(rows)
    accuracy = [max(0.0, min(1.0, float(v or 0.0))) for _t, v in rows]
    return {
        "attempts_7d": total,
        "avg_accuracy_7d": round(sum(accuracy) / len(accuracy), 3) if accuracy else None,
    }


def _memory_summary(db: Session, user_id: int) -> dict:
    rows = db.query(UserMemory).filter(UserMemory.user_id == user_id).all()
    strong = sum(1 for r in rows if (r.strength or 0.0) >= 0.4)
    concepts = db.query(KbConcept).filter(KbConcept.user_id == user_id).count()
    return {"concepts_known": len(rows), "anchors": strong, "concept_rows": concepts}


# --------------------------------------------------------------------------- #
# Source sections (P8-01)
#
# A section is {status, items, as_of, freshness, source_refs}. status "ok"
# means items were found, "empty" means the source was read and had nothing,
# "unavailable" means the read raised. Labels carry names, titles and dates
# only, never note bodies or diary text (untrusted text stays out of the bundle).
# --------------------------------------------------------------------------- #

SECTION_LIMIT = 20


def _as_dt(value) -> datetime | None:
    if value is None:
        return None
    if isinstance(value, datetime):
        return value
    if isinstance(value, date):
        return datetime.combine(value, time.min)
    try:
        return datetime.fromisoformat(str(value))
    except ValueError:
        return None


def _freshness(as_of: datetime | None) -> str:
    """fresh when as_of is within KB_INTEL_STALE_DAYS (the edge itself is fresh); unknown without a timestamp."""
    if as_of is None:
        return "unknown"
    cutoff = utcnow() - timedelta(days=settings.KB_INTEL_STALE_DAYS)
    return "fresh" if as_of >= cutoff else "stale"


def _item(source: str, label: str, confidence: str, as_of: datetime | None = None) -> dict:
    return {
        "source": source,
        "as_of": as_of.isoformat() if as_of else None,
        "freshness": _freshness(as_of),
        "confidence": confidence,
        "label": label,
        "conflicts": [],
    }


def _section(items: list[dict]) -> dict:
    if not items:
        return {"status": "empty", "items": [], "as_of": None, "freshness": "unknown", "source_refs": []}
    stamps = [datetime.fromisoformat(i["as_of"]) for i in items if i["as_of"]]
    freshness = [i["freshness"] for i in items]
    if "stale" in freshness:
        overall = "stale"
    elif all(f == "fresh" for f in freshness):
        overall = "fresh"
    else:
        overall = "unknown"
    return {
        "status": "ok",
        "items": items,
        "as_of": max(stamps).isoformat() if stamps else None,
        "freshness": overall,
        "source_refs": [i["source"] for i in items],
    }


def _unavailable() -> dict:
    return {"status": "unavailable", "items": [], "as_of": None, "freshness": "unknown", "source_refs": []}


def _guarded(name: str, builder, db: Session, user_id: int) -> dict:
    """One unreadable source must not take the whole bundle down: it reports unavailable instead."""
    try:
        return _section(builder(db, user_id))
    except Exception:  # noqa: BLE001
        logger.warning("context source %s unavailable", name, exc_info=True)
        return _unavailable()


def _assignment_items(db: Session, user_id: int) -> list[dict]:
    course_ids = [c.id for c in db.query(Course.id).filter(Course.user_id == user_id).all()]
    if not course_ids:
        return []
    rows = [
        (f"assignments:{a.id}", "Assignment", a.title, a.course_id, a.due_date, a.updated_at)
        for a in db.query(Assignment).filter(Assignment.course_id.in_(course_ids), Assignment.status != "Completed").all()
    ] + [
        (f"exams:{e.id}", "Exam", e.title, e.course_id, e.date, e.updated_at)
        for e in db.query(Exam).filter(Exam.course_id.in_(course_ids), Exam.date >= local_today()).all()
    ]
    rows.sort(key=lambda r: (r[4], r[0]))
    # as_of is the row's updated_at (W-A2). NULL (rows from before the column) means freshness unknown.
    items = [
        _item(src, f"{kind}: {title} due {due.isoformat()}", "confirmed", _as_dt(stamp))
        for src, kind, title, _c, due, stamp in rows
    ]
    # Same normalised title and course, different due dates: flag every row, pick none.
    groups: dict[tuple, list[int]] = defaultdict(list)
    for idx, (_src, _kind, title, course_id, _due, _stamp) in enumerate(rows):
        groups[(" ".join(title.lower().split()), course_id)].append(idx)
    for idxs in groups.values():
        if len({rows[i][4] for i in idxs}) > 1:
            for i in idxs:
                items[i]["conflicts"] = [items[j]["source"] for j in idxs if j != i]
    return items


def _course_items(db: Session, user_id: int) -> list[dict]:
    rows = (
        db.query(Course, CurriculumSubject.name)
        .outerjoin(CurriculumSubject, CurriculumSubject.id == Course.curriculum_subject_id)
        .filter(Course.user_id == user_id)
        .order_by(Course.id)
        .all()
    )
    return [
        _item(
            f"courses:{c.id}", f"Course: {c.title}" + (f" (subject: {name})" if name else ""), "confirmed",
            _as_dt(c.updated_at),
        )
        for c, name in rows
    ]


def _grade_items(db: Session, user_id: int) -> list[dict]:
    rows = (
        db.query(Grade, Course.title)
        .join(Course, Course.id == Grade.course_id)
        .filter(Course.user_id == user_id)
        .order_by(Grade.id.desc())
        .limit(SECTION_LIMIT)
        .all()
    )
    return [
        _item(
            f"grades:{g.id}",
            f"Grade: {g.title} {(g.points_earned or 0):g}/{(g.points_possible or 0):g} in {course_title}",
            "confirmed",
            _as_dt(g.updated_at),  # W-A2: the row's own timestamp; the exam date is not a freshness stamp
        )
        for g, course_title in rows
    ]


def _task_items(db: Session, user_id: int) -> list[dict]:
    tasks = db.query(Task).filter(Task.user_id == user_id, Task.status != "Completed").order_by(Task.id).all()
    projects = db.query(Project).filter(Project.user_id == user_id, Project.status != "Completed").order_by(Project.id).all()
    items = [
        _item(
            f"tasks:{t.id}", f"Task: {t.title}" + (f" due {t.due_date.isoformat()}" if t.due_date else ""),
            "confirmed", _as_dt(t.updated_at),
        )
        for t in tasks
    ]
    items += [
        _item(
            f"projects:{p.id}",
            f"Project: {p.name}" + (f" deadline {p.deadline.isoformat()}" if p.deadline else ""),
            "confirmed",
            _as_dt(p.updated_at),
        )
        for p in projects
    ]
    return items


def _mastery_items(db: Session, user_id: int) -> list[dict]:
    """Learner state from the Phase 6 services. Always inferred; the gate method id is shown."""
    topics = db.query(Topic).filter(Topic.user_id == user_id).order_by(Topic.id).all()
    if not topics:
        return []
    states = learner_state.user_states(db, user_id)
    by_topic = {p["topic_id"]: p for group in states.values() for p in group}
    priority = study_priority.topic_priorities(db, user_id, topics, states=states)
    ranked = sorted(
        ((priority.get(t.id, {"score": 0.0})["score"], t) for t in topics if t.id in by_topic),
        key=lambda pair: -pair[0],
    )
    return [
        _item(
            f"topics:{t.id}",
            f"{t.name}: {by_topic[t.id]['state']} (gate {by_topic[t.id]['method']}, inferred from evidence)",
            "inferred",
            t.mastery_updated_at,
        )
        for _score, t in ranked
    ]


def _activity_items(db: Session, user_id: int) -> list[dict]:
    today = local_today()
    rows = (
        db.query(DailyScheduleItem)
        .filter(
            DailyScheduleItem.user_id == user_id,
            DailyScheduleItem.date >= today - timedelta(days=14),
            DailyScheduleItem.date <= today,
        )
        .order_by(DailyScheduleItem.id)
        .all()
    )
    if not rows:
        return []
    items = [
        _item(
            f"daily_schedule_items:{r.id}",
            f"Goal today: {r.activity} ({'done' if r.done else 'open'})",
            "confirmed",
            _as_dt(r.created_at),
        )
        for r in rows
        if r.date == today
    ][:SECTION_LIMIT]
    done = sum(1 for r in rows if r.done)
    newest = max((_as_dt(r.created_at) for r in rows if r.created_at), default=None)
    items.append(_item(
        "daily_schedule_items:window-14d",
        f"Last 14 days: {done} of {len(rows)} scheduled items done",
        "confirmed",
        newest,
    ))
    return items


def _history_items(db: Session, user_id: int) -> list[dict]:
    today = local_today()
    rows = (
        db.query(DayReview)
        .filter(DayReview.user_id == user_id, DayReview.date >= today - timedelta(days=14), DayReview.date <= today)
        .order_by(DayReview.date.desc(), DayReview.id.desc())
        .limit(SECTION_LIMIT)
        .all()
    )
    return [_item(f"day_reviews:{r.id}", f"Day review for {r.date.isoformat()}", "confirmed", _as_dt(r.created_at)) for r in rows]


def _note_items(db: Session, user_id: int) -> list[dict]:
    base = db.query(KbDocument).filter(KbDocument.user_id == user_id)
    total = base.count()
    if not total:
        return []
    # Columns only: note bodies are never loaded into the bundle.
    rows = (
        db.query(KbDocument.id, KbDocument.title, KbDocument.path_rel, KbDocument.updated_at, KbDocument.created_at)
        .filter(KbDocument.user_id == user_id)
        .order_by(KbDocument.created_at.desc(), KbDocument.id.desc())
        .limit(5)
        .all()
    )
    items = [
        _item(
            f"kb_documents:{r.id}",
            f"Note: {r.title or r.path_rel or f'document {r.id}'}",
            "confirmed",
            _as_dt(r.updated_at or r.created_at),
        )
        for r in rows
    ]
    items.append(_item("kb_documents:count", f"{total} documents in the Second Brain", "confirmed",
                       _as_dt(rows[0].updated_at or rows[0].created_at)))
    return items


def _preference_items(db: Session, user_id: int) -> list[dict]:
    """Stored preferences only. Only fields the user set explicitly are labelled confirmed."""
    row = db.query(UserPreference).filter(UserPreference.user_id == user_id).first()
    if row is None:
        return []
    provenance = KbService.json_loads(row.provenance_json) or {}
    values = get_preferences(db, user_id)
    items = []
    for field in sorted(values):
        if field == "updated_at":
            continue
        entry = provenance.get(field) if isinstance(provenance.get(field), dict) else {}
        origin = entry.get("source", "unknown")
        confirmed = origin == "explicit"
        label = f"{field} = {values[field]}" + ("" if confirmed else f" ({origin}, not confirmed by you)")
        items.append(_item(
            f"user_preferences:{row.id}",
            label,
            "confirmed" if confirmed else "inferred",
            _as_dt(entry.get("updated_at")) or row.updated_at,
        ))
    return items


def _memory_items(db: Session, user_id: int) -> list[dict]:
    summary = _memory_summary(db, user_id)
    if not summary["concepts_known"]:
        return []
    newest = db.query(func.max(UserMemory.updated_at)).filter(UserMemory.user_id == user_id).scalar()
    return [_item(
        "user_memory:summary",
        f"{summary['concepts_known']} concepts known, {summary['anchors']} anchored",
        "inferred",
        _as_dt(newest),
    )]


def _plan_items(db: Session, user_id: int) -> list[dict]:
    plan = db.query(StudyPlan).filter(StudyPlan.user_id == user_id).order_by(StudyPlan.id.desc()).first()
    if plan is None:
        return []
    # A study plan is generated, not typed by the user, so it is never labelled confirmed.
    when = f", exam {plan.exam_date}" if plan.exam_date else ""
    return [_item(f"study_plans:{plan.id}", f"Study plan: {plan.subject}{when}", "inferred", _as_dt(plan.updated_at))]


SOURCE_BUILDERS = (
    ("assignments", _assignment_items),
    ("courses", _course_items),
    ("academic", _grade_items),
    ("tasks", _task_items),
    ("mastery", _mastery_items),
    ("activity", _activity_items),
    ("history", _history_items),
    ("notes", _note_items),
    ("preferences", _preference_items),
    ("memory", _memory_items),
    ("plan", _plan_items),
)


def build_sources(db: Session, user_id: int) -> dict:
    """Every source group as a section. Each group is read on its own; a failure stays inside its group."""
    return {name: _guarded(name, builder, db, user_id) for name, builder in SOURCE_BUILDERS}


def retrieve_notes(db: Session, user_id: int, query: str, limit: int = 5) -> dict:
    """Second Brain retrieval for one query. Keyword only: no LLM, no embeddings, so it works without AI.

    Returns a section (see ``build_sources``) with one item per document, in rank order. It returns
    titles and provenance, never passage text. Any note text a caller reads is untrusted data.
    """
    text = (query or "").strip()
    if not text:
        return _section([])
    try:
        from app.services.kb.search import KbSearcher

        hits = KbSearcher(db, user_id).search(text, mode="keyword", limit=limit * 4).get("items", [])
        doc_ids: list[int] = []
        titles: dict[int, str] = {}
        for hit in hits:
            doc_id = hit.get("document_id")
            if doc_id is None or doc_id in titles:
                continue
            doc_ids.append(doc_id)
            titles[doc_id] = hit.get("title") or f"document {doc_id}"
        doc_ids = doc_ids[:limit]
        stamps = {
            r.id: _as_dt(r.updated_at or r.created_at)
            for r in db.query(KbDocument.id, KbDocument.updated_at, KbDocument.created_at)
            .filter(KbDocument.id.in_(doc_ids), KbDocument.user_id == user_id)
            .all()
        } if doc_ids else {}
        items = [
            _item(f"kb_documents:{doc_id}", f"Note: {titles[doc_id]}", "confirmed", stamps.get(doc_id))
            for doc_id in doc_ids
        ]
        return _section(items)
    except Exception:  # noqa: BLE001
        logger.warning("Second Brain retrieval unavailable", exc_info=True)
        return _unavailable()


# --------------------------------------------------------------------------- #
# Bundle
# --------------------------------------------------------------------------- #


def _study_plan(db: Session, user_id: int) -> dict | None:
    """W5-6: the newest study plan only (summary fields, not the whole plan)."""
    plan = db.query(StudyPlan).filter(StudyPlan.user_id == user_id).order_by(StudyPlan.id.desc()).first()
    if plan is None:
        return None
    return {
        "id": plan.id,
        "subject": plan.subject,
        "exam_date": plan.exam_date,
        "weeks": len(KbService.json_loads(plan.weeks_json) or []),
    }


def _active_course(db: Session, user_id: int, active: dict | None) -> dict | None:
    """W5-6: the user's course for the active subject (shortcut: matched by curriculum subject only)."""
    if not active or not active.get("subject_id"):
        return None
    course = (
        db.query(Course)
        .filter(Course.user_id == user_id, Course.curriculum_subject_id == active["subject_id"])
        .order_by(Course.id)
        .first()
    )
    return {"id": course.id, "title": course.title} if course else None


def build_bundle(db: Session, user_id: int) -> dict:
    """Assemble the full context bundle (phrases 42, 46)."""
    override = get_override(db, user_id)
    active = _active_subject(db, user_id)
    # Override wins over derivation when the user pinned a subject.
    if override.get("active_subject_id"):
        active = {
            "subject_id": int(override["active_subject_id"]),
            "subject_name": override.get("active_subject_name")
            or _subject_name(db, user_id, int(override["active_subject_id"])),
        }
    prefs = get_preferences(db, user_id)
    return {
        "active_subject": active,
        "upcoming_exams": _upcoming_exams(db, user_id),
        "recent_topics": _recent_topics(db, user_id),
        "question_history": _question_history(db, user_id),
        "session_length_mins": prefs.get("session_length_mins", 30),
        "memory": _memory_summary(db, user_id),
        "override": override,
        "study_plan": _study_plan(db, user_id),
        "active_course": _active_course(db, user_id, active),
        "sources": build_sources(db, user_id),
    }


def context_prompt_block(bundle: dict | None) -> str:
    """Compact prompt context block (phrase 43); empty when nothing to say."""
    if not bundle:
        return ""
    lines: list[str] = []
    active = bundle.get("active_subject")
    if active and active.get("subject_name"):
        lines.append(f"- active subject: {active['subject_name']}")
    exams = bundle.get("upcoming_exams") or []
    if exams:
        nearest = exams[0]
        lines.append(
            f"- nearest exam: {nearest['title']} in {nearest['days_until']} day(s)"
        )
        if len(exams) > 1:
            lines.append(f"- {len(exams)} more upcoming exam(s)")
    topics = bundle.get("recent_topics") or []
    if topics:
        names = ", ".join(t["topic_name"] for t in topics[:3])
        lines.append(f"- recently studied: {names}")
    qh = bundle.get("question_history") or {}
    if qh.get("attempts_7d"):
        acc = qh.get("avg_accuracy_7d")
        acc_txt = f", avg accuracy {acc:.0%}" if acc is not None else ""
        lines.append(f"- this week: {qh['attempts_7d']} practice attempts{acc_txt}")
    # At most two extra lines, and only when a source item is stale or its due date conflicts.
    all_items = [i for sec in (bundle.get("sources") or {}).values() for i in (sec or {}).get("items", [])]
    stale = sum(1 for i in all_items if i.get("freshness") == "stale")
    conflicting = sum(1 for i in all_items if i.get("conflicts"))
    if stale:
        lines.append(f"- {stale} context item(s) stale (older than {settings.KB_INTEL_STALE_DAYS} days)")
    if conflicting:
        lines.append(f"- {conflicting} item(s) with conflicting due dates")
    if not lines:
        return ""
    return "Current learner context (shape your answer to this):\n" + "\n".join(lines)


__all__ = [
    "build_bundle",
    "build_sources",
    "retrieve_notes",
    "save_override",
    "get_override",
    "context_prompt_block",
]
