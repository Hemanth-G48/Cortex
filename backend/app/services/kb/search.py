"""Search orchestration (Phase 3, Ideas 22–23).

``KbSearcher`` is the single entry point for all retrieval modes:
- ``keyword`` — FTS5 (Idea 21) via ``fts.get_fts_backend()``.
- ``semantic`` — embed the query (Idea 22) and cosine-retrieve over the
  persistent ``kb_embeddings`` rows (Phase 2's source of truth), with a
  deterministic local-fallback embedding when AI is disabled.
- ``hybrid`` — Reciprocal Rank Fusion over both rank lists (Idea 23).

Every retriever is user-scoped and returns the unified result shape
``{chunk_id, document_id, title, snippet, score, mode, source_path, …}``.
"""

from __future__ import annotations

import contextvars
import itertools
import logging
import re
import time
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from sqlalchemy.orm import Session

from app.config import settings
from app.models import KbChunk, KbDocument, KbDocumentTag, KbTag
from app.services import outbound
from app.services.kb import KbService, citations, embedding_space, fts, grounding, vector_index
from app.services.kb.retirement import RETIRED_STATUSES
from app.services.kb.tag_approval import approved_tag_clause

logger = logging.getLogger(__name__)

# Per-stage wall time in ms, collected only inside ``record_stages()``. Off by
# default, so production searches pay one context-var read per stage.
_stage_sink: contextvars.ContextVar[dict[str, float] | None] = contextvars.ContextVar(
    "kb_search_stage_sink", default=None
)


@contextmanager
def record_stages() -> Iterator[dict[str, float]]:
    """Collect per-stage timings (embed, fts, vector, fusion, rerank, context) for searches in the block."""
    sink: dict[str, float] = {}
    token = _stage_sink.set(sink)
    try:
        yield sink
    finally:
        _stage_sink.reset(token)


@contextmanager
def _stage(name: str) -> Iterator[None]:
    sink = _stage_sink.get()
    if sink is None:
        yield
        return
    start = time.perf_counter()
    try:
        yield
    finally:
        sink[name] = sink.get(name, 0.0) + (time.perf_counter() - start) * 1000.0


@dataclass
class SearchResult:
    """One unified search hit."""

    chunk_id: int
    document_id: int
    seq: int
    title: str
    snippet: str
    score: float
    mode: str
    source_path: str | None
    heading_path: str | None
    doc_type: str
    doc_date: str | None
    char_start: int
    char_end: int
    sources: list[str] | None = None
    # Source attribution for clipped web pages (Feature 5).
    source_url: str | None = None
    # Full chunk text; only populated when the caller asks for it.
    content: str | None = None
    # ``score`` is the fused (keyword/semantic) score and is NOT final
    # relevance once ``reranked``: list order is by ``rerank_score`` then.
    rerank_score: float | None = None
    reranked: bool = False
    # PDF page of the chunk, from stored page boundaries; None when unknown (W3-7).
    page: int | None = None


def _get_embedding() -> Any:
    """Import the embedding client lazily (keeps this module import-safe)."""
    from app.services import embeddings

    return embeddings


def _semantic_floor(space: embedding_space.Space) -> float:
    """Minimum cosine similarity for a semantic hit in ``space``.

    Similarity scores are not comparable between models: on the same questions
    a paraphrased on-topic query tops out near 0.6 with BAAI/bge-small and near
    0.3 with all-MiniLM-L6-v2. A floor measured on one model would silently
    drop correct results from another, so each floor applies only to the model
    it was calibrated for:

    - the hash fallback has its own setting;
    - ``KB_SEMANTIC_MIN_SCORE`` applies only to ``KB_SEMANTIC_MIN_SCORE_MODEL``;
    - any other model has no floor until one is calibrated and configured, so
      an unanswerable question returns its nearest passages instead of nothing.
    """
    if space.provider == embedding_space.HASH_PROVIDER:
        return float(getattr(settings, "KB_SEMANTIC_MIN_SCORE_FALLBACK", 0.0) or 0.0)
    if space.model == getattr(settings, "KB_SEMANTIC_MIN_SCORE_MODEL", ""):
        return float(getattr(settings, "KB_SEMANTIC_MIN_SCORE", 0.0) or 0.0)
    return 0.0


