"""Knowledge-graph helpers (Idea 16, phrases 51-58).

**Responsibility (audit M8):** this module owns *graph construction and
edge vocabulary* — creating/querying ``KbEdge`` rows (wikilinks, MENTIONS,
RELATED), the canonical relation vocabulary (``RELATION_VOCAB``), and
concept/document link aggregation. Sibling module ``connect.py`` owns
*suggestion ranking* — deciding which links are worth proposing for a newly
ingested note. Keep ranking heuristics out of here; keep edge mechanics out
of there.

Every function is user-scoped — ``user_id`` filters all queries.
"""

from __future__ import annotations

import logging
import re
from collections import defaultdict

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.config import settings
from app.models import KbConcept, KbDocument, KbDocumentTag, KbEdge, KbTag
from app.schemas.kb import KbGraphEdge, KbGraphNode, KbGraphResponse
from app.services.kb import KbService, utcnow
from app.services.kb.retirement import RETIRED_STATUSES
from app.services.kb.tag_approval import approved_tag_clause

logger = logging.getLogger(__name__)

# Relation vocabulary (phrase 51).
RELATION_VOCAB = {
    "WIKILINK", "BACKLINK", "CITES", "MENTIONS", "RELATED",
    "SHARES_CONCEPT", "SYNONYM_OF", "DEPENDS_ON", "DUPLICATE_OF",
}

# Regex for [[target]] wikilinks — captures the target, optional section
# anchor (#...), and optional display alias (|...).
WIKILINK_RE = re.compile(r"\[\[([^\]|#]+)(#[^\]|]*)?(\|[^\]]*)?\]\]")


def parse_wikilinks(text: str) -> list[str]:
    """Extract wikilink targets from ``text``.

    Strips section anchors (``#...``) and display aliases (``|...``),
    trims whitespace, and drops empty results.

    Examples matched:
        [[Note name]]           → "Note name"
        [[Folder/Note]]         → "Folder/Note"
        [[Note#Section]]        → "Note"
        [[Note|Alias]]          → "Note"
        [[Note#Sec|Alias]]      → "Note"
    """
    targets: list[str] = []
    for raw in WIKILINK_RE.findall(text):
        # raw[0] is the target path before any # or |
        target = raw[0].strip()
        if target:
            targets.append(target)
    return targets


def add_edge(
    db: Session,
    user_id: int,
    source_document_id: int,
    *,
    target_document_id: int | None = None,
    relation: str = "RELATED",
    weight: float = 1.0,
    provenance: str = "auto",
    target_type: str = "document",
    target_concept_id: int | None = None,
    overwrite: bool = True,
    min_weight: float | None = None,
) -> KbEdge | None:
    """Upsert a ``KbEdge`` for ``user_id``.

    Dedupe key: ``(user_id, source_document_id, target_document_id,
    target_concept_id, relation)``.  When ``overwrite=True`` an existing
    row is updated in place (weight/provenance refreshed) instead of
    inserting a duplicate.  Returns the edge, or ``None`` when the weight
    is below ``min_weight`` (default ``KB_EDGE_MIN_WEIGHT``) or the target
    cannot be resolved.  Readers apply ``KB_EDGE_MIN_WEIGHT`` themselves.
    """
    floor = settings.KB_EDGE_MIN_WEIGHT if min_weight is None else min_weight
    if weight < floor:
        return None

    if target_document_id is None and target_concept_id is None:
        return None

    # Normalise relation to uppercase.
    relation = relation.upper()
    if relation not in RELATION_VOCAB:
        relation = "RELATED"

    existing = (
        db.query(KbEdge)
        .filter(
            KbEdge.user_id == user_id,
            KbEdge.source_document_id == source_document_id,
            KbEdge.target_document_id == target_document_id,
            KbEdge.target_concept_id == target_concept_id,
            KbEdge.relation == relation,
        )
        .first()
    )

    if existing:
        if overwrite:
            existing.weight = weight
            # A link the user made stays theirs: an automatic pass that finds
            # the same link must not relabel it as machine-made, or a later
            # cleanup of automatic edges would remove it.
            if existing.provenance != "manual":
                existing.provenance = provenance
            existing.target_type = target_type
            db.add(existing)
            db.flush()
        return existing

    edge = KbEdge(
        user_id=user_id,
        source_document_id=source_document_id,
        target_document_id=target_document_id,
        relation=relation,
        weight=weight,
        provenance=provenance,
        target_type=target_type,
        target_concept_id=target_concept_id,
    )
    db.add(edge)
    db.flush()
    return edge


