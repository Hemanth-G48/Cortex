"""Safe, side-by-side embedding-model migration (Second Brain Phase 3).

A migration never touches the vectors retrieval is using. It builds a second
embedding space beside the active one and swaps only when the new space is
complete and has passed validation::

    start ──► building ──► validate ──► ready ──► activate ──► active
                 │  ▲                     │                      │
        failure  ▼  │ resume              │ cancel               ▼ (previous)
               failed ◄───────────────────┘                    retired ──► purged
                                                                  ▲   │
                                                     rollback ◄───┘   │ purge (explicit)

- **start** registers the target space and queues a job that embeds every
  chunk into it. The active space is not read from, written to or changed.
- **The job is idempotent.** Each pass embeds the chunks that have no vector
  in the target space, so it can be interrupted, resumed, or run again after
  notes were added or edited. Deleted notes take their vectors in every space
  with them. A unique index on (chunk, space) makes duplicates impossible.
- **validate** checks completeness, dimensions, duplicates, orphans, foreign
  rows and stale vectors, then runs a repeatable retrieval test against the
  candidate's own index. The result is stored on the space.
- **activate** swaps the active space in one transaction and re-checks
  completeness inside it. The previous space is kept, as ``retired``.
- **rollback** swaps back to the previous space and fills in vectors for
  notes that changed in the meantime.
- **purge** deletes the vectors of a retired or failed space, only with the
  space's key typed as confirmation. It deletes nothing else.

Every function takes the caller's session. ``MigrationError`` carries a
message meant for the user.
"""

from __future__ import annotations

import json
import logging
from typing import Callable

from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import KbChunk, KbDocument, KbEmbedding, KbEmbeddingSpace, KbJob
from app.models.kb.embedding_space import CANDIDATE_STATUSES
from app.services import embeddings
from app.services.kb import KbService, embedding_space, utcnow, vector_index
from app.services.kb.embedding_space import EmbeddingUnavailable, Space

logger = logging.getLogger(__name__)

JOB_TYPE = "embed_migrate"
BATCH_SIZE = 256
PURGE_BATCH = 1000
# Retrieval test: this many chunks, evenly spread over the vault.
VALIDATION_SAMPLE = 50
VALIDATION_TOP_K = 5
VALIDATION_MIN_RECALL = 0.98
# A run gives up on a space once this many chunks have failed individually.
MAX_FAILED_CHUNKS = 200


class MigrationError(Exception):
    """A lifecycle request that cannot be carried out; the message says why."""


# --------------------------------------------------------------------------- #
# Reading
# --------------------------------------------------------------------------- #


def get_space(db: Session, user_id: int, space_id: int) -> KbEmbeddingSpace:
    row = (
        db.query(KbEmbeddingSpace)
        .filter(KbEmbeddingSpace.id == space_id, KbEmbeddingSpace.user_id == user_id)
        .first()
    )
    if row is None:
        raise MigrationError(f"embedding space #{space_id} does not exist")
    return row


def _job(db: Session, row: KbEmbeddingSpace) -> KbJob | None:
    if not row.job_id:
        return None
    return db.query(KbJob).filter(KbJob.id == row.job_id).first()


def _job_is_live(db: Session, row: KbEmbeddingSpace) -> bool:
    job = _job(db, row)
    return job is not None and job.status in ("queued", "running")


def _labelled_count(db: Session, user_id: int, key: str) -> int:
    return int(
        db.query(func.count(KbEmbedding.id))
        .filter(KbEmbedding.user_id == user_id, KbEmbedding.space == key)
        .scalar()
        or 0
    )


def _chunk_total(db: Session, user_id: int) -> int:
    return int(
        db.query(func.count(KbChunk.id)).filter(KbChunk.user_id == user_id).scalar() or 0
    )


