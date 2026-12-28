"""Phase 9 P9-B: append-only action audit and approval history (PHASE9 §2.2, §2.5, §2.12; A-4, A-5, A-14).

Append-only API
---------------
This module only *inserts* ``action_audit`` rows and ``approvals`` history rows;
there is no update or delete function for either table. The approval *state
transition* (A-2 conditional UPDATE) lives in ``policy.py``, not here.

Per-user hash chain (A-4)
-------------------------
* ``seq`` is a 1-based counter unique per user (genesis ``seq`` is 1).
* genesis ``prev_hash`` is 64 zeros.
* ``hash = sha256(prev_hash + canonical_json(row_fields))`` over the immutable
  row content (user_id, seq, run_id, step_id, tool, level, actor, decision,
  outcome, inputs_hash, refs_json, created_at).
* ``append`` opens ``BEGIN IMMEDIATE`` when it starts the transaction itself, so
  two appenders serialise on the SQLite write lock and compute distinct ``seq``
  values (no gaps). Called inside a unit transaction (``policy.invoke_tool``)
  it appends in that transaction, together with the side effect.
* ``verify_chain`` walks from the latest ``audit_chain_anchors`` row and reports
  the first bad ``seq``: an edited row (``hash_mismatch``), a removed row
  (``seq_gap``) or reordered rows (``prev_hash_mismatch``/``hash_mismatch``).
  A writer who recomputes the tail after editing passes: that is the documented
  limit of an unkeyed chain (A-4; owner decision 17 default, no HMAC).
* ``prune_action_audit`` writes an ``audit_chain_anchors`` row BEFORE deleting
  any row, so retention never breaks verification (A-5).

Privacy (§2.12): rows carry ids, booleans, closed-vocabulary values and hashes
only -- never note bodies, prompt text or grades. ``refs_json`` is whatever
small id/metadata mapping the caller passes; the policy layer keeps it to ids,
counts and closed-vocabulary markers.
"""

from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from typing import Any, Mapping

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.models.kb.autonomy import (
    APPROVAL_STATUSES,
    AUDIT_ACTORS,
    AUDIT_DECISIONS,
    AUDIT_OUTCOMES,
    DECIDED_BY_VALUES,
    ActionAudit,
    Approval,
    AuditChainAnchor,
)

#: Genesis ``prev_hash`` for every user's chain (64 zeros, A-4).
GENESIS_PREV_HASH = "0" * 64

#: The fields that are hashed into ``action_audit.hash`` (in canonical JSON).
CHAIN_FIELDS = (
    "user_id",
    "seq",
    "run_id",
    "step_id",
    "tool",
    "level",
    "actor",
    "decision",
    "outcome",
    "inputs_hash",
    "refs_json",
    "created_at",
)