def _normalise_path(path_rel: str) -> str:
    """Strip leading ``./`` and trailing ``.md`` for wikilink resolution."""
    normalised = path_rel.lstrip("./")
    if normalised.endswith(".md"):
        normalised = normalised[:-3]
    return normalised


def _resolve_document_by_path(
    db: Session, user_id: int, target_path: str
) -> KbDocument | None:
    """Try to match a wikilink target to a ``KbDocument``.

    First compares normalised ``path_rel`` (strip ``./`` / ``.md``),
    then falls back to an exact title match.  Both comparisons are
    case-insensitive.
    """
    target_normalised = _normalise_path(target_path)

    # Match on normalised path_rel (strip .md from stored path too).
    doc = (
        db.query(KbDocument)
        .filter(
            KbDocument.user_id == user_id,
            KbDocument.path_rel.is_not(None),
        )
        .all()
    )
    for d in doc:
        if _normalise_path(d.path_rel or "").lower() == target_normalised.lower():
            return d

    # Fall back to case-insensitive title match.
    doc = (
        db.query(KbDocument)
        .filter(
            KbDocument.user_id == user_id,
            KbDocument.title.ilike(target_normalised),
        )
        .first()
    )
    return doc


def build_wikilink_edges(
    db: Session,
    user_id: int,
    doc: KbDocument,
    backlinks: bool = True,
    prune: bool = False,
) -> list[KbEdge]:
    """Scan ``doc.extracted_text`` and frontmatter tags for wikilinks.

    For each link target, resolves a ``KbDocument`` by normalised
    ``path_rel`` (strip ``./`` / ``.md``) then exact title match.
    Creates a ``WIKILINK`` edge (provenance ``rule``).  When
    ``backlinks=True`` (default) also creates the symmetric ``BACKLINK``
    edge target→source.

    With ``prune=True`` the edges of links that are no longer in the note
    are removed afterwards (see ``prune_wikilink_edges``).
    """
    if not doc.extracted_text:
        # Nothing to read links from. Existing edges are left alone: an empty
        # text is more likely a failed extraction than a note with no links.
        return []

    target_ids = wikilink_targets(db, user_id, doc)
    edges: list[KbEdge] = []

    for target_id in target_ids:
        edge = add_edge(
            db,
            user_id,
            doc.id,
            target_document_id=target_id,
            relation="WIKILINK",
            weight=1.0,
            provenance="rule",
            target_type="document",
            overwrite=True,
        )
        if edge is not None:
            edges.append(edge)

        if backlinks:
            bedge = add_edge(
                db,
                user_id,
                target_id,
                target_document_id=doc.id,
                relation="BACKLINK",
                weight=1.0,
                provenance="rule",
                target_type="document",
                overwrite=True,
            )
            if bedge is not None:
                edges.append(bedge)

    # Last, once every current link has its edge: drop the edges of links that
    # are no longer in the note.
    if prune:
        prune_wikilink_edges(db, user_id, doc, set(target_ids))

    return edges


def _wikilink_index(db: Session, user_id: int) -> tuple[dict[str, int], dict[str, int]]:
    """Lookup tables for resolving wikilink targets: normalised path → id and
    lower-cased title → id (lowest id wins on a clash).

    Built from three columns in one query, so resolving a note's links does
    not load every document's text once per link.
    """
    by_path: dict[str, int] = {}
    by_title: dict[str, int] = {}
    rows = (
        db.query(KbDocument.id, KbDocument.path_rel, KbDocument.title)
        .filter(KbDocument.user_id == user_id)
        .order_by(KbDocument.id.asc())
        .all()
    )
    for doc_id, path_rel, title in rows:
        if path_rel:
            by_path.setdefault(_normalise_path(path_rel).lower(), doc_id)
        if title:
            by_title.setdefault(title.lower(), doc_id)
    return by_path, by_title


