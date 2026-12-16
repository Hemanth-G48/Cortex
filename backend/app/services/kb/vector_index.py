"""In-process vector index over ``kb_embeddings``.

``kb_embeddings`` in SQLite is the only persistent store of vectors. This
module serves nearest-neighbour queries from a normalized numpy matrix held in
process memory, so a search does not re-read and JSON-decode every vector.

The matrix is a cache, never a source of truth. It is rebuilt when either of
these changes:

- a signature of the table (row count, highest id, latest ``created_at``),
  which catches committed writes from any session or process;
- a process-local generation counter bumped by ORM writes to ``KbEmbedding``
  and by ``invalidate()``, which catches writes the signature cannot see
  (an in-place vector update that keeps the same timestamp).

Rows that fail to decode, or whose length differs from the index dimension,
are skipped individually and counted; they never disable the whole index.
See ``docs/second-brain/decisions/0001-sqlite-vectors-with-in-process-index.md``.
"""

from __future__ import annotations

import json
import logging
import threading
from dataclasses import dataclass

import numpy as np
from sqlalchemy import event, func
from sqlalchemy.orm import Session

from app.models import KbChunk, KbDocument, KbEmbedding
from app.services.kb import embedding_space
from app.services.kb.embedding_space import Space
from app.services.kb.retirement import RETIRED_STATUSES, active_document_ids

logger = logging.getLogger(__name__)


@dataclass
class _Index:
    signature: tuple
    generation: int
    chunk_ids: np.ndarray  # shape (n,), int64
    matrix: np.ndarray  # shape (n, dim), float32, rows L2-normalized
    dim: int
    skipped: int


_lock = threading.Lock()
_cache: dict[tuple[int, int, str], _Index] = {}
_generation = 0


def invalidate() -> None:
    """Drop every cached index. Call after writing vectors outside the ORM."""
    global _generation
    with _lock:
        _generation += 1
        _cache.clear()


def _bump_generation(*_args) -> None:
    global _generation
    _generation += 1


for _event_name in ("after_insert", "after_update", "after_delete"):
    event.listen(KbEmbedding, _event_name, _bump_generation)


def _signature(db: Session, user_id: int, space: Space) -> tuple:
    count, max_id, max_created = (
        db.query(
            func.count(KbEmbedding.id),
            func.max(KbEmbedding.id),
            func.max(KbEmbedding.created_at),
        )
        .filter(KbEmbedding.user_id == user_id, embedding_space.compatible(space))
        .one()
    )
    # Archiving or deleting a document writes no vectors, so the live count is
    # part of the signature; otherwise a cached index would keep its vectors.
    live = (
        db.query(func.count(KbDocument.id))
        .filter(KbDocument.user_id == user_id, KbDocument.status.notin_(RETIRED_STATUSES))
        .scalar()
    )
    return (int(count or 0), int(max_id or 0), str(max_created or ""), space.id, int(live or 0))


