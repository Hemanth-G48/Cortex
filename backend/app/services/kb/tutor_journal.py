"""F1 — save a Tutor session to the Learning Journal.

One ``JournalEntry`` per tutor session, found again by the tag ``tutor-session:<id>``
(the existing ``tags`` column; no schema change). The summary is plain, deterministic
text built from the stored messages: no model call, no external service.
"""

from __future__ import annotations

import re

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.models import JournalEntry, TutorMessage, TutorSession
from app.services.kb import KbService
from app.services.kb.day_window import local_day, local_today

MAX_QUESTIONS = 10
MAX_TAKEAWAYS = 8
MAX_NOTES = 10
_SENTENCE_END = re.compile(r"(?<=[.!?])\s+")


def _clip(text: str, limit: int) -> str:
    flat = " ".join(text.split())
    return flat if len(flat) <= limit else flat[: limit - 1].rstrip() + "…"


def _first_sentence(text: str) -> str:
    return _SENTENCE_END.split(" ".join(text.split()), maxsplit=1)[0]


def _note_titles(sources_json: str | None) -> list[str]:
    titles = []
    for src in KbService.json_loads(sources_json) or []:
        title = (src.get("title") or src.get("source_path") or "").strip()
        if title and title not in titles:
            titles.append(title)
    return titles


def build_summary(session_id: int, messages: list[TutorMessage]) -> str:
    questions = [m.content for m in messages if m.role == "user"]
    answers = [m.content for m in messages if m.role == "assistant"]
    notes: list[str] = []
    for m in messages:
        if m.role == "assistant":
            notes.extend(t for t in _note_titles(m.sources) if t not in notes)
    topic = _clip(questions[0], 80) if questions else "Tutor conversation"
    lines = [f"Tutor session {session_id}: {topic}", "", "Questions asked:"]
    lines += [f"- {_clip(q, 200)}" for q in questions[:MAX_QUESTIONS]]
    lines += ["", "Key takeaways:"]
    lines += [f"- {_clip(_first_sentence(a), 240)}" for a in answers[:MAX_TAKEAWAYS]]
    if notes:
        lines += ["", "Cited notes:"] + [f"- {t}" for t in notes[:MAX_NOTES]]
    return "\n".join(lines)


def _find_entry(db: Session, user_id: int, tag: str) -> JournalEntry | None:
    # LIKE narrows the rows; the exact token check stops tutor-session:10 matching session 1.
    rows = (
        db.query(JournalEntry)
        .filter(JournalEntry.user_id == user_id, JournalEntry.tags.like(f"%{tag}%"))
        .order_by(JournalEntry.id)
        .all()
    )
    return next((r for r in rows if tag in [t.strip() for t in (r.tags or "").split(",")]), None)


def save_session_to_journal(db: Session, user_id: int, session_id: int) -> tuple[JournalEntry, bool]:
    """Create or refresh the journal entry for one of the caller's tutor sessions.

    Returns ``(entry, created)``. The caller commits.
    """
    session = db.get(TutorSession, session_id)
    if session is None or session.user_id != user_id:
        raise HTTPException(404, "Tutor session not found")
    messages = (
        db.query(TutorMessage)
        .filter(TutorMessage.session_id == session_id, TutorMessage.user_id == user_id)
        .order_by(TutorMessage.id)
        .all()
    )
    if not messages:
        raise HTTPException(400, "This tutor session has no messages to save yet.")
    content = build_summary(session_id, messages)
    tag = f"tutor-session:{session_id}"
    entry = _find_entry(db, user_id, tag)
    if entry is not None:
        entry.content = content
        db.flush()
        return entry, False
    entry_date = local_day(session.created_at) if session.created_at else local_today()
    entry = JournalEntry(user_id=user_id, date=entry_date, content=content, tags=tag)
    db.add(entry)
    db.flush()
    return entry, True
