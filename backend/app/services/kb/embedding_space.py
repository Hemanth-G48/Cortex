"""Embedding spaces: which model a stored vector came from, and which space
is in use.

Two vectors can be compared only if the same model produced them. A space is
``(provider, model, dimension)``, written ``provider:model:dim``, for example
``fastembed:BAAI/bge-small-en-v1.5:384``. Identity is never the dimension
alone: two models of the same dimension are different spaces.

**The active space** is recorded in ``kb_embedding_spaces`` (one ``active``
row per user, enforced by a unique index). Ingestion writes vectors of the
active space, queries are embedded with its model, and every reader (search
index, near-duplicates, related notes, auto-link, integrity) loads only its
vectors. The embedding settings only choose the space of a brand-new index;
after that, changing the model is a migration (``embedding_migration``), not
a settings edit.

Vectors written before spaces were recorded have no ``space``, only a marker
(``kb_embeddings.model``) and a dimension:

- marker and dimension match the space's local embedder: accepted as it;
- the marker names a local embedder and contradicts the space: another space;
- any other marker: origin unknown, accepted, still length-checked by readers.

Starting a migration labels every unlabelled vector, so these rules only
matter for an index that has never been migrated.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass

from sqlalchemy import and_, func, or_
from sqlalchemy.orm import Session

from app.config import settings
from app.models import KbChunk, KbEmbedding, KbEmbeddingSpace
from app.services import embeddings
from app.services.kb import utcnow

logger = logging.getLogger(__name__)

HASH_PROVIDER = "hash"
HASH_MODEL = "token-hash"
FASTEMBED_PROVIDER = "fastembed"
UNLABELLED = "unlabelled"
# Markers that say which local embedder produced an unlabelled vector.
LOCAL_MARKERS = (embeddings.FASTEMBED_MODEL, embeddings.LOCAL_MODEL)


class EmbeddingUnavailable(RuntimeError):
    """The model of a space could not produce vectors of that space.

    Raised instead of falling back to another embedder: a vector is written
    under the space it really belongs to, or not at all.
    """


@dataclass(frozen=True)
class Space:
    provider: str
    model: str
    dim: int

    @property
    def id(self) -> str:
        return f"{self.provider}:{self.model}:{self.dim}"

    @property
    def marker(self) -> str:
        """What ``kb_embeddings.model`` holds for vectors of this space."""
        if self.provider == FASTEMBED_PROVIDER:
            return embeddings.FASTEMBED_MODEL
        if self.provider == HASH_PROVIDER:
            return embeddings.LOCAL_MODEL
        return self.model


def parse(key: str) -> Space:
    """``provider:model:dim`` → ``Space``. The model may itself contain ``:``."""
    provider, rest = key.split(":", 1)
    model, dim = rest.rsplit(":", 1)
    return Space(provider, model, int(dim))


def of_row(row: KbEmbeddingSpace) -> Space:
    return Space(row.provider, row.model, int(row.dim))


def for_marker(marker: str, dim: int) -> Space:
    """The space of a vector the local embedding chain returned with ``marker``."""
    if marker == embeddings.FASTEMBED_MODEL:
        return Space(FASTEMBED_PROVIDER, settings.EMBEDDINGS_LOCAL_MODEL, dim)
    if marker == embeddings.LOCAL_MODEL:
        return Space(HASH_PROVIDER, HASH_MODEL, dim)
    return Space("api", marker, dim)


def configured() -> Space:
    """The space the embedding settings describe.

    Used for a brand-new index, and reported by the audit when it differs
    from the active space. It does not decide what retrieval uses.
    """
    marker = embeddings.local_backend_marker()
    if marker == embeddings.FASTEMBED_MODEL:
        return for_marker(marker, embeddings.fastembed_dim())
    return for_marker(marker, int(settings.EMBEDDINGS_DIM))


# --------------------------------------------------------------------------- #
# Producing vectors
# --------------------------------------------------------------------------- #


def embed(space: Space, texts: list[str]) -> list[list[float]]:
    """Vectors of ``space`` for ``texts``, or ``EmbeddingUnavailable``.

    Never returns vectors of another space: every vector's length is checked,
    and a fallback embedder answering in place of the space's model is an error.
    """
    if not texts:
        return []
    if space.provider in (HASH_PROVIDER, FASTEMBED_PROVIDER) and space == configured():
        # The space the settings describe: the normal local chain (the shared,
        # warmed-up sentence model, or the hash embedder).
        vectors, marker = embeddings.backend_embed(texts, budget_check=False, force_local=True)
        if marker != space.marker:
            raise EmbeddingUnavailable(
                f"the local model for {space.id} is unavailable "
                f"(the '{marker}' fallback answered instead)"
            )
    elif space.provider == HASH_PROVIDER:
        vectors = embeddings.local_embed(texts, dim=space.dim)
    elif space.provider == FASTEMBED_PROVIDER:
        try:
            model = embeddings.fastembed_model(space.model)
            vectors = [[float(x) for x in vec] for vec in model.embed(texts)]
        except Exception as exc:  # noqa: BLE001 — any load or inference failure
            raise EmbeddingUnavailable(f"could not embed with {space.model}: {exc}") from exc
    else:
        raise EmbeddingUnavailable(
            f"documents are embedded locally; provider '{space.provider}' is not supported"
        )
    if len(vectors) != len(texts):
        raise EmbeddingUnavailable(
            f"{space.id} returned {len(vectors)} vectors for {len(texts)} texts"
        )
    for vec in vectors:
        if len(vec) != space.dim:
            raise EmbeddingUnavailable(
                f"{space.model} produced a vector of length {len(vec)}, "
                f"but the space {space.id} has dimension {space.dim}"
            )
    return vectors


def probe(provider: str, model: str | None = None, dim: int | None = None) -> Space:
    """Build the ``Space`` for a migration target, measuring the dimension by
    embedding one text with the model. Raises ``EmbeddingUnavailable`` when
    the model cannot be used."""
    provider = (provider or "").strip().lower()
    if provider == HASH_PROVIDER:
        return Space(HASH_PROVIDER, HASH_MODEL, int(dim or settings.EMBEDDINGS_DIM))
    if provider == FASTEMBED_PROVIDER:
        if not model or not model.strip():
            raise EmbeddingUnavailable("a fastembed space needs a model name")
        model = model.strip()
        try:
            sample = next(iter(embeddings.fastembed_model(model).embed(["dimension probe"])))
        except Exception as exc:  # noqa: BLE001
            raise EmbeddingUnavailable(f"could not load {model}: {exc}") from exc
        return Space(FASTEMBED_PROVIDER, model, len(sample))
    raise EmbeddingUnavailable(
        f"unknown provider '{provider}' (use '{FASTEMBED_PROVIDER}' or '{HASH_PROVIDER}')"
    )


def stamp(row: KbEmbedding, space: Space, vector: list[float]) -> None:
    """Record on ``row`` that ``vector`` belongs to ``space``."""
    row.model = space.marker
    row.dim = len(vector)
    row.space = space.id


# --------------------------------------------------------------------------- #
# Which vectors belong to a space
# --------------------------------------------------------------------------- #


def _classify(row_space: str | None, model: str | None, dim: int | None, space: Space) -> str:
    """``labelled`` | ``legacy`` | ``unknown`` | ``foreign`` for one vector."""
    if row_space is not None:
        return "labelled" if row_space == space.id else "foreign"
    if model in LOCAL_MARKERS:
        if model == space.marker and (dim is None or dim == space.dim):
            return "legacy"
        return "foreign"
    return "unknown"


def foreign(space: Space):
    """SQL condition: the vector is known to belong to another space.

    Mirrors ``_classify``. Spelled out, not written as a negation: a NULL
    ``space`` column would turn ``NOT (...)`` into NULL and match nothing.
    """
    return or_(
        and_(KbEmbedding.space.is_not(None), KbEmbedding.space != space.id),
        and_(
            KbEmbedding.space.is_(None),
            KbEmbedding.model.in_(LOCAL_MARKERS),
            or_(
                KbEmbedding.model != space.marker,
                and_(KbEmbedding.dim.is_not(None), KbEmbedding.dim != space.dim),
            ),
        ),
    )


def compatible(space: Space):
    """SQL condition: the vector may be compared in ``space``.

    Every query that loads vectors for comparison adds this with the active
    space (or, during validation, the candidate).
    """
    return or_(
        KbEmbedding.space == space.id,
        and_(
            KbEmbedding.space.is_(None),
            or_(
                KbEmbedding.model.is_(None),
                KbEmbedding.model.notin_(LOCAL_MARKERS),
                and_(
                    KbEmbedding.model == space.marker,
                    or_(KbEmbedding.dim.is_(None), KbEmbedding.dim == space.dim),
                ),
            ),
        ),
    )


def is_compatible(row: KbEmbedding, space: Space) -> bool:
    """The same rule as ``compatible`` for a loaded row."""
    return _classify(row.space, row.model, row.dim, space) != "foreign"


# --------------------------------------------------------------------------- #
# The active space
# --------------------------------------------------------------------------- #


def active_row(db: Session, user_id: int) -> KbEmbeddingSpace | None:
    return (
        db.query(KbEmbeddingSpace)
        .filter(KbEmbeddingSpace.user_id == user_id, KbEmbeddingSpace.status == "active")
        .first()
    )


def _inferred(db: Session, user_id: int) -> Space:
    """The space an index without a registry row is in.

    The most common recorded space among the user's vectors; failing that, the
    local embedder most unlabelled vectors name; failing that, the settings.
    A model change made in the settings before the registry existed therefore
    does not turn the existing vectors into strangers.
    """
    labelled = (
        db.query(KbEmbedding.space, func.count(KbEmbedding.id))
        .filter(KbEmbedding.user_id == user_id, KbEmbedding.space.is_not(None))
        .group_by(KbEmbedding.space)
        .order_by(func.count(KbEmbedding.id).desc())
        .first()
    )
    if labelled is not None:
        try:
            return parse(labelled[0])
        except (ValueError, TypeError):
            pass
    legacy = (
        db.query(KbEmbedding.model, KbEmbedding.dim, func.count(KbEmbedding.id))
        .filter(
            KbEmbedding.user_id == user_id,
            KbEmbedding.space.is_(None),
            KbEmbedding.model.in_(LOCAL_MARKERS),
            KbEmbedding.dim.is_not(None),
        )
        .group_by(KbEmbedding.model, KbEmbedding.dim)
        .order_by(func.count(KbEmbedding.id).desc())
        .first()
    )
    if legacy is not None:
        return for_marker(legacy[0], int(legacy[1]))
    return configured()


def active(db: Session, user_id: int) -> Space:
    """The one space retrieval and ingestion use for this user. Read-only."""
    row = active_row(db, user_id)
    return of_row(row) if row is not None else _inferred(db, user_id)


def ensure_active(db: Session, user_id: int) -> KbEmbeddingSpace:
    """The active registry row, created on first use. Commits when it creates."""
    row = active_row(db, user_id)
    if row is not None:
        return row
    space = _inferred(db, user_id)
    row = (
        db.query(KbEmbeddingSpace)
        .filter(KbEmbeddingSpace.user_id == user_id, KbEmbeddingSpace.space_key == space.id)
        .first()
    )
    if row is None:
        row = KbEmbeddingSpace(
            user_id=user_id,
            space_key=space.id,
            provider=space.provider,
            model=space.model,
            dim=space.dim,
        )
        db.add(row)
    row.status = "active"
    row.activated_at = utcnow()
    db.commit()
    db.refresh(row)
    return row


def embed_query(db: Session, user_id: int, text: str) -> tuple[Space, list[float]]:
    """The active space and ``text`` embedded in it. The caller must search
    that same space, so a query is never scored against another model."""
    space = active(db, user_id)
    return space, embed(space, [text])[0]


# --------------------------------------------------------------------------- #
# Reporting and labelling
# --------------------------------------------------------------------------- #


def vector_count(db: Session, user_id: int, space: Space) -> int:
    return int(
        db.query(func.count(KbEmbedding.id))
        .filter(KbEmbedding.user_id == user_id, compatible(space))
        .scalar()
        or 0
    )


def registered(db: Session, user_id: int) -> list[KbEmbeddingSpace]:
    return (
        db.query(KbEmbeddingSpace)
        .filter(KbEmbeddingSpace.user_id == user_id)
        .order_by(KbEmbeddingSpace.id.asc())
        .all()
    )


def summary(db: Session, user_id: int) -> dict:
    """What the audit reports: the active space and how the user's vectors
    divide between it, other registered spaces, and unregistered ones."""
    space = active(db, user_id)
    known = {row.space_key: row.status for row in registered(db, user_id)}
    rows = (
        db.query(KbEmbedding.space, KbEmbedding.model, KbEmbedding.dim, func.count(KbEmbedding.id))
        .filter(KbEmbedding.user_id == user_id)
        .group_by(KbEmbedding.space, KbEmbedding.model, KbEmbedding.dim)
        .all()
    )
    counts = {"labelled": 0, "legacy": 0, "unknown": 0}
    other_registered: dict[str, int] = {}
    unregistered: dict[str, int] = {}
    for row_space, model, dim, count in rows:
        kind = _classify(row_space, model, dim, space)
        if kind != "foreign":
            counts[kind] += int(count)
        elif row_space is not None and row_space in known:
            other_registered[row_space] = other_registered.get(row_space, 0) + int(count)
        else:
            name = row_space or f"{UNLABELLED}:{model}:{dim}"
            unregistered[name] = unregistered.get(name, 0) + int(count)
    settings_space = configured()
    return {
        "active": space.id,
        "provider": space.provider,
        "model": space.model,
        "dim": space.dim,
        # What the settings describe. Differs from ``active`` when the model
        # setting was changed without a migration; retrieval still uses active.
        "configured": settings_space.id,
        "configured_differs": settings_space.id != space.id,
        "labelled": counts["labelled"],
        "legacy_unlabelled": counts["legacy"],
        "unknown_origin": counts["unknown"],
        # Vectors of other registered spaces (candidates, retired): expected.
        "other_spaces": other_registered,
        # Vectors that belong to no registered space. Not used by any reader.
        "foreign": unregistered,
        "foreign_count": sum(unregistered.values()),
    }


def label_all(db: Session, user_id: int, space: Space) -> dict:
    """Give every unlabelled vector an explicit space. Does not commit.

    Unlabelled vectors that match ``space`` are labelled as it. The rest are
    labelled ``unlabelled:<marker>:<dim>``: a name for "origin not recorded"
    that no reader uses. No vector is changed. Run when a migration starts,
    so that from then on membership of a space is exact.
    """
    adopted = (
        db.query(KbEmbedding)
        .filter(
            KbEmbedding.user_id == user_id,
            KbEmbedding.space.is_(None),
            KbEmbedding.model == space.marker,
            or_(KbEmbedding.dim.is_(None), KbEmbedding.dim == space.dim),
        )
        .update({KbEmbedding.space: space.id}, synchronize_session=False)
    )
    leftovers = (
        db.query(KbEmbedding.model, KbEmbedding.dim)
        .filter(KbEmbedding.user_id == user_id, KbEmbedding.space.is_(None))
        .distinct()
        .all()
    )
    set_aside = 0
    for model, dim in leftovers:
        query = db.query(KbEmbedding).filter(
            KbEmbedding.user_id == user_id, KbEmbedding.space.is_(None)
        )
        query = query.filter(
            KbEmbedding.model.is_(None) if model is None else KbEmbedding.model == model
        )
        query = query.filter(KbEmbedding.dim.is_(None) if dim is None else KbEmbedding.dim == dim)
        set_aside += int(
            query.update(
                {KbEmbedding.space: f"{UNLABELLED}:{model}:{dim}"}, synchronize_session=False
            )
            or 0
        )
    return {"adopted": int(adopted or 0), "set_aside": set_aside}


def adopt_legacy(db: Session, user_id: int) -> int:
    """Label unlabelled vectors that carry the active space's marker and
    dimension as the active space. Returns the number of rows labelled.

    This is a statement by the owner that those vectors were produced by the
    active model. It changes no vector and is not run automatically.
    """
    space = of_row(ensure_active(db, user_id))
    updated = (
        db.query(KbEmbedding)
        .filter(
            KbEmbedding.user_id == user_id,
            KbEmbedding.space.is_(None),
            KbEmbedding.model == space.marker,
            or_(KbEmbedding.dim.is_(None), KbEmbedding.dim == space.dim),
        )
        .update({KbEmbedding.space: space.id}, synchronize_session=False)
    )
    db.commit()
    return int(updated or 0)


def chunks_missing_in(db: Session, user_id: int, space: Space):
    """Query of the user's chunks that have no vector in ``space``."""
    has_vector = (
        db.query(KbEmbedding.id)
        .filter(KbEmbedding.chunk_id == KbChunk.id, compatible(space))
        .exists()
    )
    return db.query(KbChunk).filter(KbChunk.user_id == user_id, ~has_vector)


