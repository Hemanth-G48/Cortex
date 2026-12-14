"""Chat topic memory — remembers what the student asked about across sessions.

Stored as ``EpisodicMemory`` rows with ``event_type="chat"`` (no new table):
``summary`` holds the collapsed, capped topic text and ``refs`` records the
``{"source": "chat"}`` marker. Only the newest 30 chat rows are kept, and the
recall block injected into the chat prompt is capped at 800 characters.

Owned here (not in ``kb/memory_longterm``) because chat topics are *not*
learned facts: consolidation must never fold them (see
``memory_longterm._unconsolidated``, which excludes ``"chat"`` rows).
"""

from __future__ import annotations

import logging
import re

from sqlalchemy.orm import Session

from app.models import EpisodicMemory
from app.services.kb import KbService

logger = logging.getLogger(__name__)

EVENT_TYPE = "chat"
MAX_TOPIC_CHARS = 160
MIN_TOPIC_CHARS = 12
MAX_ROWS = 30
MAX_BLOCK_CHARS = 800

_WHITESPACE = re.compile(r"\s+")


def _collapse(message: str) -> str:
    """Collapse whitespace runs to single spaces and cap at 160 chars."""
    return _WHITESPACE.sub(" ", message or "").strip()[:MAX_TOPIC_CHARS]


def _chat_rows(db: Session, user_id: int):
    """Newest-first chat rows for the user (id breaks created_at ties)."""
    return (
        db.query(EpisodicMemory)
        .filter(
            EpisodicMemory.user_id == user_id,
            EpisodicMemory.event_type == EVENT_TYPE,
        )
        .order_by(EpisodicMemory.created_at.desc(), EpisodicMemory.id.desc())
        .all()
    )


def remember(db: Session, user_id: int, message: str) -> bool:
    """Store ``message`` as a chat topic. Returns True when a row was stored.

    Collapses whitespace, keeps 160 characters, skips topics under 12
    characters, replaces an identical older topic, and keeps only the newest
    30 chat rows. Commits. Any failure is logged and swallowed — a memory
    failure must never break the chat — so callers may invoke this bare or
    wrapped; the router wraps it defensively as well.
    """
    try:
        topic = _collapse(message)
        if len(topic) < MIN_TOPIC_CHARS:
            return False
        rows = _chat_rows(db, user_id)
        # An identical older topic is replaced (delete + re-insert newest).
        for row in rows:
            if row.summary == topic:
                db.delete(row)
                rows = [r for r in rows if r.id != row.id]
                break
        db.add(
            EpisodicMemory(
                user_id=user_id,
                event_type=EVENT_TYPE,
                summary=topic,
                refs=KbService.json_dumps({"source": "chat"}),
            )
        )
        db.flush()
        # Keep only the newest MAX_ROWS chat rows (drop the oldest excess).
        rows = _chat_rows(db, user_id)
        for row in rows[MAX_ROWS:]:
            db.delete(row)
        db.commit()
        return True
    except Exception:  # noqa: BLE001 — memory must never break the chat
        logger.warning("chat memory remember() failed", exc_info=True)
        try:
            db.rollback()
        except Exception:  # noqa: BLE001
            pass
        return False


def recall(db: Session, user_id: int, skip: set[str] | None = None) -> str:
    """Recall block of earlier topics, newest first, or ``""`` when empty.

    ``skip`` holds topics already present in the history turns being sent
    (compared after the same collapse) so they are not repeated. The block
    never exceeds 800 characters.
    """
    try:
        skip_topics = {_collapse(s) for s in (skip or set())}
        topics: list[str] = []
        for row in _chat_rows(db, user_id):
            topic = _collapse(row.summary or "")
            if not topic or topic in skip_topics or topic in topics:
                continue
            topics.append(topic)
        if not topics:
            return ""
        header = "Earlier topics this student asked about:\n"
        lines: list[str] = []
        total = len(header)
        for topic in topics:
            line = f"- {topic}"
            extra = len(line) + (1 if lines else 0)
            if total + extra > MAX_BLOCK_CHARS:
                break
            lines.append(line)
            total += extra
        if lines:
            return header + "\n".join(lines)
        # Even the single newest topic overflows: truncate it to fit.
        budget = MAX_BLOCK_CHARS - len(header) - 2
        if budget <= 0:
            return ""
        return header + "- " + topics[0][:budget]
    except Exception:  # noqa: BLE001 — memory must never break the chat
        logger.warning("chat memory recall() failed", exc_info=True)
        try:
            db.rollback()
        except Exception:  # noqa: BLE001
            pass
        return ""


def list_topics(db: Session, user_id: int) -> list[dict]:
    """Newest-first ``{id, topic, created_at}`` rows for inspection."""
    return [
        {
            "id": row.id,
            "topic": row.summary,
            "created_at": row.created_at.isoformat() if row.created_at else None,
        }
        for row in _chat_rows(db, user_id)
    ]


def clear(db: Session, user_id: int) -> int:
    """Delete every chat row for the user. Returns the number deleted."""
    rows = _chat_rows(db, user_id)
    for row in rows:
        db.delete(row)
    db.commit()
    return len(rows)


__all__ = [
    "EVENT_TYPE",
    "MAX_TOPIC_CHARS",
    "MIN_TOPIC_CHARS",
    "MAX_ROWS",
    "MAX_BLOCK_CHARS",
    "remember",
    "recall",
    "list_topics",
    "clear",
]
