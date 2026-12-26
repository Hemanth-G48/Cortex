"""Idea 93 — full RAG pipeline hardening.

Refactors retrieval into composable stages so each is independently testable,
kill-switchable (``KB_RAG_STAGES``), and observable (stage latencies + final
groundedness feed ``ai_logs``, phrase 30):

1. **rewrite**  — Phase 3 Idea 24 expansion (aliases/typos/LLM rewrite).
2. **retrieve** — broad keyword + semantic top-k → RRF fusion → candidate pool
                  (optionally graph-expanded, Idea 94).
3. **rerank**   — deterministic term-overlap rerank; budget-capped LLM rerank
                  when available.
4. **verify**   — map answer claims to chunk ids (citation alignment).
5. **faithfulness** — post-generation groundedness score; below threshold the
                  pipeline regenerates once with an insistence prompt or
                  returns the deterministic cited fallback (Rule B: "not
                  found" rather than ungrounded).

The pipeline never raises; every stage degrades gracefully.
"""

from __future__ import annotations

import logging
import re
import time

from sqlalchemy.orm import Session

from app.config import settings
from app.services import ai_client
from app.services.kb import KbService
from app.services.kb import grounding
from app.services.kb import query as query_service
from app.services.kb.budget import budget_allows, record_generation
from app.services.kb.fusion import graph_expand
from app.services.kb.search import KbSearcher, embedding_terms

logger = logging.getLogger(__name__)

FAITHFULNESS_THRESHOLD = 0.4


def _stage_enabled(stage: str) -> bool:
    return settings.kb_rag_stages.get(stage, True)


# --------------------------------------------------------------------------- #
# Stage 1 — query rewrite (Idea 24 wrapper)
# --------------------------------------------------------------------------- #


def rewrite_query(db: Session, user_id: int, query: str) -> dict:
    """Expand aliases/typos (and LLM-rewrite when enabled). Returns both."""
    original = query
    expanded = query
    semantic_query = None
    if _stage_enabled("rewrite") and KbService.bool_setting("KB_QUERY_EXPANSION_ENABLED", True):
        expanded = query_service.expand(db, user_id, query)
        # The vector leg gets plain terms; the FTS syntax would be embedded as words.
        semantic_query = embedding_terms(expanded)
    return {"original_query": original, "expanded_query": expanded, "semantic_query": semantic_query}


# --------------------------------------------------------------------------- #
# Stage 2 — multi-stage retrieval
# --------------------------------------------------------------------------- #


def retrieve(
    db: Session,
    user_id: int,
    query: str,
    *,
    mode: str = "hybrid",
    limit: int = 8,
    graph_fuse: bool = False,
    semantic_query: str | None = None,
) -> list[dict]:
    """Broad keyword + semantic top-k → RRF fusion → optional graph expansion.

    Returns unified search items (with ``sources`` provenance). Never raises.
    """
    if not _stage_enabled("retrieve"):
        return []
    try:
        # One retrieval pass. ``KbSearcher.search`` already runs both legs and
        # fuses them; ``include_content`` attaches the chunk text so generation
        # is grounded on the passage, not the display snippet.
        searcher = KbSearcher(db, user_id)
        result = searcher.search(
            query, mode=mode, limit=limit * 4, include_content=True,
            semantic_query=semantic_query,
        )
        items = result.get("items", [])[: limit * 4]
        if graph_fuse and _stage_enabled("rerank"):
            items = graph_expand(db, user_id, items, cap=settings.KB_GRAPH_EXPAND_CAP)
        return items[:limit]
    except Exception as exc:  # noqa: BLE001 — retrieval must never break
        logger.warning("RAG retrieve failed: %s", exc)
        return []


# --------------------------------------------------------------------------- #
# Stage 3 — rerank
# --------------------------------------------------------------------------- #