def describe(db: Session, row: KbEmbeddingSpace) -> dict:
    """One space with live counts, its job's progress and its last validation."""
    space = embedding_space.of_row(row)
    if row.status == "active":
        vectors = embedding_space.vector_count(db, row.user_id, space)
    else:
        vectors = _labelled_count(db, row.user_id, row.space_key)
    chunks = _chunk_total(db, row.user_id)
    missing = None
    if row.status in ("active", "building", "ready", "failed"):
        missing = int(embedding_space.chunks_missing_in(db, row.user_id, space).count())
    job = _job(db, row)
    return {
        "id": row.id,
        "space_key": row.space_key,
        "provider": row.provider,
        "model": row.model,
        "dim": row.dim,
        "status": row.status,
        "created_at": row.created_at.isoformat() if row.created_at else None,
        "activated_at": row.activated_at.isoformat() if row.activated_at else None,
        "retired_at": row.retired_at.isoformat() if row.retired_at else None,
        "purged_at": row.purged_at.isoformat() if row.purged_at else None,
        "vector_count": vectors,
        "document_count": int(row.document_count or 0),
        "chunk_total": chunks,
        "missing_chunks": missing,
        "last_error": row.last_error,
        "previous_space_id": row.previous_space_id,
        "job": (
            {
                "id": job.id,
                "status": job.status,
                "processed_items": int(job.processed_items or 0),
                "total_items": int(job.total_items or 0),
                "error": job.error,
            }
            if job is not None
            else None
        ),
        "validation": KbService.json_loads(row.validation_json) if row.validation_json else None,
        "validated_at": row.validated_at.isoformat() if row.validated_at else None,
    }


def overview(db: Session, user_id: int) -> dict:
    """Every registered space, the active one, and whether rollback is possible."""
    active = embedding_space.active_row(db, user_id)
    # Read-only: an index that has never been migrated has no registry row
    # yet, and its space is inferred from its vectors.
    active_key = active.space_key if active is not None else embedding_space.active(db, user_id).id
    rows = embedding_space.registered(db, user_id)
    previous = next(
        (r for r in rows if active is not None and r.id == active.previous_space_id), None
    )
    settings_space = embedding_space.configured()
    return {
        "active": active_key,
        "active_id": active.id if active is not None else None,
        "configured": settings_space.id,
        "configured_differs": settings_space.id != active_key,
        "rollback_to": (
            previous.space_key if previous is not None and previous.status == "retired" else None
        ),
        "spaces": [describe(db, row) for row in rows],
    }


# --------------------------------------------------------------------------- #
# Building a candidate
# --------------------------------------------------------------------------- #


def _write_vectors(
    db: Session, user_id: int, space: Space, chunks: list[KbChunk], vectors: list[list[float]]
) -> int:
    """Insert one vector row per chunk in ``space`` and commit. Returns the
    number written. A chunk that already has one (another writer got there
    first) is skipped; the unique index on (chunk, space) is what decides."""

    def new_row(chunk: KbChunk, vec: list[float]) -> KbEmbedding:
        row = KbEmbedding(
            user_id=user_id,
            chunk_id=chunk.id,
            content_hash=embeddings.embedding_hash(chunk.content),
            vector=KbService.json_dumps(vec),
            created_at=utcnow(),
        )
        embedding_space.stamp(row, space, vec)
        return row

    try:
        db.add_all([new_row(c, v) for c, v in zip(chunks, vectors)])
        db.commit()
        return len(chunks)
    except IntegrityError:
        db.rollback()
    written = 0
    for chunk, vec in zip(chunks, vectors):
        try:
            db.add(new_row(chunk, vec))
            db.commit()
            written += 1
        except IntegrityError:
            db.rollback()
    return written


