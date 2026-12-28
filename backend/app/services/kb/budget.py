"""Phase 4 shared generation budget (``KB_DAILY_GEN_LIMIT``).

Every real LLM generation across Phase 4 features meters against one per-user
daily cap. The deterministic fallback paths never record a row, so
``AI_ENABLED=false`` (or offline use) is budget-exempt — mirroring the
``SUMMARY_DAILY_LIMIT`` demo exemption.

Usage: check ``budget_allows(db, user_id)`` *before* spending a generation,
then call ``record_generation(db, user_id, kind)`` after a successful real LLM
call (not after a fallback).
"""

from __future__ import annotations

import logging

from sqlalchemy.orm import Session

from app.config import settings
from app.models import KbGenerationLog
from app.services.kb import utcnow

logger = logging.getLogger(__name__)

# Kinds recorded by Phase 4/5/6 features (mirrors KbGenerationLog.kind values).
GEN_KINDS = (
    "summary", "explain", "quiz", "flashcards", "quality", "split",
    # Phase 5 (Subject Management Core, Ideas 41–50)
    "syllabus", "topics", "dependencies", "difficulty", "outcomes",
    # Phase 6 (Study Planning & Execution, Ideas 51–60)
    "plan", "subtasks",
    # Phase 7 (AI Tutor & Assessment, Ideas 61–70)
    "tutor", "doubt", "practice", "mocks", "interview", "grading",
    "mistake", "skills",
    # Phase 8 (Personalization & Learning Memory, Ideas 71–80)
    "contradiction", "suggestions", "adapt", "personalized_explain",
    # Book Knowledge Gap Analyzer (per-chapter concept refinement).
    "book",
    # Wave 2 — Writer (Feature 4a): one real LLM call per generated draft.
    "writer",
    # Phase 5 W6b-1: interactive LLM calls that were previously not metered.
    "rerank", "rewrite", "tags", "metadata",
    # X-meter: user-initiated model calls that were previously unmetered (routers/ai.py).
    "complete", "insights", "chat",
    # Background indexing (own cap, KB_BACKGROUND_GEN_LIMIT). Never counted against
    # the interactive cap; see BACKGROUND_KINDS.
    "index_concepts", "index_tags", "index_metadata",
    # Phase 9 (Autonomous Student Life OS, P9-06): one optional model intent call
    # for the NL path under the closed workflow enum (§2.8 step 2), off when no
    # provider is available. Metered like every other interactive kind.
    "workflow",
)

# Kinds written by background indexing. The interactive cap ignores them, and they
# have their own cap. Default for that cap is applied by the orchestrator (see config).
BACKGROUND_KINDS = ("index_concepts", "index_tags", "index_metadata")


def _day_start():
    return utcnow().replace(hour=0, minute=0, second=0, microsecond=0)


def _count_today(db: Session, user_id: int, *, kinds_in=None, kinds_not_in=None) -> int:
    query = db.query(KbGenerationLog).filter(
        KbGenerationLog.user_id == user_id,
        KbGenerationLog.created_at >= _day_start(),
    )
    if kinds_in is not None:
        query = query.filter(KbGenerationLog.kind.in_(kinds_in))
    if kinds_not_in is not None:
        query = query.filter(KbGenerationLog.kind.notin_(kinds_not_in))
    return query.count()


def generation_budget(db: Session, user_id: int) -> dict:
    """Per-user daily interactive generation meter (``KB_DAILY_GEN_LIMIT``).

    Background indexing kinds are excluded: they have their own cap.
    """
    count = _count_today(db, user_id, kinds_not_in=BACKGROUND_KINDS)
    limit = settings.KB_DAILY_GEN_LIMIT
    return {
        "today": count,
        "limit": limit,
        "remaining": max(0, limit - count),
    }


def budget_allows(db: Session, user_id: int, amount: int = 1) -> bool:
    """True when ``amount`` more interactive generations fit in today's cap."""
    return generation_budget(db, user_id)["remaining"] >= amount


def background_budget(db: Session, user_id: int) -> dict:
    """Per-user daily background indexing meter (``KB_BACKGROUND_GEN_LIMIT``)."""
    count = _count_today(db, user_id, kinds_in=BACKGROUND_KINDS)
    limit = settings.KB_BACKGROUND_GEN_LIMIT
    return {
        "today": count,
        "limit": limit,
        "remaining": max(0, limit - count),
    }


def background_allows(db: Session, user_id: int, amount: int = 1) -> bool:
    """True when ``amount`` more background generations fit in today's background cap."""
    return background_budget(db, user_id)["remaining"] >= amount


def background_gate(db: Session, user_id: int, *, background: bool) -> bool:
    """Whether an index-time model call may run. Interactive calls are never gated here.

    When the background cap is spent, the caller uses its deterministic fallback. The
    fallback is logged and nothing is raised.
    """
    if not background:
        return True
    if background_allows(db, user_id):
        return True
    logger.info(
        "background generation cap reached for user %s (%s/day); indexing uses its "
        "deterministic fallback",
        user_id, settings.KB_BACKGROUND_GEN_LIMIT,
    )
    return False


def _caller_owns_transaction(db: Session) -> bool:
    """True when the session's SQLite connection already has an open transaction.

    Mirrors ``services.autonomy.audit._in_transaction``: SQLAlchemy's
    ``Session.in_transaction()`` becomes true on any prior SELECT (autobegin)
    while pysqlite has not emitted BEGIN yet, so the DBAPI connection's own
    ``in_transaction`` flag is the signal that a real SQLite transaction (a
    caller-owned unit) is open.
    """
    try:
        conn = db.connection()
        if conn.engine.dialect.name != "sqlite":
            return bool(db.in_transaction())
        raw = conn.connection.dbapi_connection
        return bool(getattr(raw, "in_transaction", False))
    except Exception:  # noqa: BLE001 - detached/mock session: treat as standalone
        return False


def record_generation(db: Session, user_id: int, kind: str) -> None:
    """Record one real LLM generation against the daily cap.

    Standalone KB callers keep the best-effort meter: the row is flushed and a
    meter failure is swallowed with a rollback so the meter never breaks the
    flow. When the caller already owns a transaction (a write unit or raw
    SQLite transaction is open) the insert joins that unit: the meter never
    rolls back the owner's pending work, and a flush error propagates so the
    owner can retry or roll back the whole unit (F6).
    """
    if kind not in GEN_KINDS:
        kind = "summary"
    caller_owned = _caller_owns_transaction(db)
    db.add(KbGenerationLog(user_id=user_id, kind=kind))
    if caller_owned:
        db.flush()
        return
    try:
        db.flush()
    except Exception:  # noqa: BLE001 — standalone budget meter must never break the flow
        db.rollback()


def record_model_answer(db: Session, user_id: int, kind: str, *, background: bool = False) -> None:
    """Record one model answer under its interactive kind, or its ``index_*`` kind."""
    record_generation(db, user_id, f"index_{kind}" if background else kind)