def semantic_search(
    db: Session,
    user_id: int,
    query: str,
    limit: int = 20,
    exclude_chunk_ids: set[int] | None = None,
) -> list[dict[str, Any]]:
    """Cosine-retrieve over persisted ``kb_embeddings`` (Idea 22, phrase 13).

    Self-contained: loads the user's embedding rows into a numpy matrix rather
    than depending on the in-memory store being populated (robust while Phase 2
    wiring is incomplete). Returns [] when AI is disabled or the user has no
    embeddings — the caller falls back to keyword.
    """
    embeddings = _get_embedding()
    # Embedded the same way as the stored rows (local chain: fastembed → hash)
    # so the query lives in the same vector space. Never returns None.
    # ``space`` is read once and used for both the query vector and the index,
    # so one search never straddles two models, even while a migration switches
    # the active space.
    try:
        with _stage("embed"):
            space, qvec = embedding_space.embed_query(db, user_id, query)
    except embedding_space.EmbeddingUnavailable as exc:
        logger.warning("Semantic search skipped: %s", exc)
        return []

    # Served from the cached in-process matrix (``vector_index``): the table
    # is not re-read and JSON-decoded per query, and a row that fails to
    # decode or has another model's dimension is skipped on its own instead
    # of disabling semantic search or shifting every later row.
    with _stage("vector"):
        hits = vector_index.search(
            db, user_id, qvec, limit=limit, exclude_chunk_ids=exclude_chunk_ids, space=space
        )
    # Nearest-neighbour search always returns *something*, however unrelated.
    # Without a floor, a question the vault cannot answer still gets "hits",
    # and callers that rely on an empty result to say "not in your notes"
    # never see one.
    floor = _semantic_floor(space)
    return [
        {
            "chunk_id": chunk_id,
            "score": score,
            "mode": "semantic",
            "sources": ["semantic"],
        }
        for chunk_id, score in hits
        if score >= floor
    ]


def _min_max_normalize(items: list[dict[str, Any]]) -> None:
    """In-place min-max score normalization per retriever (phrase 15)."""
    if not items:
        return
    scores = [i.get("score", 0.0) for i in items]
    lo, hi = min(scores), max(scores)
    span = hi - lo
    for i in items:
        s = i.get("score", 0.0)
        i["score"] = (s - lo) / span if span > 0 else 1.0


_reranker: Any = None
_reranker_failed_at: float | None = None
RERANK_RETRY_SECONDS = 300  # a failed load (e.g. offline, no cached model) is retried after this long


def _score_pairs(query: str, texts: list[str]) -> list[float] | None:
    """Cross-encoder relevance scores, or None when the model is unavailable."""
    global _reranker, _reranker_failed_at
    if _reranker_failed_at is not None and time.monotonic() - _reranker_failed_at < RERANK_RETRY_SECONDS:
        return None
    try:
        if _reranker is None:
            from fastembed.rerank.cross_encoder import TextCrossEncoder

            cache = Path(settings.MODEL_CACHE_DIR).expanduser().resolve()
            cache.mkdir(parents=True, exist_ok=True)
            # KB_LOCAL_ONLY: cached model only; a missing model fails and search keeps the fused order.
            _reranker = TextCrossEncoder(
                settings.KB_RERANK_MODEL,
                cache_dir=str(cache),
                local_files_only=outbound.local_only_on(),
            )
        _reranker_failed_at = None
        return [float(x) for x in _reranker.rerank(query, texts)]
    except Exception as exc:  # noqa: BLE001 — never break search over a rerank failure
        logger.warning("Rerank unavailable, using fused order (retry in %ss): %s", RERANK_RETRY_SECONDS, exc)
        _reranker_failed_at = time.monotonic()
        return None


