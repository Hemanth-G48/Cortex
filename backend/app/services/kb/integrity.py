"""Index integrity: audit and repair (see decision record 0003).

The index (chunks, vectors, graph edges) is derived from the documents. This
module checks the invariants that make it trustworthy and, on explicit
request, repairs what it finds.

``audit`` is read-only and safe to run at any time. ``repair`` changes data
and defaults to a dry run. Repair re-derives rather than deletes wherever it
can, never deletes a document, and never touches a manual edge.

Invariants (``docs/second-brain/target-architecture.md`` §5):

    I1  a vector describes the current text of its chunk
    I2  every vector has a chunk
    I3  every chunk of a clean document has a vector
    I4  all vectors in the index share one dimension
    I5  every edge's endpoints exist
    I6  a document has at most one duplicate-counter self-loop
"""

from __future__ import annotations

import logging

from sqlalchemy import func, or_
from sqlalchemy.orm import Session, aliased

from app.models import KbChunk, KbCitation, KbConcept, KbDocument, KbDocumentTag, KbEdge, KbEmbedding
from app.services import embeddings
from app.services.kb import embedding_space, vector_index

logger = logging.getLogger(__name__)

SAMPLE_SIZE = 10
_BATCH = 500


def _batched(ids: list[int]):
    for start in range(0, len(ids), _BATCH):
        yield ids[start : start + _BATCH]


# --------------------------------------------------------------------------- #
# Detection (read-only)
# --------------------------------------------------------------------------- #


def _stale_embeddings(db: Session, user_id: int) -> tuple[list[int], set[int]]:
    """I1 — embedding ids whose hash differs from their chunk's text hash."""
    rows = (
        db.query(
            KbEmbedding.id,
            KbChunk.document_id,
            KbChunk.content,
            KbEmbedding.content_hash,
        )
        .join(KbChunk, KbChunk.id == KbEmbedding.chunk_id)
        # The active space. A migration candidate is checked by its own
        # validation; a retired space is not kept up to date by design.
        .filter(
            KbEmbedding.user_id == user_id,
            embedding_space.compatible(embedding_space.active(db, user_id)),
        )
        .yield_per(1000)
    )
    stale_ids: list[int] = []
    doc_ids: set[int] = set()
    for emb_id, doc_id, content, stored_hash in rows:
        if embeddings.embedding_hash(content) != stored_hash:
            stale_ids.append(emb_id)
            doc_ids.add(doc_id)
    return stale_ids, doc_ids


def _orphan_embeddings(db: Session, user_id: int) -> list[int]:
    """I2 — embedding ids whose chunk no longer exists."""
    rows = (
        db.query(KbEmbedding.id)
        .outerjoin(KbChunk, KbChunk.id == KbEmbedding.chunk_id)
        .filter(KbEmbedding.user_id == user_id, KbChunk.id.is_(None))
        .all()
    )
    return [r[0] for r in rows]


# Rows that hang off a document and mean nothing without it. SQLite does not
# enforce foreign keys here, and some deletes (bulk deletes that bypass the ORM
# cascades) left these behind: 4,350 tag links and 7 citations on the live
# database. A citation's document is optional, so only non-null ids count.
_DOCUMENT_CHILDREN = (("document_tags", KbDocumentTag), ("kb_citations", KbCitation))


def _orphan_children(db: Session, user_id: int) -> dict[str, list[int]]:
    """I7 — ids of tag links and citations whose document no longer exists."""
    found: dict[str, list[int]] = {}
    for name, model in _DOCUMENT_CHILDREN:
        document_exists = (
            db.query(KbDocument.id).filter(KbDocument.id == model.document_id).exists()
        )
        found[name] = [
            row[0]
            for row in db.query(model.id).filter(
                model.user_id == user_id,
                model.document_id.is_not(None),
                ~document_exists,
            )
        ]
    return found


def _unembedded_clean_documents(db: Session, user_id: int) -> tuple[int, set[int]]:
    """I3 — chunks with no vector in the active space, on documents not
    flagged for embedding. A vector in another space does not count."""
    rows = (
        embedding_space.chunks_missing_in(db, user_id, embedding_space.active(db, user_id))
        .join(KbDocument, KbDocument.id == KbChunk.document_id)
        .filter(KbDocument.embedding_dirty.isnot(True))
        .with_entities(KbChunk.document_id, func.count(KbChunk.id))
        .group_by(KbChunk.document_id)
        .all()
    )
    return sum(n for _, n in rows), {doc_id for doc_id, _ in rows}


