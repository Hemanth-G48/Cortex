"""Shared small helpers for the Phase 9 P9-B tool adapters.

Tool handlers and their verify/compensation functions follow one shape:

* ``handle_<tool>(db, ctx, payload) -> dict`` runs the adapter and returns a
  JSON-serialisable result. Handlers never commit and never touch
  ``workflow_runs.status`` (runs.py is the sole writer, A-13); ``policy``
  passes a commit-suppressed session so the side effect, the ``action_audit``
  row and the step status share one transaction (A-14).
* ``verify_<tool>(db, ctx, payload, result) -> {expected, observed, ok}`` is the
  read-back check (§2.3 step 8). It only reads.
* ``compensate_<tool>(db, ctx, payload, result) -> dict`` restores the pre-state
  for an L2/L3 entry (Gate 9). It only runs inside policy.compensate's
  transaction.

``handle_*`` functions are referenced from ``policy.py`` only (the AST choke
point test enforces it).
"""

from __future__ import annotations

import json
from datetime import date
from typing import Any

from app.services.kb.day_window import local_today


def parse_json(value: Any, default: Any = None) -> Any:
    if isinstance(value, str):
        try:
            return json.loads(value)
        except (ValueError, TypeError):
            return default
    return default if value is None else value


def date_or_today(value: Any) -> date:
    if value is None:
        return local_today()
    if isinstance(value, date):
        return value
    return date.fromisoformat(str(value))


def iso(value: Any) -> str | None:
    if value is None:
        return None
    if hasattr(value, "isoformat"):
        return value.isoformat()
    return str(value)


def verify_result(expected: Any, observed: Any, ok: bool | None = None) -> dict[str, Any]:
    """Build the recorded read-back object ``{expected, observed, ok}``."""
    if ok is None:
        ok = bool(expected == observed)
    return {"expected": expected, "observed": observed, "ok": bool(ok)}


def short(text: Any, limit: int = 200) -> str:
    return str(text or "")[:limit]


__all__ = ["date_or_today", "iso", "local_today", "parse_json", "short", "verify_result"]