def rerank_items(query: str, items: list[SearchResult]) -> list[SearchResult]:
    """Reorder the first KB_RERANK_TOP_N items by cross-encoder score (rest keep order)."""
    n = settings.KB_RERANK_TOP_N
    head = items[:n]
    if len(head) < 2:
        return items
    scores = _score_pairs(query, [i.content or "" for i in head])
    if scores is None:
        return items
    order = sorted(range(len(head)), key=lambda j: -scores[j])
    for j, sc in enumerate(scores):
        head[j].rerank_score, head[j].reranked = round(sc, 6), True
    return [head[j] for j in order] + items[n:]


@dataclass
class SearchFilters:
    """Optional metadata filters applied when hits are resolved.

    All fields are optional and combine with AND. ``path_prefix`` matches a
    folder inside the vault (``"cybersecurity"`` or ``"cs/algorithms"``), which
    is how subjects map onto the vault layout.
    """

    doc_type: str | None = None
    source_id: int | None = None
    path_prefix: str | None = None
    tag: str | None = None
    document_ids: list[int] | None = None

    def is_empty(self) -> bool:
        return not (
            self.doc_type
            or self.source_id is not None
            or self.path_prefix
            or self.tag
            or self.document_ids
        )


def _like_escape(text: str) -> str:
    """Escape LIKE wildcards so a folder name is matched literally."""
    return text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


_RESOLVE_BATCH = 500


def _resolve_chunks(
    db: Session,
    user_id: int,
    chunk_ids: list[int],
    filters: SearchFilters | None = None,
    search_text: str | None = None,
) -> dict[int, dict[str, Any]]:
    """Resolve chunk ids → unified row dicts (phrase 14).

    This is the one place hits become documents, so the rules every consumer
    must share live here: documents whose file was deleted are dropped, and
    metadata filters are applied. Each row carries the chunk ``content`` so
    callers can ground an LLM on the passage itself.
    """
    if not chunk_ids:
        return {}
    out: dict[int, dict[str, Any]] = {}
    for start in range(0, len(chunk_ids), _RESOLVE_BATCH):
        batch = chunk_ids[start : start + _RESOLVE_BATCH]
        query = (
            db.query(KbChunk, KbDocument)
            .join(KbDocument, KbDocument.id == KbChunk.document_id)
            .filter(
                KbChunk.id.in_(batch),
                KbChunk.user_id == user_id,
                KbDocument.status.notin_(RETIRED_STATUSES),
            )
        )
        if filters is not None and not filters.is_empty():
            if filters.doc_type:
                query = query.filter(KbDocument.doc_type == filters.doc_type.lower())
            if filters.source_id is not None:
                query = query.filter(KbDocument.source_id == filters.source_id)
            if filters.path_prefix:
                prefix = filters.path_prefix.strip("/")
                query = query.filter(
                    KbDocument.path_rel.like(f"{_like_escape(prefix)}/%", escape="\\")
                )
            if filters.document_ids:
                query = query.filter(KbDocument.id.in_(filters.document_ids))
            if filters.tag:
                tagged = (
                    db.query(KbDocumentTag.document_id)
                    .join(KbTag, KbTag.id == KbDocumentTag.tag_id)
                    .filter(
                        KbDocumentTag.user_id == user_id,
                        KbTag.name == filters.tag.strip().lstrip("#").lower(),
                        approved_tag_clause(),
                    )
                )
                query = query.filter(KbDocument.id.in_(tagged))
        for chunk, doc in query.all():
            out[chunk.id] = {
                "chunk_id": chunk.id,
                "document_id": doc.id,
                "seq": chunk.seq,
                "title": doc.title or doc.path_rel or f"doc {doc.id}",
                "source_path": doc.path_rel,
                "source_url": doc.source_url,
                "heading_path": chunk.heading_path,
                "doc_type": doc.doc_type,
                "doc_date": doc.doc_date.isoformat() if doc.doc_date else None,
                "char_start": chunk.char_start,
                "char_end": chunk.char_end,
                "page": _page_of(doc, chunk.content, chunk.char_start, search_text),
                "content": chunk.content or "",
            }
    return out


