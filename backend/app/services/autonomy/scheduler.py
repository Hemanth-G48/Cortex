"""Phase 9 P9-D: the scheduler tick driven by the existing watcher timer (§2.6).

``scheduler.tick`` is called from ``watcher._maybe_run_automations`` on the
existing ``KB_AUTO_RUN_INTERVAL_SECONDS`` interval (code default 3600 s,
``config.py:337``; 0 disables the watcher timer entirely). Under pytest the
watcher thread is skipped as today (``main.py``); tests call ``tick`` directly.

Tick order (§2.6):

1. expire approvals past ``expires_at`` — conditional ``pending -> expired``,
   audited as ``expired`` by ``policy.expire_stale_approvals`` (A-10; no code
   path auto-approves L2);
2. scan events — state-scan detection, deduped inserts (``events.scan_events``);
3. dispatch due events — enabled-rule match, one queued event run per event;
4. cancel scheduled work whose rule was disabled — queued event-triggered runs
   are cancelled with ``runs.cancel_queued`` (A-21 ``queued -> cancelled``) and
   running ones with ``runs.cancel``; done/dead events stay as history;
5. start the next queued run if none is active — ``runs.start_run`` (one
   active run per user, P9-C);
6. run due retries — ``failed`` events whose ``next_attempt_at`` has passed,
   with the 1 / 5 / 30 minute backoff of ``executor.event_retry_delay_seconds``;
7. prune rows past retention, audit rows only below an anchor (decision 4 and
   decision 20 defaults, A-5):
   - ``action_audit`` 365 days — ``audit.prune_action_audit`` writes an
     ``audit_chain_anchors`` row BEFORE deleting;
   - ``workflow_runs`` / ``workflow_steps`` 180 days;
   - ``approvals`` kept indefinitely;
   - ``automation_events`` 90 days (terminal ``done``/``dead`` business events
     only; scan cursors are kept so cursors never reset).

No ``workflow_runs.status`` write lives here (only ``runs.py`` writes it,
A-13); every run control goes through the P9-C functions and every audit row
through the P9-B audit writer (no ad-hoc audit writes). Locked SQLite units are
retried with the watcher's ``_retry_locked`` style (3 attempts, 0.8 s doubling,
only on ``OperationalError`` containing ``database is locked``). No model call
is made anywhere in this module.
"""

from __future__ import annotations

import logging
import time as _time
from datetime import datetime, timedelta, timezone
from typing import Any, Callable

from sqlalchemy import func
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.models import User
from app.models.kb.autonomy import AutomationEvent, WorkflowRun, WorkflowStep
from app.services.autonomy import audit, events, policy, runs

logger = logging.getLogger(__name__)

#: Locked-DB retry (watcher.py:55 style: 3 attempts, 0.8 s base, doubling).
RETRY_ATTEMPTS = 3
RETRY_BASE_DELAY = 0.8

#: Retention defaults (owner decision 4, decision 20; PHASE9 §2.2 A-5).
AUDIT_RETENTION_DAYS = 365
RUNS_RETENTION_DAYS = 180
EVENTS_RETENTION_DAYS = 90


def utcnow() -> datetime:
    """Naive UTC now, matching the rest of the backend."""
    return audit.utcnow()


def _naive_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value
    return value.astimezone(timezone.utc).replace(tzinfo=None)


def _is_locked(exc: OperationalError) -> bool:
    return "database is locked" in f"{exc} {getattr(exc, 'orig', '')}".lower()


def _retry_locked(
    db: Session,
    fn: Callable[[], Any],
    attempts: int = RETRY_ATTEMPTS,
    base_delay: float = RETRY_BASE_DELAY,
) -> Any:
    """Run ``fn`` retrying on SQLite ``database is locked`` only.

    Same shape as ``watcher._retry_locked`` (three attempts, doubling backoff);
    rolls back first because a failed flush leaves the session in
    pending-rollback. The units driven here are idempotent and conditional.
    """
    delay = base_delay
    for attempt in range(1, attempts + 1):
        try:
            return fn()
        except OperationalError as exc:
            if not _is_locked(exc) or attempt == attempts:
                raise
            try:
                db.rollback()
            except Exception:  # noqa: BLE001 - best effort cleanup before retry
                pass
            logger.info(
                "Scheduler tick hit a locked database (attempt %s/%s) — retrying",
                attempt,
                attempts,
            )
            _time.sleep(delay)
            delay *= 2


def _write_unit(db: Session, fn: Callable[[], Any]) -> Any:
    """One short ``BEGIN IMMEDIATE`` write unit, retried on lock only."""
    from app.services.autonomy import audit as audit_module

    def attempt() -> Any:
        started = audit_module.begin_immediate(db)
        try:
            value = fn()
            if started:
                db.commit()
            return value
        except Exception:
            if started:
                db.rollback()
            raise

    return _retry_locked(db, attempt)