def _flagged_unembedded_documents(db: Session, user_id: int) -> set[int]:
    """Documents already flagged ``embedding_dirty`` that have a chunk with no
    vector in the active space."""
    rows = (
        embedding_space.chunks_missing_in(db, user_id, embedding_space.active(db, user_id))
        .join(KbDocument, KbDocument.id == KbChunk.document_id)
        .filter(KbDocument.embedding_dirty.is_(True))
        .with_entities(KbChunk.document_id)
        .distinct()
        .all()
    )
    return {r[0] for r in rows}


def _dangling_edges(db: Session, user_id: int) -> list[int]:
    """I5 — edge ids whose source, target document or target concept is gone."""
    source_doc = aliased(KbDocument)
    target_doc = aliased(KbDocument)
    missing_source = (
        db.query(KbEdge.id)
        .outerjoin(source_doc, source_doc.id == KbEdge.source_document_id)
        .filter(KbEdge.user_id == user_id, source_doc.id.is_(None))
    )
    missing_target = (
        db.query(KbEdge.id)
        .outerjoin(target_doc, target_doc.id == KbEdge.target_document_id)
        .filter(
            KbEdge.user_id == user_id,
            KbEdge.target_document_id.isnot(None),
            target_doc.id.is_(None),
        )
    )
    missing_concept = (
        db.query(KbEdge.id)
        .outerjoin(KbConcept, KbConcept.id == KbEdge.target_concept_id)
        .filter(
            KbEdge.user_id == user_id,
            KbEdge.target_type == "concept",
            KbConcept.id.is_(None),
        )
    )
    ids: set[int] = set()
    for query in (missing_source, missing_target, missing_concept):
        ids.update(r[0] for r in query.all())
    return sorted(ids)


def _extra_self_loops(db: Session, user_id: int) -> tuple[list[int], set[int]]:
    """I6 — all but the lowest-id DUPLICATE_OF self-loop per document.

    Returns the surplus edge ids and the documents that had a surplus.
    """
    rows = (
        db.query(KbEdge.id, KbEdge.source_document_id)
        .filter(
            KbEdge.user_id == user_id,
            KbEdge.relation == "DUPLICATE_OF",
            KbEdge.source_document_id == KbEdge.target_document_id,
        )
        .order_by(KbEdge.source_document_id, KbEdge.id)
        .all()
    )
    extra: list[int] = []
    affected: set[int] = set()
    seen: set[int] = set()
    for edge_id, doc_id in rows:
        if doc_id in seen:
            extra.append(edge_id)
            affected.add(doc_id)
        else:
            seen.add(doc_id)
    return extra, affected


def _suspect_duplicate_pairs(
    db: Session, user_id: int, invalid_doc_ids: set[int]
) -> list[int]:
    """Automatic DUPLICATE_OF pairs computed from vectors now known invalid."""
    if not invalid_doc_ids:
        return []
    rows = (
        db.query(KbEdge.id, KbEdge.source_document_id, KbEdge.target_document_id)
        .filter(
            KbEdge.user_id == user_id,
            KbEdge.relation == "DUPLICATE_OF",
            _not_manual(),
            KbEdge.source_document_id != KbEdge.target_document_id,
        )
        .yield_per(5000)
    )
    return [
        edge_id
        for edge_id, source_id, target_id in rows
        if source_id in invalid_doc_ids or target_id in invalid_doc_ids
    ]


def _minority_model_rows(db: Session, user_id: int) -> tuple[int, dict[str, int]]:
    """I4 (by model) — vectors not produced by the index's majority model.

    Vectors from different models live in different spaces even when their
    dimensions match, so cosine scores between them mean nothing. This happens
    when the local model fails mid-run and the hash fallback fills in, or when
    ``EMBEDDINGS_LOCAL_MODEL`` is changed without a backfill.
    """
    rows = (
        db.query(KbEmbedding.model, func.count(KbEmbedding.id))
        # Within the active space only. Other registered spaces hold another
        # model's vectors on purpose, and no reader mixes them in.
        .filter(
            KbEmbedding.user_id == user_id,
            embedding_space.compatible(embedding_space.active(db, user_id)),
        )
        .group_by(KbEmbedding.model)
        .all()
    )
    by_model = {str(model): int(count) for model, count in rows}
    if len(by_model) <= 1:
        return 0, by_model
    return sum(by_model.values()) - max(by_model.values()), by_model