def _page_of(doc: KbDocument, chunk_text: str, chunk_start: int, query: str | None) -> int | None:
    """The PDF page of the sentence a hit cites, from boundaries stored at extraction (W3-7).

    The sentence is located inside the chunk text (see ``citations.locate_cited_page``),
    so a chunk that crosses a page break still gets the page of its cited text.
    """
    if doc.doc_type != "pdf":
        return None
    stored = (KbService.json_loads(doc.metadata_json) or {}).get("page_boundaries") or []
    return citations.locate_cited_page(
        doc.doc_type, chunk_text, chunk_start, query, [tuple(b) for b in stored]
    )


def rrf_fuse(
    rank_lists: list[list[dict[str, Any]]],
    k: int | None = None,
    tie_doc_fn=None,
) -> list[dict[str, Any]]:
    """Reciprocal Rank Fusion (Idea 23, phrase 22).

    ``score = sum(1/(k + rank))`` across retriever rank lists, deduped by
    chunk_id. Equal scores keep first-seen order; each leg already breaks its
    own ties by relative path, so the result does not depend on chunk ids.
    """
    k = k or settings.KB_RRF_K
    fused: dict[int, dict[str, Any]] = {}
    for rl in rank_lists:
        for rank, item in enumerate(rl, start=1):
            cid = item["chunk_id"]
            entry = fused.setdefault(
                cid, {"chunk_id": cid, "score": 0.0, "sources": []}
            )
            entry["score"] += 1.0 / (k + rank)
            entry["sources"].extend(item.get("sources", []))
            # Preserve first-seen mode for provenance and carry the snippet
            # through so hybrid results keep their highlight text (the tutor
            # and result cards both read ``snippet``).
            entry.setdefault("mode", item.get("mode", "hybrid"))
            if not entry.get("snippet") and item.get("snippet"):
                entry["snippet"] = item["snippet"]
    # sorted() is stable: dict order is first-seen order (see docstring).
    return sorted(fused.values(), key=lambda e: -e["score"])


# Keyword fallback for multi-word queries (P8 W-M). The strict AND query runs first. Only when it returns
# fewer hits than the pool, a second query adds chunks that hold at least ceil(n/2) of the n query terms.
# Those hits are appended after the AND hits, so an AND match always ranks first. A full OR fallback was
# measured and rejected: it turns off-topic refusals into results (PHASE8_REPORT.md section 6, W-M).
_KW_MIN_MATCH_MAX_TERMS = 8


def _min_match_expression(query: str) -> str:
    """FTS expression for "at least ceil(n/2) of the n query terms".

    Empty for quoted, grouped or operator queries, single words and more than 8 terms: those keep the strict query.
    """
    if any(ch in query for ch in '"()') or re.search(r"\b(AND|OR)\b", query):
        return ""
    terms = list(dict.fromkeys(fts.tokenize_query(query)))
    if not 2 <= len(terms) <= _KW_MIN_MATCH_MAX_TERMS:
        return ""
    k = (len(terms) + 1) // 2
    return " OR ".join(" AND ".join(c) for c in itertools.combinations(terms, k))