def wikilink_targets(db: Session, user_id: int, doc: KbDocument) -> list[int]:
    """Ids of the documents ``doc`` links to with ``[[...]]``, each once, in
    order of first appearance. Links to notes that do not exist are skipped.

    A target is matched by normalised ``path_rel`` first, then by title; both
    case-insensitively.
    """
    links = parse_wikilinks(doc.extracted_text or "")

    # Also scan frontmatter tags for wikilinks (tags can contain [[...]]).
    frontmatter = KbService.json_loads(doc.frontmatter_json) or {}
    if isinstance(frontmatter, dict):
        raw_tags = frontmatter.get("tags") or []
        for tag_val in raw_tags if isinstance(raw_tags, list) else [raw_tags]:
            if isinstance(tag_val, str):
                links.extend(parse_wikilinks(tag_val))
    if not links:
        return []

    by_path, by_title = _wikilink_index(db, user_id)
    targets: list[int] = []
    seen: set[int] = set()
    for link in links:
        normalised = _normalise_path(link).lower()
        target_id = by_path.get(normalised) or by_title.get(normalised)
        if target_id is None or target_id == doc.id or target_id in seen:
            continue
        seen.add(target_id)
        targets.append(target_id)
    return targets


def prune_wikilink_edges(
    db: Session, user_id: int, doc: KbDocument, keep: set[int]
) -> int:
    """Delete ``doc``'s wikilink edges to documents not in ``keep``, with the
    matching backlink on the other side. Returns the number of edges deleted.

    Only ``provenance="rule"`` edges are touched; they are written by
    ``build_wikilink_edges`` alone. Edges the user made are never removed.
    """
    stale = (
        db.query(KbEdge)
        .filter(
            KbEdge.user_id == user_id,
            KbEdge.source_document_id == doc.id,
            KbEdge.relation == "WIKILINK",
            KbEdge.provenance == "rule",
            KbEdge.target_document_id.is_not(None),
        )
        .all()
    )
    removed = 0
    for edge in stale:
        if edge.target_document_id in keep:
            continue
        backlinks = (
            db.query(KbEdge)
            .filter(
                KbEdge.user_id == user_id,
                KbEdge.source_document_id == edge.target_document_id,
                KbEdge.target_document_id == doc.id,
                KbEdge.relation == "BACKLINK",
                KbEdge.provenance == "rule",
            )
            .all()
        )
        for backlink in backlinks:
            db.delete(backlink)
            removed += 1
        db.delete(edge)
        removed += 1
    if removed:
        db.flush()
    return removed