def rerank(db: Session, user_id: int, items: list[dict], query: str) -> list[dict]:
    """Rerank the fused top-N (deterministic term-overlap; LLM when budgeted)."""
    if not _stage_enabled("rerank") or not items:
        return items
    tokens = set(re.findall(r"[a-z0-9']+", (query or "").lower()))
    if not tokens:
        return items

    def _overlap(item: dict) -> int:
        text = f"{item.get('title', '')} {grounding.passage_text(item)}".lower()
        return len(tokens & set(re.findall(r"[a-z0-9']+", text)))

    # LLM rerank is an optional enhancement; keep it budget-capped and safe.
    if ai_client.ai_available() and budget_allows(db, user_id):
        try:
            ranked_ids = _llm_rerank(db, user_id, items, query)
        except Exception as exc:  # noqa: BLE001 — fall back to term overlap
            logger.warning("LLM rerank failed: %s", exc)
            ranked_ids = None
        if ranked_ids:
            by_id = {i.get("chunk_id"): i for i in items}
            ordered = [by_id[cid] for cid in ranked_ids if cid in by_id]
            if ordered:
                return ordered
    return sorted(items, key=lambda i: (-_overlap(i), -(i.get("score") or 0.0)))


def _llm_rerank(db: Session, user_id: int, items: list[dict], query: str) -> list[int] | None:
    """Budget-capped LLM rerank returning chunk ids best-first, or None."""
    if not budget_allows(db, user_id):
        return None
    lines = "\n".join(
        f"{item.get('chunk_id')}: {item.get('title', '')} — "
        f"{grounding.passage_text(item, 200)}"
        for item in items
    )
    prompt = (
        "Rank these vault excerpts by relevance to the query. Return ONLY a JSON "
        f"array of chunk ids, most relevant first.\nQUERY: {query}\nEXCERPTS:\n{lines}"
    )
    parsed = ai_client.generate_json(prompt, max_tokens=400)
    if parsed is not None:
        record_generation(db, user_id, "rerank")  # W6b-1: a model answer only
    if isinstance(parsed, list):
        ids = [int(x) for x in parsed if isinstance(x, (int, float)) or str(x).lstrip('-').isdigit()]
        return ids
    return None


# --------------------------------------------------------------------------- #
# Stage 4 — citation verification
# --------------------------------------------------------------------------- #


def verify_citations(answer: str, items: list[dict]) -> dict:
    """Map the answer's ``[n]`` markers to the context blocks they cite.

    ``n`` is the block number from ``_blocks`` (1-based position in
    ``items``), not a chunk id — the previous implementation looked the
    number up as a chunk id and so almost never matched.
    """
    return grounding.map_citations(answer, items)


# --------------------------------------------------------------------------- #
# Stage 5 — faithfulness gate
# --------------------------------------------------------------------------- #


def faithfulness(answer: str, items: list[dict], question: str | None = None) -> float:
    """0–1: the share of the answer's cited sentences that the block their marker names supports.

    A marker counts only if it names a supplied block (W3-1), and only that block is checked
    against its sentence (citefix). With ``question`` the block must also address it (round 4).
    An answer with no supported citation scores 0.
    """
    if not answer or not items:
        return 0.0
    pairs = grounding.cited_pairs(answer, items)
    if not pairs:
        return 0.0
    flags = grounding.supported(pairs, items, question)
    return round(sum(flags) / len(flags), 4)