def _build(
    db: Session, user_id: int, space: Space, signature: tuple, generation: int
) -> _Index:
    rows = (
        db.query(KbEmbedding.chunk_id, KbEmbedding.vector)
        .join(KbChunk, KbChunk.id == KbEmbedding.chunk_id)
        .join(KbDocument, KbDocument.id == KbChunk.document_id)
        # One index holds one embedding space. A query is embedded with that
        # space's model, and a score against another model's vector is
        # meaningless. Retired documents (deleted, archived) are left out here.
        .filter(
            KbEmbedding.user_id == user_id,
            embedding_space.compatible(space),
            KbChunk.document_id.in_(active_document_ids(user_id)),
        )
        # Row order is the tie-break for equal scores (see search): relative
        # path, then position in the document. Chunk ids follow insertion order.
        .order_by(KbDocument.path_rel, KbChunk.seq, KbEmbedding.chunk_id)
        .all()
    )
    decoded: list[tuple[int, list[float]]] = []
    skipped = 0
    for chunk_id, raw in rows:
        try:
            vec = json.loads(raw)
        except (ValueError, TypeError):
            skipped += 1
            continue
        if not isinstance(vec, list) or not vec:
            skipped += 1
            continue
        decoded.append((chunk_id, vec))

    if not decoded:
        return _Index(
            signature=signature,
            generation=generation,
            chunk_ids=np.zeros(0, dtype=np.int64),
            matrix=np.zeros((0, 0), dtype=np.float32),
            dim=0,
            skipped=skipped,
        )

    # The index dimension is the space's. A row of any other length cannot
    # belong to it, whatever its label says; skip it.
    dim = space.dim
    kept = [(cid, vec) for cid, vec in decoded if len(vec) == dim]
    skipped += len(decoded) - len(kept)
    if not kept:
        return _Index(
            signature=signature,
            generation=generation,
            chunk_ids=np.zeros(0, dtype=np.int64),
            matrix=np.zeros((0, 0), dtype=np.float32),
            dim=0,
            skipped=skipped,
        )

    matrix = np.asarray([vec for _, vec in kept], dtype=np.float32)
    norms = np.linalg.norm(matrix, axis=1, keepdims=True)
    norms[norms == 0] = 1.0
    matrix = matrix / norms
    chunk_ids = np.asarray([cid for cid, _ in kept], dtype=np.int64)

    if skipped:
        logger.warning(
            "Vector index for user %s skipped %s unusable embedding rows "
            "(run the integrity audit)",
            user_id,
            skipped,
        )
    return _Index(
        signature=signature,
        generation=generation,
        chunk_ids=chunk_ids,
        matrix=matrix,
        dim=dim,
        skipped=skipped,
    )


def _get(db: Session, user_id: int, space: Space | None = None) -> _Index:
    # One cached index per space: the active one for normal retrieval, and a
    # candidate's while it is being validated. They never share a matrix.
    space = space or embedding_space.active(db, user_id)
    key = (id(db.get_bind()), user_id, space.id)
    signature = _signature(db, user_id, space)
    with _lock:
        generation = _generation
        cached = _cache.get(key)
        if (
            cached is not None
            and cached.signature == signature
            and cached.generation == generation
        ):
            return cached
    index = _build(db, user_id, space, signature, generation)
    with _lock:
        # Only keep the result if nothing was written while it was being built.
        if _generation == generation:
            _cache[key] = index
    return index


def describe(db: Session, user_id: int, space: Space | None = None) -> dict:
    """Size, dimension and skipped-row count of the user's index for ``space``
    (default: the active space)."""
    index = _get(db, user_id, space)
    return {
        "vectors": int(index.chunk_ids.shape[0]),
        "dim": index.dim,
        "skipped": index.skipped,
    }


def search(
    db: Session,
    user_id: int,
    query_vector: list[float],
    limit: int = 20,
    exclude_chunk_ids: set[int] | None = None,
    space: Space | None = None,
) -> list[tuple[int, float]]:
    """Top ``limit`` ``(chunk_id, cosine_similarity)`` pairs, best first.

    Returns ``[]`` when the user has no vectors or the query vector's length
    differs from the index dimension (a query from a different model).
    """
    index = _get(db, user_id, space)
    n = int(index.chunk_ids.shape[0])
    if n == 0 or limit <= 0:
        return []
    query = np.asarray(query_vector, dtype=np.float32)
    if query.ndim != 1 or query.shape[0] != index.dim:
        logger.warning(
            "Query vector length %s does not match index dimension %s; "
            "semantic search skipped",
            query.shape[0] if query.ndim == 1 else "?",
            index.dim,
        )
        return []
    norm = float(np.linalg.norm(query))
    if norm == 0:
        return []
    sims = index.matrix @ (query / norm)

    # Over-fetch by the number of exclusions so the result is still full.
    want = min(n, limit + len(exclude_chunk_ids or ()))
    if want < n:
        top = np.argpartition(-sims, want - 1)[:want]
    else:
        top = np.arange(n)
    # Similarity desc, then row position asc: rows are built in relative-path
    # order, so ties do not depend on where the vault lives.
    top = sorted(top, key=lambda i: (-float(sims[i]), int(i)))

    results: list[tuple[int, float]] = []
    for i in top:
        chunk_id = int(index.chunk_ids[i])
        if exclude_chunk_ids and chunk_id in exclude_chunk_ids:
            continue
        results.append((chunk_id, float(sims[i])))
        if len(results) >= limit:
            break
    return results


__all__ = ["describe", "invalidate", "search"]