def link_mentions_edges(
    db: Session,
    user_id: int,
    doc: KbDocument,
    concepts: list[KbConcept] | None = None,
) -> list[KbEdge]:
    """Write the ``MENTIONS`` edges of ``doc``: the single MENTIONS writer.

    Selection. ``concepts`` are the concepts extracted for ``doc`` (ingestion).
    When omitted: a note that was extracted links exactly its stored extraction
    (``doc.mention_concept_ids``), so a reindex selects what ingestion selected.
    A note with no stored extraction (``mention_concept_ids`` NULL, ingested before
    W2) reindexes exactly as base did (``_link_mentions_as_base``).

    Weight, stored extraction path. A concept is linked when its name or an alias
    occurs in the text; weight = occurrences / words in the document, clamped to
    [0.05, 1.0] (the ingestion formula). Every candidate is stored; readers hide
    weights below ``KB_EDGE_MIN_WEIGHT``. Idempotent.
    """
    if not doc.extracted_text:
        return []
    if concepts is None:
        if doc.mention_concept_ids is None:
            return _link_mentions_as_base(db, user_id, doc)
        ids = KbService.json_loads(doc.mention_concept_ids) or []
        concepts = (
            db.query(KbConcept)
            .filter(KbConcept.user_id == user_id, KbConcept.id.in_(ids))
            .all()
            if ids else []
        )

    text = doc.extracted_text
    total_words = max(1, len(re.findall(r"\b\w+\b", text)))
    frontmatter = KbService.json_loads(doc.frontmatter_json) or {}
    frontmatter_text = " ".join(str(v) for v in frontmatter.values() if v).lower()

    edges: list[KbEdge] = []
    hidden: list[str] = []
    for concept in concepts:
        if concept.id is None:
            continue
        aliases = KbService.json_loads(concept.aliases) or []
        terms = [concept.canonical_name] + [a for a in aliases if a != concept.canonical_name]
        count = sum(len(re.findall(rf"\b{re.escape(t)}\b", text, re.IGNORECASE)) for t in terms)
        if count == 0:
            continue
        weight = min(1.0, max(0.05, count / total_words))
        # "rule" for an inline tag (#name) or a frontmatter value; otherwise "ai".
        rule = (
            re.search(rf"\b#\s*{re.escape(concept.canonical_name)}\b", text, re.IGNORECASE)
            or concept.canonical_name.lower() in frontmatter_text
        )
        edge = add_edge(
            db,
            user_id,
            doc.id,
            target_concept_id=concept.id,
            relation="MENTIONS",
            weight=weight,
            provenance="rule" if rule else "ai",
            target_type="concept",
            overwrite=True,
            min_weight=0.0,
        )
        if edge is not None:
            edges.append(edge)
            if weight < settings.KB_EDGE_MIN_WEIGHT:
                hidden.append(f"{concept.canonical_name} ({weight:.2f})")
    if hidden:
        logger.info(
            "MENTIONS for document %s: %d candidate(s) stored below the display floor "
            "KB_EDGE_MIN_WEIGHT=%s and hidden from graph readers: %s",
            doc.id, len(hidden), settings.KB_EDGE_MIN_WEIGHT, "; ".join(hidden),
        )
    return edges


def _link_mentions_as_base(db: Session, user_id: int, doc: KbDocument) -> list[KbEdge]:
    """Base 41ac00e's reindex writer, unchanged, for a note with no stored extraction.

    Every vault concept whose name or alias occurs in the text (substring count);
    weight = share of all matches, rounded to 4 places; the default write-time floor
    (``KB_EDGE_MIN_WEIGHT``) applies, so rows below it are not written; provenance
    ``rule``. Kept only for legacy rows, so their reindex matches base.
    """
    concepts = db.query(KbConcept).filter(KbConcept.user_id == user_id).all()
    if not concepts:
        return []

    name_to_concept: list[tuple[str, KbConcept]] = []
    for concept in concepts:
        name_to_concept.append((concept.canonical_name.lower(), concept))
        aliases = KbService.json_loads(concept.aliases) or []
        for alias in aliases:
            name_to_concept.append((alias.lower(), concept))

    text_lower = doc.extracted_text.lower()
    mention_counts: dict[int, int] = defaultdict(int)
    total_mentions = 0
    for name_lower, concept in name_to_concept:
        count = text_lower.count(name_lower)
        if count > 0:
            mention_counts[concept.id] += count
            total_mentions += count
    if total_mentions == 0:
        return []

    edges: list[KbEdge] = []
    for concept_id, count in mention_counts.items():
        edge = add_edge(
            db,
            user_id,
            doc.id,
            target_concept_id=concept_id,
            relation="MENTIONS",
            weight=round(count / total_mentions, 4),
            provenance="rule",
            target_type="concept",
            overwrite=True,
        )
        if edge is not None:
            edges.append(edge)
    return edges