def _embed_missing(
    db: Session,
    user_id: int,
    space: Space,
    doc_ids: list[int] | None = None,
    should_continue: Callable[[], bool] | None = None,
    on_progress: Callable[[int], None] | None = None,
) -> dict:
    """Embed every chunk that has no vector in ``space``. Idempotent.

    Returns ``{embedded, failed, failed_chunk_ids, error, stopped}``. A batch
    that fails is retried chunk by chunk, so one bad chunk does not block the
    rest; chunks that fail on their own are reported and left for a resume.
    """
    embedded = 0
    failed: list[int] = []
    first_error: str | None = None
    stopped = False
    while True:
        if should_continue is not None and not should_continue():
            stopped = True
            break
        query = embedding_space.chunks_missing_in(db, user_id, space)
        if doc_ids is not None:
            query = query.filter(KbChunk.document_id.in_(doc_ids))
        if failed:
            query = query.filter(KbChunk.id.notin_(failed))
        batch = query.order_by(KbChunk.id.asc()).limit(BATCH_SIZE).all()
        if not batch:
            break
        try:
            vectors = embedding_space.embed(space, [c.content or "" for c in batch])
            embedded += _write_vectors(db, user_id, space, batch, vectors)
        except EmbeddingUnavailable as exc:
            db.rollback()
            first_error = first_error or str(exc)
            # Find out whether the model is down or one chunk is the problem.
            failed_in_batch = 0
            for chunk in batch:
                try:
                    vec = embedding_space.embed(space, [chunk.content or ""])
                    embedded += _write_vectors(db, user_id, space, [chunk], vec)
                except EmbeddingUnavailable as inner:
                    db.rollback()
                    failed.append(chunk.id)
                    failed_in_batch += 1
                    first_error = first_error or str(inner)
            if len(failed) >= MAX_FAILED_CHUNKS or failed_in_batch == len(batch):
                # Nothing in the batch could be embedded: the model itself is
                # unavailable. Stop instead of failing every chunk in the vault.
                if on_progress is not None:
                    on_progress(embedded)
                break
        if on_progress is not None:
            on_progress(embedded)
    return {
        "embedded": embedded,
        "failed": len(failed),
        "failed_chunk_ids": failed[:20],
        "error": first_error if failed else None,
        "stopped": stopped,
    }


def _refresh_counts(db: Session, row: KbEmbeddingSpace) -> None:
    row.vector_count = _labelled_count(db, row.user_id, row.space_key)
    row.document_count = int(
        db.query(func.count(func.distinct(KbChunk.document_id)))
        .join(KbEmbedding, KbEmbedding.chunk_id == KbChunk.id)
        .filter(KbEmbedding.user_id == row.user_id, KbEmbedding.space == row.space_key)
        .scalar()
        or 0
    )


def _queue_job(
    db: Session, row: KbEmbeddingSpace, session_factory: Callable[[], Session] | None
) -> KbJob:
    from app.services.kb import jobs

    job = KbJob(
        user_id=row.user_id,
        job_type=JOB_TYPE,
        status="queued",
        ref_type="space",
        ref_id=row.id,
        total_items=_chunk_total(db, row.user_id),
    )
    db.add(job)
    db.flush()
    row.job_id = job.id
    db.commit()
    db.refresh(job)
    jobs._dispatch(job, session_factory, db=db)
    return job


def start(
    db: Session,
    user_id: int,
    provider: str,
    model: str | None = None,
    dim: int | None = None,
    session_factory: Callable[[], Session] | None = None,
) -> KbEmbeddingSpace:
    """Begin building a new embedding space beside the active one."""
    active = embedding_space.ensure_active(db, user_id)
    try:
        target = embedding_space.probe(provider, model, dim)
    except EmbeddingUnavailable as exc:
        raise MigrationError(str(exc)) from exc
    if target.id == active.space_key:
        raise MigrationError(f"{target.id} is already the active embedding space")

    others = (
        db.query(KbEmbeddingSpace)
        .filter(
            KbEmbeddingSpace.user_id == user_id,
            KbEmbeddingSpace.status.in_(("building", "ready")),
            KbEmbeddingSpace.space_key != target.id,
        )
        .all()
    )
    if others:
        raise MigrationError(
            f"a migration to {others[0].space_key} is already in progress; "
            "activate it or cancel it before starting another"
        )

    row = (
        db.query(KbEmbeddingSpace)
        .filter(KbEmbeddingSpace.user_id == user_id, KbEmbeddingSpace.space_key == target.id)
        .first()
    )
    if row is not None and row.status in ("building", "ready"):
        raise MigrationError(
            f"a migration to {target.id} already exists (status: {row.status}); "
            "resume, validate or cancel it"
        )

    # From here on, membership of a space is exact: every vector is labelled.
    labelled = embedding_space.label_all(db, user_id, embedding_space.of_row(active))
    if row is None:
        row = KbEmbeddingSpace(
            user_id=user_id,
            space_key=target.id,
            provider=target.provider,
            model=target.model,
            dim=target.dim,
        )
        db.add(row)
    row.status = "building"
    row.last_error = None
    row.validation_json = None
    row.validated_at = None
    row.retired_at = None
    row.purged_at = None
    db.commit()
    db.refresh(row)
    logger.info(
        "Embedding migration to %s started for user %s (labelled %s existing vectors, "
        "set aside %s of unrecorded origin)",
        target.id,
        user_id,
        labelled["adopted"],
        labelled["set_aside"],
    )
    _queue_job(db, row, session_factory)
    db.refresh(row)
    return row