# ---------------------------------------------------------------------------
# Tick steps
# ---------------------------------------------------------------------------


def _user_ids(db: Session, user_id: int | None) -> list[int]:
    if user_id is not None:
        row = db.query(User.id).filter(User.id == user_id).first()
        return [int(row[0])] if row is not None else []
    return [int(uid) for (uid,) in db.query(User.id).order_by(User.id.asc()).all()]


def _start_next_queued_run(db: Session, user_id: int, now: datetime) -> dict:
    """Start the oldest queued run when the user has no active run (concurrency 1)."""
    active = (
        db.query(WorkflowRun.id)
        .filter(
            WorkflowRun.user_id == user_id,
            WorkflowRun.status.in_(runs.RUN_ACTIVE_STATUSES),
        )
        .first()
    )
    if active is not None:
        return {"started": False, "reason": "active_run"}
    queued = (
        db.query(WorkflowRun)
        .filter(WorkflowRun.user_id == user_id, WorkflowRun.status == "queued")
        .order_by(WorkflowRun.id.asc())
        .first()
    )
    if queued is None:
        return {"started": False, "reason": "none_queued"}
    run = runs.start_run(db, int(queued.id), user_id=user_id, dispatch=True)
    return {
        "started": True,
        "run_id": int(queued.id),
        "status": run.status if run is not None else None,
    }


def prune_retention(db: Session, *, now: datetime | None = None, user_id: int | None = None) -> dict[str, Any]:
    """Prune old rows per owner decision 4 / 20 defaults.

    - ``action_audit`` older than 365 days via ``audit.prune_action_audit``
      (writes an anchor row with the last pruned seq+hash BEFORE the delete, so
      ``verify_chain`` starts there and still passes; A-5).
    - ``workflow_steps`` and ``workflow_runs`` older than 180 days for terminal
      runs (``updated_at`` or ``created_at``). ``approvals`` are kept
      indefinitely (their ``run_id`` is history only).
    - ``automation_events`` older than 90 days: terminal ``done``/``dead``
      business events only; scan cursors are never pruned.
    """
    now = _naive_utc(now or utcnow())
    audit_cutoff = now - timedelta(days=AUDIT_RETENTION_DAYS)
    runs_cutoff = now - timedelta(days=RUNS_RETENTION_DAYS)
    events_cutoff = now - timedelta(days=EVENTS_RETENTION_DAYS)

    summary: dict[str, Any] = {
        "audit_pruned": 0,
        "audit_anchors": [],
        "events_pruned": 0,
        "runs_pruned": 0,
        "steps_pruned": 0,
    }

    # 1. action_audit behind an anchor (P9-B helper; BEGIN IMMEDIATE inside).
    audit_result = _retry_locked(
        db,
        lambda: audit.prune_action_audit(
            db, older_than=audit_cutoff, user_id=user_id, now=now
        ),
    )
    summary["audit_pruned"] = int((audit_result or {}).get("pruned", 0))
    summary["audit_anchors"] = list((audit_result or {}).get("anchors", []))

    # 2. automation_events (terminal business events only, never scan cursors).
    def prune_events() -> int:
        query = db.query(AutomationEvent).filter(
            AutomationEvent.event_type != events.SCAN_CURSOR_EVENT_TYPE,
            AutomationEvent.status.in_(("done", "dead")),
            AutomationEvent.created_at < events_cutoff,
        )
        if user_id is not None:
            query = query.filter(AutomationEvent.user_id == user_id)
        return int(query.delete(synchronize_session=False) or 0)

    summary["events_pruned"] = int(_write_unit(db, prune_events))

    # 3. workflow_steps + workflow_runs past 180 days (terminal runs only).
    def prune_runs() -> tuple[int, int]:
        terminal = runs.RUN_TERMINAL_STATUSES
        aged = func.coalesce(WorkflowRun.updated_at, WorkflowRun.created_at)
        query = db.query(WorkflowRun.id).filter(
            WorkflowRun.status.in_(terminal),
            aged < runs_cutoff,
        )
        if user_id is not None:
            query = query.filter(WorkflowRun.user_id == user_id)
        run_ids = [int(rid) for (rid,) in query.all()]
        if not run_ids:
            return 0, 0
        steps_deleted = int(
            db.query(WorkflowStep)
            .filter(WorkflowStep.run_id.in_(run_ids))
            .delete(synchronize_session=False)
            or 0
        )
        runs_deleted = int(
            db.query(WorkflowRun)
            .filter(WorkflowRun.id.in_(run_ids))
            .delete(synchronize_session=False)
            or 0
        )
        return runs_deleted, steps_deleted

    deleted_runs, deleted_steps = _write_unit(db, prune_runs)
    summary["runs_pruned"] = int(deleted_runs)
    summary["steps_pruned"] = int(deleted_steps)
    return summary