def utcnow() -> datetime:
    """Naive UTC now, matching the rest of the backend (SQLite-friendly)."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


def canonical_json(value: Any) -> str:
    """Canonical JSON: sorted keys, no whitespace, UTF-8 text, dates as strings."""
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, default=str)


def sha256_hex(text_value: str) -> str:
    return hashlib.sha256(text_value.encode("utf-8")).hexdigest()


def chain_hash(prev_hash: str, fields: Mapping[str, Any]) -> str:
    """``sha256(prev_hash + canonical_json(row fields))`` (A-4)."""
    return sha256_hex(prev_hash + canonical_json(dict(fields)))


# ---------------------------------------------------------------------------
# SQLite transaction helpers (BEGIN IMMEDIATE serialises the seq read/write)
# ---------------------------------------------------------------------------


def _in_transaction(db: Session) -> bool:
    """True when the session's SQLite connection already has an open transaction.

    SQLAlchemy's ``Session.in_transaction()`` becomes true on any prior SELECT
    (autobegin) while pysqlite has not emitted BEGIN yet, so the DBAPI
    connection's own ``in_transaction`` flag is the signal that a real SQLite
    transaction is open (a nested BEGIN IMMEDIATE would fail, and a write lock
    is already held).
    """
    conn = db.connection()
    if conn.engine.dialect.name != "sqlite":
        return bool(db.in_transaction())
    raw = conn.connection.dbapi_connection
    return bool(getattr(raw, "in_transaction", False))


def begin_immediate(db: Session) -> bool:
    """Start a ``BEGIN IMMEDIATE`` write transaction unless one is already open.

    Returns True when this call started the transaction (so it also commits or
    rolls it back). Returns False when the caller already owns a transaction;
    the caller then commits or rolls back.
    """
    if _in_transaction(db):
        return False
    db.execute(text("BEGIN IMMEDIATE"))
    return True


# ---------------------------------------------------------------------------
# action_audit writer
# ---------------------------------------------------------------------------


def _row_fields(row: ActionAudit) -> dict[str, Any]:
    created = row.created_at
    return {
        "user_id": row.user_id,
        "seq": row.seq,
        "run_id": row.run_id,
        "step_id": row.step_id,
        "tool": row.tool,
        "level": row.level,
        "actor": row.actor,
        "decision": row.decision,
        "outcome": row.outcome,
        "inputs_hash": row.inputs_hash,
        "refs_json": row.refs_json,
        "created_at": created.isoformat() if created is not None else None,
    }


def latest_anchor(db: Session, user_id: int) -> AuditChainAnchor | None:
    """The most recent prune anchor for ``user_id`` (None when never pruned)."""
    return (
        db.query(AuditChainAnchor)
        .filter(AuditChainAnchor.user_id == user_id)
        .order_by(AuditChainAnchor.seq.desc(), AuditChainAnchor.id.desc())
        .first()
    )


def _tail(db: Session, user_id: int) -> tuple[int, str]:
    """``(seq, hash)`` of the last row in the chain: anchor or row, else genesis."""
    last = (
        db.query(ActionAudit.seq, ActionAudit.hash)
        .filter(ActionAudit.user_id == user_id)
        .order_by(ActionAudit.seq.desc(), ActionAudit.id.desc())
        .first()
    )
    anchor = latest_anchor(db, user_id)
    if anchor is not None and (last is None or anchor.seq >= last[0]):
        return int(anchor.seq), anchor.hash
    if last is not None:
        return int(last[0]), last[1]
    return 0, GENESIS_PREV_HASH


def append(
    db: Session,
    *,
    user_id: int,
    actor: str,
    tool: str,
    decision: str,
    outcome: str | None = None,
    run_id: int | None = None,
    step_id: int | None = None,
    level: int | None = None,
    inputs_hash: str | None = None,
    refs: Mapping[str, Any] | None = None,
    now: datetime | None = None,
) -> ActionAudit:
    """Append one ``action_audit`` row to ``user_id``'s hash chain.

    Opens ``BEGIN IMMEDIATE`` when no SQLite transaction is open; commits only
    when it started the transaction itself. Inside ``policy.invoke_tool`` the
    append joins the unit transaction (same transaction as the side effect,
    A-14). Values are checked against the closed vocabularies before insert.
    """
    if actor not in AUDIT_ACTORS:
        raise ValueError(f"unknown audit actor: {actor!r}")
    if decision not in AUDIT_DECISIONS:
        raise ValueError(f"unknown audit decision: {decision!r}")
    if outcome is not None and outcome not in AUDIT_OUTCOMES:
        raise ValueError(f"unknown audit outcome: {outcome!r}")
    if level is not None and not 0 <= int(level) <= 3:
        raise ValueError(f"audit level out of range: {level!r}")
    now = now or utcnow()
    tool = str(tool)[:120]
    refs_json = canonical_json(dict(refs)) if refs else None

    started = begin_immediate(db)
    try:
        seq, prev_hash = _tail(db, user_id)
        seq += 1
        fields = {
            "user_id": user_id,
            "seq": seq,
            "run_id": run_id,
            "step_id": step_id,
            "tool": tool,
            "level": level,
            "actor": actor,
            "decision": decision,
            "outcome": outcome,
            "inputs_hash": inputs_hash,
            "refs_json": refs_json,
            "created_at": now.isoformat(),
        }
        row = ActionAudit(
            user_id=user_id,
            seq=seq,
            prev_hash=prev_hash,
            hash=chain_hash(prev_hash, fields),
            run_id=run_id,
            step_id=step_id,
            tool=tool,
            level=level,
            actor=actor,
            decision=decision,
            outcome=outcome,
            inputs_hash=inputs_hash,
            refs_json=refs_json,
            created_at=now,
        )
        db.add(row)
        db.flush()
        if started:
            db.commit()
        return row
    except Exception:
        if started:
            db.rollback()
        raise


# ---------------------------------------------------------------------------
# approvals history writer (append-only; transitions are policy.py's A-2 path)
# ---------------------------------------------------------------------------


def record_approval(
    db: Session,
    *,
    user_id: int,
    run_id: int,
    step_id: int,
    tool: str,
    level: int,
    inputs_hash: str,
    inputs_json: str | None,
    expires_at: int,
    status: str = "pending",
    decided_by: str = "none",
    decided_at: datetime | None = None,
) -> Approval:
    """Insert one approval history row (append-only; the caller owns the tx).

    ``expires_at`` is an integer UTC epoch second (A-2 compares it in SQL).
    ``inputs_json`` is the owner-visible preview, cleared to NULL at terminal
    run status (A-16); it is never copied into ``action_audit`` or events.
    """
    if status not in APPROVAL_STATUSES:
        raise ValueError(f"unknown approval status: {status!r}")
    if decided_by not in DECIDED_BY_VALUES:
        raise ValueError(f"unknown decided_by: {decided_by!r}")
    if not 0 <= int(level) <= 3:
        raise ValueError(f"approval level out of range: {level!r}")
    row = Approval(
        user_id=user_id,
        run_id=run_id,
        step_id=step_id,
        tool=str(tool)[:120],
        level=int(level),
        inputs_hash=inputs_hash,
        inputs_json=inputs_json,
        status=status,
        decided_by=decided_by,
        decided_at=decided_at,
        expires_at=int(expires_at),
    )
    db.add(row)
    db.flush()
    return row


# ---------------------------------------------------------------------------
# Chain verification
# ---------------------------------------------------------------------------


def verify_chain(db: Session, user_id: int) -> dict[str, Any]:
    """Walk ``user_id``'s chain from the latest anchor (or genesis).

    Returns ``{ok, checked, first_bad_seq, reason, anchor_seq, head_seq,
    head_hash}``. Reasons: ``seq_gap`` (deleted row), ``prev_hash_mismatch``
    (reordered/removed predecessor), ``hash_mismatch`` (edited row). The first
    bad ``seq`` is reported; the walk stops there.
    """
    anchor = latest_anchor(db, user_id)
    if anchor is not None:
        expected = int(anchor.seq) + 1
        prev_hash = anchor.hash
        anchor_seq: int | None = int(anchor.seq)
    else:
        expected = 1
        prev_hash = GENESIS_PREV_HASH
        anchor_seq = None

    rows = (
        db.query(ActionAudit)
        .filter(ActionAudit.user_id == user_id, ActionAudit.seq >= expected)
        .order_by(ActionAudit.seq.asc(), ActionAudit.id.asc())
        .all()
    )
    checked = 0
    for row in rows:
        if int(row.seq) != expected:
            return {
                "ok": False,
                "checked": checked,
                "first_bad_seq": expected,
                "reason": "seq_gap",
                "anchor_seq": anchor_seq,
                "head_seq": int(rows[0].seq) - 1 if rows else (anchor_seq or 0),
                "head_hash": prev_hash,
            }
        if row.prev_hash != prev_hash:
            return {
                "ok": False,
                "checked": checked,
                "first_bad_seq": int(row.seq),
                "reason": "prev_hash_mismatch",
                "anchor_seq": anchor_seq,
                "head_seq": int(row.seq) - 1,
                "head_hash": prev_hash,
            }
        recomputed = chain_hash(row.prev_hash, _row_fields(row))
        if recomputed != row.hash:
            return {
                "ok": False,
                "checked": checked,
                "first_bad_seq": int(row.seq),
                "reason": "hash_mismatch",
                "anchor_seq": anchor_seq,
                "head_seq": int(row.seq) - 1,
                "head_hash": prev_hash,
            }
        prev_hash = row.hash
        expected += 1
        checked += 1
    head_seq = int(rows[-1].seq) if rows else (anchor_seq or 0)
    return {
        "ok": True,
        "checked": checked,
        "first_bad_seq": None,
        "reason": None,
        "anchor_seq": anchor_seq,
        "head_seq": head_seq,
        "head_hash": prev_hash,
    }


# ---------------------------------------------------------------------------
# Retention: prune behind an anchor (A-5, decision 4/20)
# ---------------------------------------------------------------------------


def prune_action_audit(
    db: Session,
    *,
    older_than: datetime,
    user_id: int | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Prune ``action_audit`` rows older than ``older_than``, behind an anchor.

    For every user with rows to prune, an ``audit_chain_anchors`` row carrying
    the ``seq`` and ``hash`` of the last pruned row is written and flushed
    BEFORE the delete (A-5), so ``verify_chain`` starts there and still passes.
    ``user_id=None`` prunes every user. Returns ``{pruned, anchors}``.
    """
    now = now or utcnow()
    started = begin_immediate(db)
    try:
        query = db.query(ActionAudit).filter(ActionAudit.created_at < older_than)
        if user_id is not None:
            query = query.filter(ActionAudit.user_id == user_id)
        doomed = query.order_by(ActionAudit.user_id.asc(), ActionAudit.seq.asc()).all()
        anchors: list[dict[str, Any]] = []
        pruned = 0
        by_user: dict[int, list[ActionAudit]] = {}
        for row in doomed:
            by_user.setdefault(row.user_id, []).append(row)
        for uid, rows in by_user.items():
            last = max(rows, key=lambda r: int(r.seq))
            db.add(AuditChainAnchor(user_id=uid, seq=int(last.seq), hash=last.hash, created_at=now))
            db.flush()  # anchor is durable inside the tx before the delete
            deleted = (
                db.query(ActionAudit)
                .filter(ActionAudit.user_id == uid, ActionAudit.seq <= int(last.seq))
                .delete(synchronize_session=False)
            )
            pruned += int(deleted or 0)
            anchors.append({"user_id": uid, "seq": int(last.seq), "hash": last.hash})
        if started:
            db.commit()
        return {"pruned": pruned, "anchors": anchors}
    except Exception:
        if started:
            db.rollback()
        raise


__all__ = [
    "CHAIN_FIELDS",
    "GENESIS_PREV_HASH",
    "append",
    "begin_immediate",
    "canonical_json",
    "chain_hash",
    "latest_anchor",
    "prune_action_audit",
    "record_approval",
    "sha256_hex",
    "utcnow",
    "verify_chain",
]