def run_job(db: Session, job: KbJob) -> dict:
    """Body of an ``embed_migrate`` job. Safe to run any number of times."""
    row = db.query(KbEmbeddingSpace).filter(KbEmbeddingSpace.id == job.ref_id).first()
    if row is None:
        raise MigrationError(f"embedding space #{job.ref_id} no longer exists")
    if row.status != "building":
        return {"space": row.space_key, "skipped": f"space is {row.status}"}
    space = embedding_space.of_row(row)
    user_id = row.user_id
    space_id, job_id = row.id, job.id
    total = _chunk_total(db, user_id)
    already = _labelled_count(db, user_id, row.space_key)
    job.total_items = total
    job.processed_items = min(already, total)
    db.commit()

    def still_building() -> bool:
        status = (
            db.query(KbEmbeddingSpace.status).filter(KbEmbeddingSpace.id == space_id).scalar()
        )
        return status == "building"

    def progress(embedded: int) -> None:
        db.query(KbJob).filter(KbJob.id == job_id).update(
            {KbJob.processed_items: min(already + embedded, total), KbJob.total_items: total},
            synchronize_session=False,
        )
        db.commit()

    result = _embed_missing(
        db, user_id, space, should_continue=still_building, on_progress=progress
    )

    row = db.query(KbEmbeddingSpace).filter(KbEmbeddingSpace.id == space_id).first()
    db.refresh(row)
    _refresh_counts(db, row)
    remaining = int(embedding_space.chunks_missing_in(db, user_id, space).count())
    summary = {
        "space": row.space_key,
        "embedded": result["embedded"],
        "failed": result["failed"],
        "failed_chunk_ids": result["failed_chunk_ids"],
        "remaining": remaining,
        "complete": remaining == 0,
    }
    if result["stopped"]:
        summary["stopped"] = f"space is {row.status}"
        db.commit()
        return summary
    if result["failed"]:
        row.status = "failed"
        row.last_error = (
            f"{result['failed']} chunk(s) could not be embedded: {result['error']}"
        )[:2000]
        db.commit()
        raise MigrationError(row.last_error)
    row.last_error = None
    db.commit()
    return summary


def resume(
    db: Session,
    user_id: int,
    space_id: int,
    session_factory: Callable[[], Session] | None = None,
    force: bool = False,
) -> KbEmbeddingSpace:
    """Continue a migration that failed, was interrupted, or fell behind.

    A job that was killed outright still reads "running" until the app next
    starts and recovers it. ``force`` is the owner saying that no such job is
    alive: the stale job is closed as interrupted and a new one takes over.
    Because every vector is unique per chunk and space, two jobs running at
    once by mistake would still not produce duplicates.
    """
    row = get_space(db, user_id, space_id)
    if row.status not in CANDIDATE_STATUSES:
        raise MigrationError(f"{row.space_key} is {row.status}; there is nothing to resume")
    if _job_is_live(db, row):
        if not force:
            raise MigrationError(
                f"the migration to {row.space_key} is recorded as running; if that process "
                "is gone (a crash), restart the app or resume with force"
            )
        stale = _job(db, row)
        stale.status = "interrupted"
        stale.error = "superseded by a forced resume"
        stale.finished_at = utcnow()
        db.commit()
    row.status = "building"
    row.last_error = None
    row.validation_json = None
    row.validated_at = None
    db.commit()
    _queue_job(db, row, session_factory)
    db.refresh(row)
    return row


def cancel(db: Session, user_id: int, space_id: int) -> KbEmbeddingSpace:
    """Stop a migration. Its vectors are kept until the space is purged."""
    row = get_space(db, user_id, space_id)
    if row.status not in ("building", "ready"):
        raise MigrationError(f"{row.space_key} is {row.status}; only a migration can be cancelled")
    row.status = "failed"
    row.last_error = "cancelled"
    db.commit()
    db.refresh(row)
    return row


