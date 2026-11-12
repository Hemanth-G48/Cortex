"""Embedding pipeline for the Knowledge Core (Second Brain Phase 2, Idea 11–12).

Provides the source-of-truth write path for chunk embeddings,
index sync from the database, and per-user stats.

Functions:
- ``embed_document_chunks`` — embed a doc's chunks, writing KbEmbedding rows.
- ``sync_index`` — rebuild the active store from kb_embeddings rows.
- ``stats`` — per-user Knowledge Core statistics.
"""
from __future__ import annotations

import json
import logging

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.config import settings
from app.models import KbChunk, KbDocument, KbEdge, KbEmbedding, KbTag, KbConcept
from app.services import embeddings
from app.services.kb import KbService, embedding_space, utcnow
from app.services.vector_store import get_store

logger = logging.getLogger(__name__)


def embed_document_chunks(db: Session, user_id: int, doc_id: int) -> dict:
    """Embed all un-embedded chunks of a document in a single transaction.

    Skips chunks whose ``content_hash`` already has an embedding row
    (cache hit).  Enforces the per-day embedding budget; falls back
    to the deterministic local embedder when the provider is
    unavailable.  Writes ``KbEmbedding`` rows and the chunk rows in
    the same transaction (phrase 17).  Sets ``doc.embedding_dirty = False``
    on success.

    Returns ``{"embedded": n, "skipped": n, "total": n}``.
    """
    doc = (
        db.query(KbDocument)
        .filter(KbDocument.id == doc_id, KbDocument.user_id == user_id)
        .first()
    )
    if doc is None:
        return {"embedded": 0, "skipped": 0, "total": 0}

    chunks = (
        db.query(KbChunk)
        .filter(KbChunk.document_id == doc_id, KbChunk.user_id == user_id)
        .order_by(KbChunk.seq)
        .all()
    )

    embedded = 0
    skipped = 0
    total = len(chunks)

    # Existing embedding rows for these chunks, keyed by chunk id. A chunk is
    # skipped ONLY when its *current* content hash already has a row — a stale
    # row left by a previous chunk that occupied the same row id (SQLite
    # reuses row ids after deletes) must never shadow the new content.
    # Vectors are written in, and reused from, the active embedding space only.
    # Vectors of other spaces (a migration candidate, a retired model) are
    # separate rows and are never read or overwritten here.
    space_now = embedding_space.of_row(embedding_space.ensure_active(db, user_id))
    existing_by_chunk: dict[int, KbEmbedding] = {}
    if chunks:
        chunk_ids = [c.id for c in chunks]
        existing_by_chunk = {
            row.chunk_id: row
            for row in db.query(KbEmbedding)
            .filter(
                KbEmbedding.user_id == user_id,
                KbEmbedding.chunk_id.in_(chunk_ids),
                embedding_space.compatible(space_now),
            )
            .all()
        }

    texts_to_embed: list[str] = []
    chunk_indices: list[int] = []  # index into chunks list

    for idx, chunk in enumerate(chunks):
        row = existing_by_chunk.get(chunk.id)
        if (
            row is not None
            and row.content_hash == embeddings.embedding_hash(chunk.content)
            and embedding_space.is_compatible(row, space_now)
        ):
            skipped += 1
            continue
        texts_to_embed.append(chunk.content)
        chunk_indices.append(idx)

    if not texts_to_embed:
        doc.embedding_dirty = False
        db.add(doc)
        db.commit()
        return {"embedded": 0, "skipped": skipped, "total": total}

    # Embedded locally with the active space's model. Raises rather than
    # falling back to another embedder, so a vector is never stored under a
    # space it does not belong to; the document stays ``embedding_dirty``.
    vectors = embedding_space.embed(space_now, texts_to_embed)

    dim = settings.EMBEDDINGS_DIM
    now = utcnow()

    for i, vec in enumerate(vectors):
        chunk = chunks[chunk_indices[i]]
        h = embeddings.embedding_hash(chunk.content)
        # Update-in-place when a stale row occupies this chunk id (content
        # changed under a reused row id) — insert only when none exists, so a
        # chunk never ends up with two embedding rows.
        row = existing_by_chunk.get(chunk.id)
        if row is None:
            row = KbEmbedding(user_id=user_id, chunk_id=chunk.id)
            db.add(row)
        # Marker, real vector length and the space the vector belongs to.
        embedding_space.stamp(row, space_now, vec)
        row.content_hash = h
        row.vector = KbService.json_dumps(vec)
        row.created_at = now
        embedded += 1

    doc.embedding_dirty = False
    db.add(doc)
    db.commit()

    return {"embedded": embedded, "skipped": skipped, "total": total}