def cooccurrence_edges(db: Session, user_id: int) -> list[KbEdge]:
    """Add ``SHARES_CONCEPT`` edges between documents that co-occur in chunks.

    Finds documents that both have ``MENTIONS`` edges to the same concept
    within the same chunk, then computes a Jaccard-like co-occurrence
    weight (shared concepts / union of concepts).  Only documents with
    MENTIONS edges are considered; work is capped per-user.
    """
    # Get all MENTIONS edges for this user, grouped by document.
    mentions = (
        db.query(KbEdge)
        .filter(
            KbEdge.user_id == user_id,
            KbEdge.relation == "MENTIONS",
            KbEdge.target_type == "concept",
        )
        .all()
    )

    if not mentions:
        return []

    # doc_id → set of concept_ids
    doc_concepts: dict[int, set[int]] = defaultdict(set)
    for m in mentions:
        if m.target_concept_id is not None:
            doc_concepts[m.source_document_id].add(m.target_concept_id)

    doc_ids = list(doc_concepts.keys())

    # Existing SHARES_CONCEPT pairs, loaded ONCE.  The old implementation
    # called ``add_edge`` per pair — a SELECT + flush per pair — which made
    # this whole-user pass O(docs²) DB round-trips (6.8M pairs at ~3.7k
    # concept-bearing docs) and effectively hung the reindex / graph sync.
    existing = {
        (r.source_document_id, r.target_document_id)
        for r in db.query(KbEdge)
        .filter(
            KbEdge.user_id == user_id,
            KbEdge.relation == "SHARES_CONCEPT",
            KbEdge.target_document_id.is_not(None),
            KbEdge.source_document_id.is_not(None),
        )
        .all()
    }

    edges: list[KbEdge] = []
    seen: set[tuple[int, int]] = set()

    for i, a_id in enumerate(doc_ids):
        a_set = doc_concepts[a_id]
        for b_id in doc_ids[i + 1 :]:
            b_set = doc_concepts[b_id]
            shared = a_set & b_set
            if not shared:
                continue
            union = a_set | b_set
            weight = len(shared) / len(union) if union else 0.0
            if weight < settings.KB_EDGE_MIN_WEIGHT:
                continue

            # Ensure source < target for deterministic ordering.
            src, tgt = (a_id, b_id) if a_id < b_id else (b_id, a_id)
            key = (src, tgt)
            if key in seen or key in existing:
                continue
            seen.add(key)
            edges.append(
                KbEdge(
                    user_id=user_id,
                    source_document_id=src,
                    target_document_id=tgt,
                    relation="SHARES_CONCEPT",
                    weight=round(weight, 4),
                    provenance="rule",
                    target_type="document",
                )
            )

    if edges:
        db.add_all(edges)
        db.flush()
    return edges


def neighbors(
    db: Session, user_id: int, doc_id: int, relation: str | None = None
) -> list[dict]:
    """Return both inbound and outbound edges for ``doc_id`` as dicts.

    Each dict has ``id``, ``document_id``/``concept_id``, ``label``,
    ``relation``, ``weight``, ``provenance``, and ``direction``
    (``outbound`` or ``inbound``).  Ordered by ``weight`` descending.
    """
    q = (
        db.query(KbEdge)
        .filter(
            KbEdge.user_id == user_id,
            KbEdge.status == "active",
            (KbEdge.source_document_id == doc_id)
            | (KbEdge.target_document_id == doc_id),
        )
    )
    if relation:
        q = q.filter(KbEdge.relation == relation.upper())

    rows = q.order_by(KbEdge.weight.desc()).all()

    results: list[dict] = []
    for row in rows:
        if row.source_document_id == doc_id:
            direction = "outbound"
            target_id = row.target_document_id
            kind = "document"
            label = None
            if target_id is not None:
                target_doc = (
                    db.query(KbDocument)
                    .filter(KbDocument.id == target_id, KbDocument.user_id == user_id)
                    .first()
                )
                if target_doc is not None and target_doc.status in RETIRED_STATUSES:
                    continue
                label = target_doc.title if target_doc else None
        else:
            direction = "inbound"
            target_id = row.source_document_id
            kind = "document"
            label = None
            if target_id is not None:
                target_doc = (
                    db.query(KbDocument)
                    .filter(KbDocument.id == target_id, KbDocument.user_id == user_id)
                    .first()
                )
                if target_doc is not None and target_doc.status in RETIRED_STATUSES:
                    continue
                label = target_doc.title if target_doc else None

        results.append(
            {
                "id": row.id,
                "document_id": target_id if kind == "document" else None,
                "concept_id": row.target_concept_id if row.target_type == "concept" else None,
                "label": label,
                "relation": row.relation,
                "weight": row.weight,
                "provenance": row.provenance,
                "direction": direction,
            }
        )

    return results