def generate_grounded(
    db: Session,
    user_id: int,
    query: str,
    items: list[dict],
    *,
    max_tokens: int = 800,
) -> dict:
    """Generate an answer from retrieval with the faithfulness gate (phrase 26).

    Uses the Phase 7 tutor prompt shape (numbered blocks + ``[source: path]``).
    Returns ``{answer, faithfulness_score, ai_used, regenerated}``.
    """
    if not items:
        return {
            "answer": (
                "Not found — nothing in your Second Brain covers this. "
                "Add a note about it and I'll be able to answer."
            ),
            "faithfulness_score": 0.0,
            "grounded": False,
            "ai_used": False,
            "regenerated": False,
        }
    from app.services.prompts import tutor_chat_prompt

    blocks = _blocks(items)
    prompt = tutor_chat_prompt(query, blocks)
    ai_used = False
    regenerated = False
    answer = None

    if budget_allows(db, user_id):
        raw = ai_client.generate(prompt, max_tokens=max_tokens)
        if raw:
            ai_used = True
            record_generation(db, user_id, "tutor")
            answer = grounding.strip_unresolved(raw, items)
            score = faithfulness(answer, items, query)
            if score < FAITHFULNESS_THRESHOLD and budget_allows(db, user_id):
                retry = ai_client.generate(
                    tutor_chat_prompt(query, blocks, insist_cite=True),
                    max_tokens=max_tokens,
                )
                if retry:
                    record_generation(db, user_id, "tutor")
                    retry_answer = grounding.strip_unresolved(retry, items)
                    # W3-5: the retry replaces the first answer only if it scores higher.
                    if faithfulness(retry_answer, items, query) > score:
                        answer, regenerated = retry_answer, True

    if answer is None:
        answer = _fallback(query, items)
        score = _fallback_score(answer, items)
    else:
        score = faithfulness(answer, items, query)
    return {
        "answer": answer,
        "faithfulness_score": score,
        "grounded": score >= FAITHFULNESS_THRESHOLD,
        "ai_used": ai_used,
        "regenerated": regenerated,
        # X-CITE: cited blocks that disagree (the answer is still returned; the UI may say "Sources disagree").
        "conflicts": grounding.conflicts(answer, items),
    }


def _blocks(items: list[dict]) -> str:
    return grounding.build_context(items)


def _fallback_score(answer: str, items: list[dict]) -> float:
    """The deterministic fallback quotes each block on its own line, so each line is scored alone.

    Scored as one text, its header and numbering dilute the quoted words below the threshold.
    """
    return max((faithfulness(line, items) for line in answer.splitlines()), default=0.0)


def _fallback(query: str, items: list[dict]) -> str:
    lines = ["Here's what your notes say:"]
    for i, item in enumerate(items[:3], start=1):
        src = grounding.source_label(item)
        lines.append(f"{i}. [source: {src}] {grounding.preview(grounding.passage_text(item), 300)}")
    lines.append("(Deterministic answer — AI generation is disabled.)")
    return "\n".join(lines)


# --------------------------------------------------------------------------- #
# Pipeline entry
# --------------------------------------------------------------------------- #


def run_pipeline(
    db: Session,
    user_id: int,
    query: str,
    *,
    mode: str = "hybrid",
    graph_fuse: bool = False,
    limit: int = 8,
    generate: bool = True,
) -> dict:
    """Compose the full pipeline; returns stage timing + result (phrase 21)."""
    started = time.perf_counter()
    stage_times: dict[str, int] = {}

    t0 = time.perf_counter()
    rewritten = rewrite_query(db, user_id, query)
    stage_times["rewrite_ms"] = int((time.perf_counter() - t0) * 1000)

    t0 = time.perf_counter()
    items = retrieve(
        db, user_id, rewritten["expanded_query"],
        mode=mode, limit=limit, graph_fuse=graph_fuse,
        semantic_query=rewritten["semantic_query"],
    )
    stage_times["retrieve_ms"] = int((time.perf_counter() - t0) * 1000)

    t0 = time.perf_counter()
    items = rerank(db, user_id, items, rewritten["expanded_query"])
    stage_times["rerank_ms"] = int((time.perf_counter() - t0) * 1000)

    result: dict = {
        "items": items,
        "original_query": rewritten["original_query"],
        "expanded_query": rewritten["expanded_query"],
        "stage_times_ms": stage_times,
        "total_ms": int((time.perf_counter() - started) * 1000),
        "mode": mode,
        "graph_fused": graph_fuse,
    }

    if generate:
        gen = generate_grounded(db, user_id, query, items)
        result.update(gen)
        result["citations"] = verify_citations(gen["answer"], items)
        result["grounded"] = gen["faithfulness_score"] >= FAITHFULNESS_THRESHOLD

    return result


__all__ = [
    "rewrite_query",
    "retrieve",
    "rerank",
    "verify_citations",
    "faithfulness",
    "generate_grounded",
    "run_pipeline",
    "FAITHFULNESS_THRESHOLD",
]