def _collect(db: Session, user_id: int) -> dict:
    stale_ids, stale_docs = _stale_embeddings(db, user_id)
    orphan_ids = _orphan_embeddings(db, user_id)
    missing_chunks, missing_docs = _unembedded_clean_documents(db, user_id)
    # A chunk whose only vectors belong to another space counts as missing
    # above, so its document is re-embedded into the active space. The other
    # space's vectors are left as they are (Phase 3: never overwritten).
    invalid_docs = stale_docs | missing_docs
    self_loop_ids, self_loop_docs = _extra_self_loops(db, user_id)
    return {
        "stale_ids": stale_ids,
        "stale_docs": stale_docs,
        "orphan_ids": orphan_ids,
        "orphan_children": _orphan_children(db, user_id),
        "missing_chunks": missing_chunks,
        "missing_docs": missing_docs,
        "invalid_docs": invalid_docs,
        "dangling_ids": _dangling_edges(db, user_id),
        "self_loop_ids": self_loop_ids,
        "self_loop_docs": self_loop_docs,
        "suspect_pair_ids": _suspect_duplicate_pairs(db, user_id, invalid_docs),
    }


def _report(db: Session, user_id: int, found: dict) -> dict:
    index = vector_index.describe(db, user_id)
    mixed_count, by_model = _minority_model_rows(db, user_id)
    space = embedding_space.summary(db, user_id)
    checks = {
        "stale_embeddings": {
            "count": len(found["stale_ids"]),
            "documents": len(found["stale_docs"]),
            "sample_document_ids": sorted(found["stale_docs"])[:SAMPLE_SIZE],
        },
        "orphan_embeddings": {"count": len(found["orphan_ids"])},
        # Derived rows: removing them loses nothing, the note they described is gone.
        "orphan_children": {
            "count": sum(len(ids) for ids in found["orphan_children"].values()),
            "tables": {name: len(ids) for name, ids in found["orphan_children"].items()},
        },
        "unembedded_chunks": {
            "count": found["missing_chunks"],
            "documents": len(found["missing_docs"]),
            "sample_document_ids": sorted(found["missing_docs"])[:SAMPLE_SIZE],
        },
        "unusable_vectors": {"count": index["skipped"]},
        # Reported, not repaired: fixing it means re-embedding the minority
        # rows with the current model (``backfill``), which is the user's call.
        "mixed_model_vectors": {"count": mixed_count, "models": by_model},
        # Vectors that belong to no registered embedding space (a fallback
        # embedder filled in, or the model was changed before spaces were
        # tracked). No reader uses them. Repair registers their space as
        # retired, so it can be inspected and purged explicitly; it does not
        # delete or overwrite them.
        "foreign_space_vectors": {
            "count": space["foreign_count"],
            "spaces": space["foreign"],
        },
        "dangling_edges": {"count": len(found["dangling_ids"])},
        "duplicate_self_loops": {"count": len(found["self_loop_ids"])},
        "suspect_duplicate_pairs": {"count": len(found["suspect_pair_ids"])},
    }
    issues = sum(check["count"] for check in checks.values())
    return {
        "ok": issues == 0,
        "issues": issues,
        "totals": {
            "documents": db.query(func.count(KbDocument.id))
            .filter(KbDocument.user_id == user_id)
            .scalar()
            or 0,
            "chunks": db.query(func.count(KbChunk.id))
            .filter(KbChunk.user_id == user_id)
            .scalar()
            or 0,
            "embeddings": db.query(func.count(KbEmbedding.id))
            .filter(KbEmbedding.user_id == user_id)
            .scalar()
            or 0,
            "edges": db.query(func.count(KbEdge.id))
            .filter(KbEdge.user_id == user_id)
            .scalar()
            or 0,
            "index_vectors": index["vectors"],
            "index_dim": index["dim"],
        },
        "embedding_space": space,
        "checks": checks,
    }


def audit(db: Session, user_id: int) -> dict:
    """Check every index invariant. Read-only.

    Returns ``{ok, issues, totals, checks}`` where each check carries a
    ``count`` and, where useful, affected-document counts and sample ids.
    """
    return _report(db, user_id, _collect(db, user_id))


# --------------------------------------------------------------------------- #
# Repair (explicit, dry-run by default)
# --------------------------------------------------------------------------- #


def _not_manual():
    """Edges the user did not create by hand (NULL provenance counts as auto)."""
    return or_(KbEdge.provenance.is_(None), KbEdge.provenance != "manual")


def _delete_edges(
    db: Session, user_id: int, edge_ids: list[int], *, include_manual: bool = False
) -> int:
    deleted = 0
    for batch in _batched(edge_ids):
        query = db.query(KbEdge).filter(
            KbEdge.user_id == user_id, KbEdge.id.in_(batch)
        )
        if not include_manual:
            query = query.filter(_not_manual())
        deleted += query.delete(synchronize_session=False)
    return deleted