def related_docs(db: Session, user_id: int, doc_id: int) -> list[dict]:
    """Return document targets of edges for ``doc_id``.

    Each entry has ``id``, ``title``, ``relation``, ``weight``, and
    ``edge_id`` (the ``KbEdge`` row id, so the UI can delete it).
    Only edges with ``weight >= KB_EDGE_MIN_WEIGHT`` are included.
    """
    q = (
        db.query(KbEdge)
        .filter(
            KbEdge.user_id == user_id,
            KbEdge.status == "active",
            KbEdge.source_document_id == doc_id,
            KbEdge.target_document_id.is_not(None),
            KbEdge.weight >= settings.KB_EDGE_MIN_WEIGHT,
        )
    )

    results: list[dict] = []
    for row in q.order_by(KbEdge.weight.desc()).all():
        target = (
            db.query(KbDocument)
            .filter(KbDocument.id == row.target_document_id, KbDocument.user_id == user_id)
            .first()
        )
        if target is None or target.status in RETIRED_STATUSES:
            continue
        results.append(
            {
                "id": target.id,
                "edge_id": row.id,
                "title": target.title or target.path_rel or "",
                "relation": row.relation,
                "weight": row.weight,
            }
        )
    return results


def backlinks(
    db: Session, user_id: int, doc_id: int, limit: int | None = None, offset: int = 0
) -> tuple[list[dict], int]:
    """Documents whose active edges point AT ``doc_id`` (incoming only), paged.

    Returns ``(items, total)``. One row per source document (a WIKILINK and its
    mirrored BACKLINK collapse); the shown relation is the source's strongest
    edge (weight desc, then lowest edge id). Ordered by title then id so pages
    are stable. Scanner-deleted sources are excluded.
    """
    best = (
        db.query(
            KbEdge.id.label("edge_id"),
            func.row_number()
            .over(
                partition_by=KbEdge.source_document_id,
                order_by=(KbEdge.weight.desc(), KbEdge.id),
            )
            .label("rn"),
        )
        .join(KbDocument, KbDocument.id == KbEdge.source_document_id)
        .filter(
            KbEdge.user_id == user_id,
            KbEdge.target_document_id == doc_id,
            KbEdge.status == "active",
            KbEdge.source_document_id != doc_id,
            KbDocument.user_id == user_id,
            KbDocument.status.notin_(RETIRED_STATUSES),
        )
        .subquery()
    )
    q = (
        db.query(KbEdge, KbDocument)
        .join(best, best.c.edge_id == KbEdge.id)
        .join(KbDocument, KbDocument.id == KbEdge.source_document_id)
        .filter(best.c.rn == 1)
    )
    total = q.count()
    q = q.order_by(func.lower(func.coalesce(KbDocument.title, KbDocument.path_rel, "")), KbDocument.id)
    if limit is not None:
        q = q.limit(limit).offset(max(0, offset))
    items = [
        {
            "id": src.id,
            "title": src.title or src.path_rel or "",
            "path": src.path_rel,
            "relation": edge.relation,
            "edge_id": edge.id,
        }
        for edge, src in q.all()
    ]
    return items, total


def concepts_of(db: Session, user_id: int, doc_id: int) -> list[dict]:
    """Return MENTIONS concept targets for ``doc_id``.

    Each entry has ``concept_id``, ``name`` (canonical_name), ``weight``,
    and ``edge_id`` (the ``KbEdge`` row id, so the UI can delete it).
    """
    q = (
        db.query(KbEdge)
        .filter(
            KbEdge.user_id == user_id,
            KbEdge.source_document_id == doc_id,
            KbEdge.relation == "MENTIONS",
            KbEdge.target_type == "concept",
            KbEdge.target_concept_id.is_not(None),
            KbEdge.weight >= settings.KB_EDGE_MIN_WEIGHT,
        )
    )

    results: list[dict] = []
    for row in q.order_by(KbEdge.weight.desc()).all():
        concept = (
            db.query(KbConcept)
            .filter(KbConcept.id == row.target_concept_id, KbConcept.user_id == user_id)
            .first()
        )
        if concept is None:
            continue
        results.append(
            {
                "concept_id": concept.id,
                "edge_id": row.id,
                "name": concept.canonical_name,
                "weight": row.weight,
            }
        )
    return results


