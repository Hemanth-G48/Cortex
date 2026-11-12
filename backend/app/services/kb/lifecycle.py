"""Automatic index lifecycle: keep tags, concepts and graph links in step with
the notes without a manual reindex (decision record 0006).

Ingestion re-chunks an edited note and marks it ``tags_dirty`` and
``graph_dirty``; the scan re-embeds it at once. This module schedules the rest
as a background reindex job:

- **Deduplicated.** While an automatic job is still queued, new documents are
  merged into it, so a burst of edits does not queue a job per file.
- **Persistent.** The work list is the dirty flags and the ``kb_jobs`` row,
  both in the database. An interrupted job is re-dispatched at startup and
  redoes only documents that are still dirty; ``schedule_pending`` picks up
  dirty documents that no job covers.
- **Exact derivations only, by default.** Automatic jobs write inline tags,
  wikilink edges and mentions of existing concepts. They make no model call
  and guess no new concepts unless ``KB_AUTO_REFRESH_LLM`` is on (see
  ``jobs._run_inline`` and ``reindex.run_document_stages``).
"""

from __future__ import annotations

import json
import logging
from typing import Callable

from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.config import settings
from app.models import KbDocument, KbJob
from app.services.kb import jobs
from app.services.kb.jobs import AUTO_REFRESH_KEY

logger = logging.getLogger(__name__)

# Documents in these states have nothing to derive tags or links from.
_SKIP_STATUSES = ("deleted", "failed")
_ID_BATCH = 500


def pending_document_ids(
    db: Session, user_id: int, doc_ids: list[int] | None = None
) -> list[int]:
    """Ids of documents whose tags or graph links are out of date.

    Restricted to ``doc_ids`` when given. Deleted and failed documents are
    left out.
    """

    def query():
        return db.query(KbDocument.id).filter(
            KbDocument.user_id == user_id,
            or_(
                KbDocument.tags_dirty == True,  # noqa: E712
                KbDocument.graph_dirty == True,  # noqa: E712
            ),
            KbDocument.status.notin_(_SKIP_STATUSES),
        )

    if doc_ids is None:
        return sorted(row[0] for row in query().all())
    wanted = sorted(set(doc_ids))
    found: list[int] = []
    for start in range(0, len(wanted), _ID_BATCH):
        batch = wanted[start : start + _ID_BATCH]
        found.extend(row[0] for row in query().filter(KbDocument.id.in_(batch)).all())
    return sorted(found)


def schedule_refresh(
    db: Session,
    user_id: int,
    doc_ids: list[int] | None = None,
    session_factory: Callable[[], Session] | None = None,
) -> KbJob | None:
    """Queue a refresh of tags, concepts and graph links for dirty documents.

    ``doc_ids`` limits it to those documents; ``None`` means every dirty
    document of the user. Returns the job that will do the work, or ``None``
    when automatic refresh is off or nothing is dirty.

    If an automatic job is still queued the documents are added to it. The
    merge is a conditional update on ``status = 'queued'``, so a job that a
    worker has just started is never changed; a new job is queued instead.
    """
    if not settings.KB_AUTO_REFRESH:
        return None
    ids = pending_document_ids(db, user_id, doc_ids)
    if not ids:
        return None

    queued = (
        db.query(KbJob)
        .filter(
            KbJob.user_id == user_id,
            KbJob.job_type == "reindex",
            KbJob.status == "queued",
            KbJob.dedup_key == AUTO_REFRESH_KEY,
        )
        .order_by(KbJob.id.desc())
        .first()
    )
    if queued is not None:
        try:
            already = set(json.loads(queued.ref_ids_json or "[]"))
        except (ValueError, TypeError):
            already = set()
        merged = sorted(already | set(ids))
        updated = (
            db.query(KbJob)
            .filter(KbJob.id == queued.id, KbJob.status == "queued")
            .update(
                {KbJob.ref_ids_json: json.dumps(merged), KbJob.total_items: len(merged)},
                synchronize_session=False,
            )
        )
        db.commit()
        if updated:
            db.refresh(queued)
            return queued

    job = KbJob(
        user_id=user_id,
        job_type="reindex",
        status="queued",
        ref_type="documents",
        ref_ids_json=json.dumps(ids),
        total_items=len(ids),
        dedup_key=AUTO_REFRESH_KEY,
    )
    db.add(job)
    db.commit()
    db.refresh(job)
    jobs._dispatch(job, session_factory, db=db)
    return job


def schedule_pending(session_factory: Callable[[], Session] | None = None) -> int:
    """Startup catch-up: queue a refresh for every user with dirty documents.

    Covers documents left dirty by a crash between ingestion and scheduling,
    or ingested while automatic refresh was off. Returns the number of jobs
    queued or extended. Never raises.
    """
    if not settings.KB_AUTO_REFRESH:
        return 0
    from app.database import SessionLocal

    factory = session_factory or SessionLocal
    db = factory()
    scheduled = 0
    try:
        user_ids = [
            row[0]
            for row in db.query(KbDocument.user_id)
            .filter(
                or_(
                    KbDocument.tags_dirty == True,  # noqa: E712
                    KbDocument.graph_dirty == True,  # noqa: E712
                ),
                KbDocument.status.notin_(_SKIP_STATUSES),
            )
            .distinct()
            .all()
        ]
        for user_id in user_ids:
            if schedule_refresh(db, user_id, session_factory=factory) is not None:
                scheduled += 1
    except Exception:  # noqa: BLE001 — catch-up must not block startup
        logger.exception("Scheduling pending index refreshes failed")
        db.rollback()
    finally:
        db.close()
    return scheduled