def embed_dirty_batch(
    db: Session,
    user_id: int,
    doc_ids: list[int] | None = None,
    batch_size: int = 512,
) -> dict:
    """Embed every pending chunk of dirty documents in large GPU-friendly batches.

    The reindex job runs this **once** before the per-document stages so the
    local fastembed (onnxruntime-GPU) model sees big batches (hundreds of
    texts) instead of one call per document with 1-4 chunks — that is what
    actually keeps the GPU busy. Provider budget is still enforced for the
    provider leg (fastembed/local rows are budget-exempt, so offline/GPU
    embedding never hits the cap).

    Skips chunks whose ``content_hash`` already has an embedding row (cache
    hit), clears ``embedding_dirty`` on every processed document, and commits
    once at the end.

    Returns ``{"docs": n, "chunks": n, "embedded": n, "skipped": n, "batches": n}``.
    """
    query = db.query(KbDocument).filter(
        KbDocument.user_id == user_id,
        KbDocument.embedding_dirty == True,  # noqa: E712
    )
    if doc_ids is not None:
        query = query.filter(KbDocument.id.in_(doc_ids))
    docs = query.order_by(KbDocument.id.asc()).all()
    if not docs:
        return {"docs": 0, "chunks": 0, "embedded": 0, "skipped": 0, "batches": 0}

    doc_ids_set = {d.id for d in docs}
    chunks = (
        db.query(KbChunk)
        .filter(
            KbChunk.user_id == user_id,
            KbChunk.document_id.in_(doc_ids_set),
        )
        .order_by(KbChunk.document_id.asc(), KbChunk.seq.asc())
        .all()
    )

    # Existing embedding rows for these chunks, keyed by chunk id; a chunk is
    # pending unless its CURRENT content hash already has a row (a stale row
    # under a reused chunk id must not shadow new content — see
    # embed_document_chunks).
    # Vectors are written in, and reused from, the active embedding space only.
    # Vectors of other spaces (a migration candidate, a retired model) are
    # separate rows and are never read or overwritten here.
    space_now = embedding_space.of_row(embedding_space.ensure_active(db, user_id))
    existing_by_chunk: dict[int, KbEmbedding] = {}
    if chunks:
        chunk_ids = [c.id for c in chunks]
        existing_by_chunk = {
            row.chunk_id: row
            for row in db.query(KbEmbedding)
            .filter(
                KbEmbedding.user_id == user_id,
                KbEmbedding.chunk_id.in_(chunk_ids),
                embedding_space.compatible(space_now),
            )
            .all()
        }

    # (chunk, text, hash) triples that still need a vector.
    pending: list[tuple[KbChunk, str, str]] = []
    for chunk in chunks:
        h = embeddings.embedding_hash(chunk.content)
        row = existing_by_chunk.get(chunk.id)
        if (
            row is not None
            and row.content_hash == h
            and embedding_space.is_compatible(row, space_now)
        ):
            continue
        pending.append((chunk, chunk.content, h))

    embedded = 0
    batches = 0
    dim = settings.EMBEDDINGS_DIM
    now = utcnow()

    for start in range(0, len(pending), batch_size):
        batch = pending[start : start + batch_size]
        texts = [content for _, content, _ in batch]
        # force_local=True skips the provider (omniroute) and goes directly to local embedding.
        vectors = embedding_space.embed(space_now, texts)
        batches += 1
        for (chunk, _, h), vec in zip(batch, vectors):
            # Update-in-place for stale rows under a reused chunk id (see
            # embed_document_chunks) — never two rows for one chunk.
            row = existing_by_chunk.get(chunk.id)
            if row is None:
                row = KbEmbedding(user_id=user_id, chunk_id=chunk.id)
                db.add(row)
            embedding_space.stamp(row, space_now, vec)
            row.content_hash = h
            row.vector = KbService.json_dumps(vec)
            row.created_at = now
            embedded += 1
        # Commit less frequently for GPU workloads to reduce DB overhead.
        # Commit every 3 batches instead of every batch - this balances
        # performance with data safety for large GPU batches.
        if batches % 3 == 0 or start + batch_size >= len(pending):
            db.commit()

    for doc in docs:
        doc.embedding_dirty = False
        db.add(doc)
    db.commit()

    return {
        "docs": len(docs),
        "chunks": len(chunks),
        "embedded": embedded,
        "skipped": len(chunks) - len(pending),
        "batches": batches,
    }


def embed_after_ingest(db: Session, user_id: int, doc_ids: list[int]) -> dict:
    """The embedding stage of ingestion (decision record 0002).

    Called by the scan and upload paths for the documents they just ingested,
    so new and edited notes are semantically searchable without a manual
    reindex. Uses the local model only — no network, no LLM budget.

    Best-effort: a failure here never fails the ingest. The documents keep
    ``embedding_dirty = True`` (keyword search still finds them) and the next
    scan or reindex retries. Returns the ``embed_dirty_batch`` summary, with an
    ``error`` key when the stage failed. ``KB_EMBED_ON_INGEST=false`` turns the
    stage off.
    """
    empty = {"docs": 0, "chunks": 0, "embedded": 0, "skipped": 0, "batches": 0}
    if not doc_ids or not KbService.bool_setting("KB_EMBED_ON_INGEST", True):
        return empty
    try:
        result = embed_dirty_batch(db, user_id, list(doc_ids))
        # While a migration is building another space, keep it in step with
        # what was just ingested (best-effort; validation is the real gate).
        from app.services.kb import embedding_migration

        embedding_migration.top_up_candidates(db, user_id, list(doc_ids))
        return result
    except Exception as exc:  # noqa: BLE001 — ingestion must not fail on embedding
        logger.exception("Embedding after ingest failed for %s documents", len(doc_ids))
        db.rollback()
        return {**empty, "error": str(exc)[:300]}