def build_graph(
    db: Session,
    user_id: int,
    *,
    source: str | None = None,
    tag: str | None = None,
    concept: str | None = None,
    relation: str | None = None,
    doc_ids: set[int] | None = None,
    limit: int = 200,
) -> KbGraphResponse:
    """Build a graph response with nodes and edges for ``user_id``.

    Filters:
        ``source`` — document source_id (matches KbDocument.source_id).
        ``tag`` — document has a ``document_tags`` join to that tag name.
        ``concept`` — document has a MENTIONS edge to that concept name.
        ``relation`` — edge relation type.
        ``doc_ids`` — restrict to these documents and their incident edges;
            concepts are likewise scoped to those mentioned by the documents
            (used for subject-scoped graphs on course pages).
        ``limit`` — cap nodes returned.

    Nodes with ``id`` formatted as ``"doc:<id>"`` or ``"concept:<id>"``.
    Edges use the same node ``id`` strings for ``source``/``target``.
    Edges below ``KB_EDGE_MIN_WEIGHT`` are dropped.  When ``limit`` is
    exceeded ``truncated=True`` and full counts are reported.
    """
    # ── Collect document candidates ──
    doc_q = db.query(KbDocument).filter(KbDocument.user_id == user_id)

    if source is not None:
        try:
            doc_q = doc_q.filter(KbDocument.source_id == int(source))
        except (ValueError, TypeError):
            pass

    if tag is not None:
        doc_q = doc_q.join(
            KbDocumentTag, KbDocument.id == KbDocumentTag.document_id
        ).join(
            KbTag, KbDocumentTag.tag_id == KbTag.id
        ).filter(KbTag.name == tag, approved_tag_clause())

    if concept is not None:
        doc_q = doc_q.join(
            KbEdge, KbDocument.id == KbEdge.source_document_id
        ).join(
            KbConcept, KbEdge.target_concept_id == KbConcept.id
        ).filter(
            KbEdge.relation == "MENTIONS",
            KbConcept.user_id == user_id,
            KbConcept.canonical_name.ilike(f"%{concept}%"),
        )

    # Apply relation filter to documents that have matching edges.
    if relation is not None:
        rel_upper = relation.upper()
        doc_q = doc_q.join(
            KbEdge,
            (KbDocument.id == KbEdge.source_document_id) | (KbDocument.id == KbEdge.target_document_id),
        ).filter(
            KbEdge.user_id == user_id,
            KbEdge.relation == rel_upper,
        ).distinct()

    all_docs = doc_q.all()

    # ── Collect concept candidates ──
    concept_q = db.query(KbConcept).filter(KbConcept.user_id == user_id)
    if concept is not None:
        concept_q = concept_q.filter(KbConcept.canonical_name.ilike(f"%{concept}%"))

    # Scope concept candidates to the documents of interest: a filtered graph
    # (source / tag / doc_ids) should show the filtered docs' own concepts,
    # not the entire user concept catalog — otherwise a handful of docs drown
    # under thousands of unrelated concepts and the node limit truncates the
    # graph before the filtered docs' neighbours ever appear.
    scope_ids: set[int] | None = None
    if doc_ids is not None:
        all_docs = [d for d in all_docs if d.id in doc_ids]
        scope_ids = set(doc_ids)
    elif source is not None or tag is not None:
        scope_ids = {d.id for d in all_docs}
    if scope_ids is not None:
        mentioned = {
            r[0]
            for r in db.query(KbEdge.target_concept_id)
            .filter(
                KbEdge.user_id == user_id,
                KbEdge.source_document_id.in_(scope_ids),
                KbEdge.relation == "MENTIONS",
                KbEdge.target_type == "concept",
                KbEdge.target_concept_id.isnot(None),
            )
            .all()
        }
        if mentioned:
            concept_q = concept_q.filter(KbConcept.id.in_(mentioned))
        else:
            concept_q = concept_q.filter(KbConcept.id < 0)  # nothing

    all_concepts = concept_q.all()

    # ── Build node lookup ──
    doc_degree: dict[int, int] = defaultdict(int)
    concept_degree: dict[int, int] = defaultdict(int)

    # Collect all relevant edges
    filtered_doc_ids = {d.id for d in all_docs}
    concept_ids = {c.id for c in all_concepts}

    # Only live edges: a pending edge, or an edge with a retired (deleted or
    # archived) document at either end, is hidden.
    retired_docs = select(KbDocument.id).where(KbDocument.status.in_(RETIRED_STATUSES))
    edge_q = db.query(KbEdge).filter(
        KbEdge.user_id == user_id,
        KbEdge.status == "active",
        KbEdge.source_document_id.notin_(retired_docs),
        or_(KbEdge.target_document_id.is_(None), KbEdge.target_document_id.notin_(retired_docs)),
    )
    if relation is not None:
        edge_q = edge_q.filter(KbEdge.relation == relation.upper())
    if filtered_doc_ids:
        edge_q = edge_q.filter(
            (KbEdge.source_document_id.in_(filtered_doc_ids))
            | (KbEdge.target_document_id.in_(filtered_doc_ids))
        )
    all_edges = edge_q.all()

    for e in all_edges:
        if e.source_document_id in filtered_doc_ids:
            doc_degree[e.source_document_id] += 1
        if e.target_document_id in filtered_doc_ids:
            doc_degree[e.target_document_id] += 1
        if e.target_concept_id in concept_ids:
            concept_degree[e.target_concept_id] += 1

    # Build nodes
    nodes: list[dict] = []
    truncated = len(all_docs) + len(all_concepts) > limit
    total_nodes = len(all_docs) + len(all_concepts)
    total_edges = len(all_edges)

    for doc in all_docs:
        if len(nodes) >= limit:
            break
        nodes.append(
            KbGraphNode(
                id=f"doc:{doc.id}",
                kind="document",
                label=doc.title or doc.path_rel or "",
                doc_type=doc.doc_type,
                status=doc.status,
                degree=doc_degree.get(doc.id, 0),
            ).model_dump()
        )

    for conc in all_concepts:
        if len(nodes) >= limit:
            break
        nodes.append(
            KbGraphNode(
                id=f"concept:{conc.id}",
                kind="concept",
                label=conc.canonical_name,
                degree=concept_degree.get(conc.id, 0),
            ).model_dump()
        )

    # Build edges. When the node list is truncated by ``limit``, only return
    # edges whose BOTH endpoints made it into the returned node set — dangling
    # edges (hundreds/thousands on large subjects) wasted payload and never
    # rendered anyway. ``total_edges`` still reports the full graph count so
    # the “Load more (X nodes, Y edges)” affordance stays truthful.
    returned_node_ids = {n["id"] for n in nodes}
    edges: list[dict] = []
    for e in all_edges:
        if e.weight < settings.KB_EDGE_MIN_WEIGHT:
            continue
        source_id = f"doc:{e.source_document_id}" if e.source_document_id else None
        target_id: str | None = None
        if e.target_document_id is not None:
            target_id = f"doc:{e.target_document_id}"
        elif e.target_concept_id is not None:
            target_id = f"concept:{e.target_concept_id}"

        if source_id is None or target_id is None:
            continue
        if source_id not in returned_node_ids or target_id not in returned_node_ids:
            continue

        edges.append(
            KbGraphEdge(
                source=source_id,
                target=target_id,
                relation=e.relation,
                weight=e.weight,
                provenance=e.provenance,
            ).model_dump()
        )

    # Return a plain dict so service callers can subscript the result;
    # the router's response_model=KbGraphResponse coerces it for the API.
    return KbGraphResponse(
        nodes=nodes,
        edges=edges,
        truncated=truncated,
        total_nodes=total_nodes,
        total_edges=total_edges,
    ).model_dump()