class KbSearcher:
    """Single entry point for every retrieval mode."""

    def __init__(self, db: Session, user_id: int) -> None:
        self.db = db
        self.user_id = user_id
        self.engine = db.bind

    # ------------------------------------------------------------------ #
    # Retrievers
    # ------------------------------------------------------------------ #
    def keyword(self, query: str, limit: int = 20) -> list[dict[str, Any]]:
        backend = fts.get_fts_backend()
        try:
            with _stage("fts"):
                # Run on the request session's own connection: a pooled one would roll back
                # writes still pending on this session when it is returned (W-J fix).
                conn = self.db.connection()
                # Self-heal: ensure the index exists on this engine (startup hook
                # may not have run for in-memory/test engines).
                fts.ensure_fts_schema_for(conn)
                hits = backend.search(conn, self.user_id, query, limit=limit)
                expr = _min_match_expression(query)
                if expr and len(hits) < limit:
                    seen = {h["chunk_id"] for h in hits}
                    extra = backend.search(conn, self.user_id, expr, limit=limit)
                    hits = (hits + [h for h in extra if h["chunk_id"] not in seen])[:limit]
        except Exception as exc:  # noqa: BLE001 — index may not exist yet
            logger.warning("FTS search failed (%s); returning empty", exc)
            hits = []
        return [
            {
                "chunk_id": h["chunk_id"],
                "snippet": h.get("snippet", ""),
                "mode": "keyword",
                "sources": ["fts"],
            }
            for h in hits
        ]

    def semantic(self, query: str, limit: int = 20) -> list[dict[str, Any]]:
        return semantic_search(self.db, self.user_id, query, limit=limit)

    # ------------------------------------------------------------------ #
    # Fusion + resolve
    # ------------------------------------------------------------------ #
    def search(
        self,
        query: str,
        mode: str | None = None,
        limit: int = 20,
        page: int = 1,
        filters: SearchFilters | None = None,
        include_content: bool = False,
        semantic_query: str | None = None,
    ) -> dict[str, Any]:
        """Run retrieval in the requested mode and resolve to unified results.

        ``filters`` narrows results by document metadata. ``include_content``
        adds each hit's full chunk text as ``content`` — pass it when the
        results will ground an LLM; leave it off for result lists.
        ``semantic_query`` is the text the vector leg embeds when it differs
        from ``query`` (the FTS expression); it defaults to ``query``.

        Returns ``{items, total, page, page_size, mode, original_query,
        expanded_query}``.
        """
        mode = (mode or settings.KB_SEARCH_MODE or "hybrid").lower()
        if mode not in ("keyword", "semantic", "hybrid"):
            mode = "hybrid"

        # Candidate pool: deep enough to fill the requested page, and deeper
        # still when filters will discard most hits at resolve time.
        pool = limit * (page + 3)
        if filters is not None and not filters.is_empty():
            pool = max(pool * 5, 200)

        kw_hits: list[dict[str, Any]] = []
        sem_hits: list[dict[str, Any]] = []
        if mode in ("keyword", "hybrid"):
            kw_hits = self.keyword(query, limit=pool)
        if mode in ("semantic", "hybrid"):
            sem_hits = self.semantic(semantic_query or query, limit=pool)

        with _stage("fusion"):
            if mode == "keyword":
                _min_max_normalize(kw_hits)
                fused = kw_hits
            elif mode == "semantic":
                _min_max_normalize(sem_hits)
                fused = sem_hits
            else:
                _min_max_normalize(kw_hits)
                _min_max_normalize(sem_hits)
                fused = rrf_fuse([kw_hits, sem_hits])

        if not fused:
            return {
                "items": [],
                "total": 0,
                "page": page,
                "page_size": limit,
                "mode": mode,
                "original_query": query,
                "expanded_query": query,
            }

        rerank = mode == "hybrid" and settings.KB_RERANK_ENABLED
        with _stage("context"):
            resolved = _resolve_chunks(
                self.db, self.user_id, [f["chunk_id"] for f in fused], filters, query
            )
            items = []
            for f in fused:
                meta = resolved.get(f["chunk_id"])
                if meta is None:
                    continue
                items.append(
                    SearchResult(
                        chunk_id=f["chunk_id"],
                        document_id=meta["document_id"],
                        seq=meta["seq"],
                        title=meta["title"],
                        # Semantic-only hits have no FTS highlight; show the start
                        # of the passage instead of an empty preview.
                        snippet=grounding.display_snippet(f.get("snippet"), meta["content"]),
                        content=meta["content"] if (include_content or rerank) else None,
                        score=round(f.get("score", 0.0), 6),
                        mode=mode,
                        source_path=meta["source_path"],
                        source_url=meta.get("source_url"),
                        heading_path=meta["heading_path"],
                        doc_type=meta["doc_type"],
                        doc_date=meta["doc_date"],
                        char_start=meta["char_start"],
                        char_end=meta["char_end"],
                        sources=f.get("sources"),
                        page=meta["page"],
                    )
                )

        if rerank:
            with _stage("rerank"):
                items = rerank_items(query, items)
            if not include_content:
                for i in items:
                    i.content = None
        start = (page - 1) * limit
        paged = items[start : start + limit]
        return {
            "items": [self._to_dict(i) for i in paged],
            "total": len(items),
            "page": page,
            "page_size": limit,
            "mode": mode,
            "original_query": query,
            "expanded_query": query,
        }

    @staticmethod
    def _to_dict(r: SearchResult) -> dict[str, Any]:
        out = KbSearcher._base_dict(r)
        if r.content is not None:
            out["content"] = r.content
        return out

    @staticmethod
    def _base_dict(r: SearchResult) -> dict[str, Any]:
        return {
            "chunk_id": r.chunk_id,
            "document_id": r.document_id,
            "seq": r.seq,
            "title": r.title,
            "snippet": r.snippet,
            "score": r.score,
            "mode": r.mode,
            "source_path": r.source_path,
            "source_url": r.source_url,
            "heading_path": r.heading_path,
            "doc_type": r.doc_type,
            "doc_date": r.doc_date,
            "char_start": r.char_start,
            "char_end": r.char_end,
            "page": r.page,
            "sources": r.sources,
            "fusion_score": r.score,
            "rerank_score": r.rerank_score,
            "reranked": r.reranked,
        }


