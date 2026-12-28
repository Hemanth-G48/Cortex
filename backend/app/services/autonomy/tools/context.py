"""Tool adapter: Second Brain context bundle (PHASE9 §2.7 Daily Startup, L0)."""

from __future__ import annotations

from app.services.autonomy.tools.common import verify_result
from app.services.kb import context as context_service


def handle_context_bundle(db, ctx, payload) -> dict:
    """``context.bundle`` (L0) — the Phase 8 context bundle, read only."""
    return context_service.build_bundle(db, ctx.user_id)


def verify_context_bundle(db, ctx, payload, result) -> dict:
    """Read-back: the bundle carries its ``sources`` sections and an active-subject key."""
    result = result or {}
    sections = result.get("sources") if isinstance(result, dict) else None
    names = sorted(sections.keys()) if isinstance(sections, dict) else []
    observed = {
        "has_sources": isinstance(sections, dict),
        "section_count": len(names),
        "has_active_subject_key": "active_subject" in result,
    }
    expected = {"has_sources": True, "section_count": len(names), "has_active_subject_key": True}
    ok = observed["has_sources"] and observed["has_active_subject_key"] and observed["section_count"] > 0
    return verify_result(expected, observed, ok=ok)