def top_up_candidates(db: Session, user_id: int, doc_ids: list[int]) -> None:
    """Keep migration candidates in step with notes that were just ingested.

    Best-effort and never raises: a candidate that falls behind is caught by
    validation and by the completeness check inside ``activate``.
    """
    if not doc_ids:
        return
    try:
        candidates = (
            db.query(KbEmbeddingSpace)
            .filter(
                KbEmbeddingSpace.user_id == user_id,
                KbEmbeddingSpace.status.in_(("building", "ready")),
            )
            .all()
        )
        for row in candidates:
            _embed_missing(db, user_id, embedding_space.of_row(row), doc_ids=list(doc_ids))
    except Exception:  # noqa: BLE001 — ingestion must not fail on a candidate space
        logger.exception("Could not top up migration candidates after ingest")
        db.rollback()


# --------------------------------------------------------------------------- #
# Validation
# --------------------------------------------------------------------------- #


def _self_retrieval(db: Session, user_id: int, space: Space) -> dict:
    """Repeatable retrieval test against ``space``'s own index.

    Takes up to ``VALIDATION_SAMPLE`` chunks evenly spread by id, embeds each
    one's text as a query, and looks for a passage with the same text among
    the top results. It shows the index is searchable and its vectors match
    the model; it does not measure how good the model is at answering
    questions.
    """
    ids = [
        row[0]
        for row in db.query(KbChunk.id)
        .filter(KbChunk.user_id == user_id, func.length(func.trim(KbChunk.content)) > 0)
        .order_by(KbChunk.id.asc())
        .all()
    ]
    if not ids:
        return {"sample": 0, "recall_at_1": None, f"recall_at_{VALIDATION_TOP_K}": None}
    step = max(1, len(ids) // VALIDATION_SAMPLE)
    sample_ids = ids[::step][:VALIDATION_SAMPLE]
    chunks = db.query(KbChunk).filter(KbChunk.id.in_(sample_ids)).order_by(KbChunk.id.asc()).all()
    queries = embedding_space.embed(space, [c.content for c in chunks])
    top1 = topk = 0
    for chunk, qvec in zip(chunks, queries):
        hits = vector_index.search(db, user_id, qvec, limit=VALIDATION_TOP_K, space=space)
        if not hits:
            continue
        wanted = embeddings.embedding_hash(chunk.content)
        contents = dict(
            db.query(KbChunk.id, KbChunk.content).filter(KbChunk.id.in_([h[0] for h in hits]))
        )
        ranked = [embeddings.embedding_hash(contents.get(cid, "")) == wanted for cid, _ in hits]
        top1 += int(ranked[0])
        topk += int(any(ranked))
    n = len(chunks)
    return {
        "sample": n,
        "recall_at_1": round(top1 / n, 4),
        f"recall_at_{VALIDATION_TOP_K}": round(topk / n, 4),
    }


def validate(db: Session, user_id: int, space_id: int) -> dict:
    """Check a candidate. Stores the report; marks the space ``ready`` only if
    every check passes."""
    row = get_space(db, user_id, space_id)
    if row.status not in ("building", "ready"):
        raise MigrationError(
            f"{row.space_key} is {row.status}; only a migration candidate can be validated"
        )
    if _job_is_live(db, row):
        raise MigrationError(f"the migration to {row.space_key} is still running")
    space = embedding_space.of_row(row)
    key = row.space_key
    in_space = KbEmbedding.space == key

    total_chunks = _chunk_total(db, user_id)
    vectors = _labelled_count(db, user_id, key)
    missing = int(embedding_space.chunks_missing_in(db, user_id, space).count())
    wrong_dim = int(
        db.query(func.count(KbEmbedding.id))
        .filter(KbEmbedding.user_id == user_id, in_space, KbEmbedding.dim != space.dim)
        .scalar()
        or 0
    )
    duplicates = len(
        db.query(KbEmbedding.chunk_id)
        .filter(KbEmbedding.user_id == user_id, in_space)
        .group_by(KbEmbedding.chunk_id)
        .having(func.count(KbEmbedding.id) > 1)
        .all()
    )
    orphans = int(
        db.query(func.count(KbEmbedding.id))
        .outerjoin(KbChunk, KbChunk.id == KbEmbedding.chunk_id)
        .filter(KbEmbedding.user_id == user_id, in_space, KbChunk.id.is_(None))
        .scalar()
        or 0
    )
    wrong_marker = int(
        db.query(func.count(KbEmbedding.id))
        .filter(KbEmbedding.user_id == user_id, in_space, KbEmbedding.model != space.marker)
        .scalar()
        or 0
    )
    stale = 0
    for content, stored in (
        db.query(KbChunk.content, KbEmbedding.content_hash)
        .join(KbEmbedding, KbEmbedding.chunk_id == KbChunk.id)
        .filter(KbEmbedding.user_id == user_id, in_space)
        .yield_per(1000)
    ):
        if embeddings.embedding_hash(content) != stored:
            stale += 1

    # The candidate's own index: built from its rows only, every row readable
    # and of the space's real length.
    index = vector_index.describe(db, user_id, space)
    checks = {
        "coverage": {"ok": missing == 0, "chunks": total_chunks, "missing": missing},
        "dimensions": {
            "ok": wrong_dim == 0 and index["skipped"] == 0,
            "expected": space.dim,
            "recorded_mismatch": wrong_dim,
            "unreadable_or_wrong_length": index["skipped"],
        },
        "duplicates": {"ok": duplicates == 0, "count": duplicates},
        "orphans": {"ok": orphans == 0, "count": orphans},
        "incompatible": {"ok": wrong_marker == 0, "count": wrong_marker},
        "stale": {"ok": stale == 0, "count": stale},
        "isolated_index": {
            "ok": index["vectors"] == vectors - orphans,
            "index_vectors": index["vectors"],
            "space_vectors": vectors,
        },
    }
    try:
        retrieval = _self_retrieval(db, user_id, space)
        recall = retrieval[f"recall_at_{VALIDATION_TOP_K}"]
        retrieval["ok"] = retrieval["sample"] == 0 or recall >= VALIDATION_MIN_RECALL
        retrieval["threshold"] = VALIDATION_MIN_RECALL
    except EmbeddingUnavailable as exc:
        retrieval = {"ok": False, "error": str(exc)}
    checks["retrieval"] = retrieval

    report = {
        "ok": all(check["ok"] for check in checks.values()),
        "space": key,
        "checked_at": utcnow().isoformat(),
        "checks": checks,
    }
    row = get_space(db, user_id, space_id)
    row.validation_json = KbService.json_dumps(report)
    row.validated_at = utcnow()
    row.status = "ready" if report["ok"] else "building"
    _refresh_counts(db, row)
    db.commit()
    return report


# --------------------------------------------------------------------------- #
# Switching
# --------------------------------------------------------------------------- #


def _swap(db: Session, outgoing: KbEmbeddingSpace, incoming: KbEmbeddingSpace) -> None:
    """Make ``incoming`` the active space and retire ``outgoing``, without
    committing. The outgoing row is written first: the database allows only
    one active row per user, and that first write also takes SQLite's write
    lock, so nothing can be ingested between here and the commit."""
    now = utcnow()
    outgoing.status = "retired"
    outgoing.retired_at = now
    db.flush()
    incoming.status = "active"
    incoming.activated_at = now
    incoming.retired_at = None
    incoming.previous_space_id = outgoing.id
    db.flush()


def activate(db: Session, user_id: int, space_id: int) -> KbEmbeddingSpace:
    """Make a validated candidate the active space, atomically.

    The previous active space becomes ``retired`` and keeps every vector.
    Completeness is checked again inside the transaction; if a note was added
    since validation, nothing changes and the error says how many passages
    are missing.
    """
    row = get_space(db, user_id, space_id)
    if row.status != "ready":
        raise MigrationError(
            f"{row.space_key} is {row.status}; only a space that has passed validation "
            "can be activated"
        )
    report = KbService.json_loads(row.validation_json) if row.validation_json else None
    if not report or not report.get("ok"):
        raise MigrationError(f"{row.space_key} has no passing validation on record")
    outgoing = embedding_space.active_row(db, user_id)
    if outgoing is None or outgoing.id == row.id:
        raise MigrationError("there is no other active space to switch from")
    space = embedding_space.of_row(row)
    try:
        _swap(db, outgoing, row)
        missing = int(embedding_space.chunks_missing_in(db, user_id, space).count())
        if missing:
            raise MigrationError(
                f"{missing} passage(s) have no vector in {row.space_key} yet "
                "(notes changed since validation); resume the migration and validate again"
            )
        db.commit()
    except Exception:
        db.rollback()
        raise
    vector_index.invalidate()
    db.refresh(row)
    logger.info("Embedding space %s activated for user %s", row.space_key, user_id)
    return row


def rollback(db: Session, user_id: int) -> dict:
    """Return to the space that was active before the last activation.

    The swap is atomic. Notes added or edited since then have no vector in
    the older space, so they are embedded into it straight afterwards; if
    that fails their documents are flagged and the next scan retries.
    """
    current = embedding_space.active_row(db, user_id)
    if current is None or not current.previous_space_id:
        raise MigrationError("there is no previous embedding space to roll back to")
    previous = get_space(db, user_id, current.previous_space_id)
    if previous.status != "retired":
        raise MigrationError(
            f"the previous space {previous.space_key} is {previous.status} and cannot be restored"
        )
    try:
        _swap(db, current, previous)
        db.commit()
    except Exception:
        db.rollback()
        raise
    vector_index.invalidate()
    space = embedding_space.of_row(previous)
    missing_before = int(embedding_space.chunks_missing_in(db, user_id, space).count())
    result = _embed_missing(db, user_id, space) if missing_before else {"embedded": 0, "failed": 0}
    flagged = 0
    still_missing = embedding_space.chunks_missing_in(db, user_id, space)
    doc_ids = [r[0] for r in still_missing.with_entities(KbChunk.document_id).distinct().all()]
    if doc_ids:
        flagged = (
            db.query(KbDocument)
            .filter(KbDocument.user_id == user_id, KbDocument.id.in_(doc_ids))
            .update({KbDocument.embedding_dirty: True}, synchronize_session=False)
        )
        db.commit()
    db.refresh(previous)
    logger.info("Rolled back to embedding space %s for user %s", previous.space_key, user_id)
    return {
        "active": previous.space_key,
        "retired": current.space_key,
        "caught_up_passages": int(result.get("embedded", 0)),
        "documents_flagged_for_embedding": int(flagged or 0),
    }


# --------------------------------------------------------------------------- #
# Cleanup
# --------------------------------------------------------------------------- #


def purge(db: Session, user_id: int, space_id: int, confirm: str | None = None) -> dict:
    """Delete the vectors of a retired or failed space.

    Without ``confirm`` this is a dry run that reports what would be deleted.
    With ``confirm`` equal to the space's key it deletes that space's rows of
    ``kb_embeddings`` and nothing else. It can be run again if interrupted.
    """
    row = get_space(db, user_id, space_id)
    if row.status == "active":
        raise MigrationError("the active embedding space cannot be purged")
    if row.status in ("building", "ready"):
        raise MigrationError(
            f"{row.space_key} is part of a migration in progress; cancel it before purging"
        )
    if _job_is_live(db, row):
        raise MigrationError(f"a job for {row.space_key} is still running")
    key = row.space_key
    count = _labelled_count(db, user_id, key)
    active = embedding_space.active_row(db, user_id)
    ends_rollback = active is not None and active.previous_space_id == row.id
    plan = {
        "space": key,
        "status": row.status,
        "vectors": count,
        "other_records": 0,
        "untouched": "documents, chunks, tags, graph edges and every other space",
        "ends_rollback": ends_rollback,
    }
    if confirm is None:
        return {"dry_run": True, **plan}
    if confirm != key:
        raise MigrationError(f"to purge this space, confirm with its key exactly: {key}")

    deleted = 0
    while True:
        ids = [
            r[0]
            for r in db.query(KbEmbedding.id)
            .filter(KbEmbedding.user_id == user_id, KbEmbedding.space == key)
            .limit(PURGE_BATCH)
            .all()
        ]
        if not ids:
            break
        deleted += (
            db.query(KbEmbedding)
            .filter(
                KbEmbedding.id.in_(ids),
                # Repeated on purpose: only this user's rows of exactly this space.
                KbEmbedding.user_id == user_id,
                KbEmbedding.space == key,
            )
            .delete(synchronize_session=False)
        )
        db.commit()
    row = get_space(db, user_id, space_id)
    row.status = "purged"
    row.purged_at = utcnow()
    row.vector_count = 0
    row.document_count = 0
    if ends_rollback and active is not None:
        active = embedding_space.active_row(db, user_id)
        active.previous_space_id = None
    db.commit()
    vector_index.invalidate()
    logger.info("Purged %s vectors of embedding space %s for user %s", deleted, key, user_id)
    return {"dry_run": False, **plan, "deleted": deleted}