def embedding_terms(expanded: str) -> str:
    """Plain distinct terms of an expanded query, for the vector leg.

    The expansion is an FTS expression: operators and group syntax are not
    language, and repeated terms would be counted twice by the embedder.
    Each term is kept once, in order, so the vector leg sees the same words
    whatever the FTS syntax looks like.
    """
    words = [w for w in re.findall(r"\w+", expanded.lower()) if w not in ("or", "and")]
    return " ".join(dict.fromkeys(words))


def run_pipeline(
    db: Session,
    user_id: int,
    raw: str,
    *,
    mode: str = "hybrid",
    limit: int = 20,
    page: int = 1,
    filters: SearchFilters | None = None,
) -> dict[str, Any]:
    """Expansion -> search -> optional graph fusion. Shared by the HTTP route and MCP."""
    from app.services.kb import KbService, fusion, query as query_service

    expanded = raw
    semantic_query = None
    if KbService.bool_setting("KB_QUERY_EXPANSION_ENABLED", True):
        expanded = query_service.expand(db, user_id, raw)
        semantic_query = embedding_terms(expanded)
    mode = (mode or "hybrid").lower()
    result = KbSearcher(db, user_id).search(
        expanded,
        mode=mode if mode != "graph_fused" else "hybrid",
        limit=limit,
        page=page,
        filters=None if filters is None or filters.is_empty() else filters,
        semantic_query=semantic_query,
    )
    if mode == "graph_fused":
        items = fusion.graph_expand(db, user_id, result.get("items", []), cap=settings.KB_GRAPH_EXPAND_CAP)
        result.update(items=items, total=len(items), mode="graph_fused")
    result["original_query"] = raw
    result["expanded_query"] = expanded
    return result


__all__ = [
    "run_pipeline",
    "KbSearcher",
    "SearchFilters",
    "SearchResult",
    "semantic_search",
    "rrf_fuse",
]
