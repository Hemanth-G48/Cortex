"""Storage helpers for ``intel_states`` (Phase 8 keyed state).

Storage only. The suppression rules (fingerprint match, reappearance time) and
the dismiss/restore/accept logic belong to the workstreams that own each
payload (W-C recommendations, W-D risk, W-E plans, W-F preferences).

Callers commit. These helpers only flush.
"""

from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from typing import Any

from sqlalchemy.orm import Session

from app.models.kb.intel_state import IntelState


def _now() -> datetime:
    """Naive UTC, matching the other SQLite timestamps in this app."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


def fingerprint(evidence: Any) -> str:
    """sha256 of canonical JSON. Same evidence in the same shape gives the same hash."""
    canonical = json.dumps(evidence, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def get_state(db: Session, user_id: int, kind: str, item_key: str) -> IntelState | None:
    return (
        db.query(IntelState)
        .filter(IntelState.user_id == user_id, IntelState.kind == kind, IntelState.item_key == item_key)
        .first()
    )


def put_state(
    db: Session,
    user_id: int,
    kind: str,
    item_key: str,
    *,
    status: str,
    fingerprint: str | None = None,
    payload: Any = None,
    reevaluate_after: datetime | None = None,
) -> IntelState:
    """Insert or update the row for (user, kind, item_key)."""
    row = get_state(db, user_id, kind, item_key)
    if row is None:
        row = IntelState(user_id=user_id, kind=kind, item_key=item_key)
        db.add(row)
    row.status = status
    row.fingerprint = fingerprint
    row.payload_json = None if payload is None else json.dumps(payload, default=str)
    row.reevaluate_after = reevaluate_after
    row.updated_at = _now()
    db.flush()
    return row


def delete_state(db: Session, user_id: int, kind: str, item_key: str) -> bool:
    row = get_state(db, user_id, kind, item_key)
    if row is None:
        return False
    db.delete(row)
    db.flush()
    return True


def pending_rows(db: Session, user_id: int, kind: str) -> list[IntelState]:
    return (
        db.query(IntelState)
        .filter(IntelState.user_id == user_id, IntelState.kind == kind, IntelState.status == "pending")
        .order_by(IntelState.id)
        .all()
    )


def payload_of(row: IntelState) -> Any:
    return None if row.payload_json is None else json.loads(row.payload_json)