def _tick_user(db: Session, user_id: int, now: datetime) -> dict[str, Any]:
    """Run the seven ordered tick steps for one user; one phase failing is logged."""
    summary: dict[str, Any] = {
        "approvals_expired": 0,
        "events_scanned": {},
        "events_dispatched": {},
        "runs_cancelled": [],
        "runs_cancel_skipped": [],
        "run_started": {},
        "events_retried": {},
        "pruned": {},
        "errors": [],
    }

    def phase(name: str, fn: Callable[[], Any]) -> Any:
        try:
            return _retry_locked(db, fn)
        except Exception as exc:  # noqa: BLE001 - one phase must not abort the tick
            try:
                db.rollback()
            except Exception:  # noqa: BLE001
                pass
            logger.exception("Automation scheduler tick phase %s failed for user %s", name, user_id)
            summary["errors"].append({"phase": name, "error": type(exc).__name__})
            return None

    # 1. expire approvals past expires_at (conditional, audited, never approves).
    expired = phase(
        "expire_approvals",
        lambda: policy.expire_stale_approvals(db, user_id=user_id, now=now),
    )
    if isinstance(expired, dict):
        summary["approvals_expired"] = int(expired.get("expired", 0))

    # 2. scan events (state-scan, deduped).
    scanned = phase("scan_events", lambda: events.scan_events(db, user_id, now=now))
    if isinstance(scanned, dict):
        summary["events_scanned"] = scanned

    # 3. dispatch due events (new events with an enabled rule).
    dispatched = phase(
        "dispatch_events", lambda: events.dispatch_new_events(db, user_id, now=now)
    )
    if isinstance(dispatched, dict):
        summary["events_dispatched"] = dispatched

    # 4. cancel scheduled work whose rule was disabled (queued event runs).
    cancelled = phase(
        "cancel_disabled",
        lambda: events.cancel_disabled_event_runs(db, user_id, now=now),
    )
    if isinstance(cancelled, dict):
        summary["runs_cancelled"] = list(cancelled.get("cancelled", []))
        summary["runs_cancel_skipped"] = list(cancelled.get("skipped", []))

    # 5. start the next queued run if none is active.
    started = phase("start_queued", lambda: _start_next_queued_run(db, user_id, now))
    if isinstance(started, dict):
        summary["run_started"] = started

    # 6. run due retries (failed events whose next_attempt_at has passed).
    retried = phase("retry_due", lambda: events.retry_due_events(db, user_id, now=now))
    if isinstance(retried, dict):
        summary["events_retried"] = retried

    # 7. prune past retention (audit behind an anchor, events, runs/steps).
    pruned = phase("prune", lambda: prune_retention(db, now=now, user_id=user_id))
    if isinstance(pruned, dict):
        summary["pruned"] = pruned

    return summary


def tick(
    db: Session, *, now: datetime | None = None, user_id: int | None = None
) -> dict[str, Any]:
    """One scheduler tick (§2.6 order) for one user or every user in ``users``.

    Called by ``watcher._maybe_run_automations`` on the existing
    ``KB_AUTO_RUN_INTERVAL_SECONDS`` interval; tests call it directly. ``now``
    is a naive UTC instant (aware values are normalised). Returns a summary per
    user id: approval expiries, scan counts, dispatch counts, cancelled run ids,
    the started queued run, due retries and pruned counts.
    """
    now = _naive_utc(now or utcnow())
    result: dict[str, Any] = {"now": now.isoformat(), "users": {}, "errors": []}
    try:
        ids = _user_ids(db, user_id)
    except Exception as exc:  # noqa: BLE001 - never crash the watcher timer
        try:
            db.rollback()
        except Exception:  # noqa: BLE001
            pass
        logger.exception("Automation scheduler tick could not list users")
        result["errors"].append({"phase": "users", "error": type(exc).__name__})
        return result
    for uid in ids:
        user_summary = _tick_user(db, int(uid), now)
        result["users"][str(uid)] = user_summary
        if user_summary.get("errors"):
            result["errors"].extend(
                {"user_id": int(uid), **entry} for entry in user_summary["errors"]
            )
    return result


__all__ = [
    "AUDIT_RETENTION_DAYS",
    "EVENTS_RETENTION_DAYS",
    "RETRY_ATTEMPTS",
    "RETRY_BASE_DELAY",
    "RUNS_RETENTION_DAYS",
    "prune_retention",
    "tick",
]