def retire_unregistered(db: Session, user_id: int) -> int:
    """Register every space that has vectors but no registry row as retired.
    Returns the number of spaces registered. Does not commit.

    Unlabelled vectors that contradict the active space are first given the
    name ``unlabelled:<marker>:<dim>`` so they can be addressed. Nothing is
    deleted and no vector is changed: this only makes leftovers visible to
    the lifecycle commands, where purging them is an explicit choice.
    """
    space = active(db, user_id)
    contradicting = (
        db.query(KbEmbedding.model, KbEmbedding.dim)
        .filter(KbEmbedding.user_id == user_id, KbEmbedding.space.is_(None), foreign(space))
        .distinct()
        .all()
    )
    for model, dim in contradicting:
        query = db.query(KbEmbedding).filter(
            KbEmbedding.user_id == user_id, KbEmbedding.space.is_(None), KbEmbedding.model == model
        )
        query = query.filter(KbEmbedding.dim.is_(None) if dim is None else KbEmbedding.dim == dim)
        query.update({KbEmbedding.space: f"{UNLABELLED}:{model}:{dim}"}, synchronize_session=False)
    db.flush()

    known = {row.space_key for row in registered(db, user_id)}
    rows = (
        db.query(KbEmbedding.space, func.count(KbEmbedding.id))
        .filter(
            KbEmbedding.user_id == user_id,
            KbEmbedding.space.is_not(None),
            KbEmbedding.space != space.id,
        )
        .group_by(KbEmbedding.space)
        .all()
    )
    added = 0
    for key, count in rows:
        if key in known:
            continue
        try:
            parsed = parse(key)
            provider, model, dim = parsed.provider, parsed.model, parsed.dim
        except (ValueError, TypeError):
            provider, model, dim = "unknown", key[:150], 0
        db.add(
            KbEmbeddingSpace(
                user_id=user_id,
                space_key=key,
                provider=provider[:40],
                model=model[:150],
                dim=dim,
                status="retired",
                retired_at=utcnow(),
                vector_count=int(count),
                last_error="found by the integrity repair; no registry row accounted for it",
            )
        )
        added += 1
    db.flush()
    return added