def repair(
    db: Session,
    user_id: int,
    *,
    dry_run: bool = True,
    reembed: bool = True,
    rescan_duplicates: bool = False,
) -> dict:
    """Repair what ``audit`` finds. Changes nothing unless ``dry_run=False``.

    Actions, in order:

    1. Delete vectors whose chunk no longer exists.
    2. Flag documents with stale or missing vectors ``embedding_dirty`` and,
       when ``reembed`` is true, re-embed them in place with the local model.
    3. Delete edges whose endpoints no longer exist.
    4. Keep one duplicate-counter self-loop per document (weight reset to 1).
    5. Delete automatic duplicate pairs that were computed from invalid
       vectors; ``rescan_duplicates`` recomputes them from the repaired ones.

    Returns ``{dry_run, before, actions, after}``. On a dry run ``actions``
    holds what would be done and ``after`` is ``None``.
    """
    found = _collect(db, user_id)
    before = _report(db, user_id, found)
    actions = {
        "orphan_embeddings_deleted": len(found["orphan_ids"]),
        "orphan_children_deleted": sum(len(ids) for ids in found["orphan_children"].values()),
        "documents_marked_for_embedding": len(found["invalid_docs"]),
        "chunks_reembedded": 0,
        "dangling_edges_deleted": len(found["dangling_ids"]),
        "self_loops_collapsed": len(found["self_loop_ids"]),
        "suspect_duplicate_pairs_deleted": len(found["suspect_pair_ids"]),
        "duplicate_pairs_rescanned": None,
        # Spaces whose vectors no registry row accounts for. They are
        # registered as retired (nothing is deleted) so they can be purged
        # explicitly with the embedding-space commands.
        "unregistered_spaces_retired": len(before["embedding_space"]["foreign"]),
    }
    if dry_run:
        return {"dry_run": True, "before": before, "actions": actions, "after": None}

    # 1. Vectors with no chunk describe nothing.
    for batch in _batched(found["orphan_ids"]):
        db.query(KbEmbedding).filter(
            KbEmbedding.user_id == user_id, KbEmbedding.id.in_(batch)
        ).delete(synchronize_session=False)

    # Tag links and citations of notes that no longer exist.
    for name, model in _DOCUMENT_CHILDREN:
        for batch in _batched(found["orphan_children"][name]):
            db.query(model).filter(model.user_id == user_id, model.id.in_(batch)).delete(
                synchronize_session=False
            )

    actions["unregistered_spaces_retired"] = embedding_space.retire_unregistered(db, user_id)

    # 2. Flag for re-embedding. The embedder overwrites a stale row in place
    #    (it compares the stored hash with the chunk's current text), so no
    #    vector is deleted here.
    invalid_docs = sorted(found["invalid_docs"])
    for batch in _batched(invalid_docs):
        db.query(KbDocument).filter(
            KbDocument.user_id == user_id, KbDocument.id.in_(batch)
        ).update({KbDocument.embedding_dirty: True}, synchronize_session=False)

    # 3–5. Derived graph rows.
    #      An edge with a missing endpoint is unusable whoever created it, so
    #      dangling edges are removed even when manual.
    actions["dangling_edges_deleted"] = _delete_edges(
        db, user_id, found["dangling_ids"], include_manual=True
    )
    actions["self_loops_collapsed"] = _delete_edges(db, user_id, found["self_loop_ids"])
    actions["suspect_duplicate_pairs_deleted"] = _delete_edges(
        db, user_id, found["suspect_pair_ids"]
    )
    # The surviving counter was inflated by the rows just removed.
    for batch in _batched(sorted(found["self_loop_docs"])):
        db.query(KbEdge).filter(
            KbEdge.user_id == user_id,
            KbEdge.relation == "DUPLICATE_OF",
            KbEdge.source_document_id == KbEdge.target_document_id,
            KbEdge.source_document_id.in_(batch),
            _not_manual(),
        ).update({KbEdge.weight: 1.0}, synchronize_session=False)
    db.commit()
    vector_index.invalidate()

    # Documents an earlier, interrupted repair flagged but never embedded are
    # no longer "invalid" (the flag makes them pending), so pick them up here
    # or a rerun would leave them without vectors.
    to_embed = sorted(set(invalid_docs) | _flagged_unembedded_documents(db, user_id))
    if reembed and to_embed:
        from app.services.kb.embedder import embed_dirty_batch

        result = embed_dirty_batch(db, user_id, to_embed)
        actions["chunks_reembedded"] = int(result.get("embedded", 0))
        vector_index.invalidate()

    if rescan_duplicates:
        from app.services.kb.neardup import scan_duplicates

        actions["duplicate_pairs_rescanned"] = len(scan_duplicates(db, user_id))

    logger.info("KB integrity repair for user %s: %s", user_id, actions)
    return {
        "dry_run": False,
        "before": before,
        "actions": actions,
        "after": audit(db, user_id),
    }


__all__ = ["audit", "repair"]