def sync_index(db: Session, user_id: int) -> dict:
    """Rebuild the active vector store from kb_embeddings rows for a user.

    Idempotent — clears the store then re-adds every vector.
    The file store is saved to disk so a fresh instance (post-restart)
    picks up the same data (phrase 19).

    Returns ``{"vectors": n, "dim": d}``.
    """
    store = get_store()
    store.clear()

    # The active embedding space only: one store never holds two models' vectors.
    space = embedding_space.active(db, user_id)
    rows = (
        db.query(KbEmbedding)
        .filter(KbEmbedding.user_id == user_id, embedding_space.compatible(space))
        .all()
    )

    dim = space.dim
    ids: list[str] = []
    vectors: list[list[float]] = []

    for row in rows:
        vec = KbService.json_loads(row.vector)
        if vec is None or not isinstance(vec, list):
            continue
        # Normalize dimension to match the configured dim.
        vec = list(vec)
        if len(vec) > dim:
            vec = vec[:dim]
        elif len(vec) < dim:
            vec = vec + [0.0] * (dim - len(vec))
        ids.append(f"chunk:{row.chunk_id}")
        vectors.append(vec)

    if ids:
        store.add(ids, vectors)

    # Persist if the store is file-backed (no-op for in-memory).
    if hasattr(store, "save"):
        store.save()

    return {"vectors": len(ids), "dim": dim}


def stats(db: Session, user_id: int) -> dict:
    """Per-user Knowledge Core statistics (phrase 20).

    Returns a dict matching ``KbStatsResponse`` fields.
    """
    document_count = db.query(KbDocument).filter(KbDocument.user_id == user_id).count()
    chunk_count = db.query(KbChunk).filter(KbChunk.user_id == user_id).count()
    # Counts cover the active embedding space; a migration candidate or a
    # retired space would otherwise count every passage twice.
    in_active = embedding_space.compatible(embedding_space.active(db, user_id))
    embedding_count = (
        db.query(KbEmbedding).filter(KbEmbedding.user_id == user_id, in_active).count()
    )

    # Distinct documents that have at least one embedding.
    embedded_documents = (
        db.query(KbChunk.document_id)
        .join(KbEmbedding, KbChunk.id == KbEmbedding.chunk_id)
        .filter(KbEmbedding.user_id == user_id, in_active)
        .distinct()
        .count()
    )

    tag_count = db.query(KbTag).filter(KbTag.user_id == user_id).count()
    edge_count = db.query(KbEdge).filter(KbEdge.user_id == user_id).count()
    duplicate_count = (
        db.query(KbEdge)
        .filter(KbEdge.user_id == user_id, KbEdge.relation == "DUPLICATE_OF")
        .count()
    )

    total_tokens = (
        db.query(func.sum(KbChunk.token_estimate))
        .scalar()
    ) or 0

    budget = embeddings.embedding_budget(db, user_id)
    embeddings_today = budget["today"]
    embeddings_limit = budget["limit"]

    dirty_documents = (
        db.query(KbDocument)
        .filter(KbDocument.user_id == user_id, KbDocument.embedding_dirty == True)
        .count()
    )

    concept_count = db.query(KbConcept).filter(KbConcept.user_id == user_id).count()

    # Audit defect #67: the vault's real activity window, so analytics views can
    # size their range from the first note instead of a fixed constant.
    oldest_created, newest_created = (
        db.query(func.min(KbDocument.created_at), func.max(KbDocument.created_at))
        .filter(KbDocument.user_id == user_id)
        .first()
    )

    return {
        "document_count": document_count,
        "chunk_count": chunk_count,
        "embedding_count": embedding_count,
        "embedded_documents": embedded_documents,
        "tag_count": tag_count,
        "concept_count": concept_count,
        "edge_count": edge_count,
        "duplicate_count": duplicate_count,
        "total_tokens": total_tokens,
        "embeddings_today": embeddings_today,
        "embeddings_limit": embeddings_limit,
        "inferences_today": 0,
        "inference_limit": settings.KB_INFER_DAILY_BUDGET,
        "dirty_documents": dirty_documents,
        "oldest_document_date": oldest_created.date().isoformat() if oldest_created else None,
        "newest_document_date": newest_created.date().isoformat() if newest_created else None,
    }