"""Retrieval evaluation harness (Phase 3, Idea 26, phrases 51–60).

Loads golden sets from ``backend/tests/fixtures/kb_eval/*.json``, runs offline
retrieval in the three ``KB_SEARCH_MODE``s, computes recall@k / precision@k /
MRR, and records each run into ``kb_eval_runs`` for trend tracking.
"""

from __future__ import annotations

import json
import logging
from pathlib import Path

from sqlalchemy.orm import Session

import hashlib
import time
from contextlib import contextmanager

from app.config import settings
from app.models import KbChunk, KbDocument, KbEvalRun
from app.services.kb import embedding_space
from app.services.kb.eval_metrics import evaluate, ndcg_at_k, percentile
from app.services.kb.search import KbSearcher

logger = logging.getLogger(__name__)

DEFAULT_FIXTURE_DIR = Path(__file__).resolve().parents[3] / "tests" / "fixtures" / "kb_eval"


def load_golden_set(path: Path) -> list[dict]:
    """Load a golden-set JSON file: [{query, relevant_chunk_ids, subject}]."""
    with open(path, encoding="utf-8") as fh:
        data = json.load(fh)
    items = []
    for entry in data:
        if not isinstance(entry, dict) or not entry.get("query"):
            continue
        relevant = [int(i) for i in entry.get("relevant_chunk_ids", [])]
        items.append(
            {
                "query": entry["query"],
                "subject": entry.get("subject", ""),
                "relevant_chunk_ids": relevant,
            }
        )
    return items


def run_eval(
    db: Session,
    user_id: int,
    mode: str = "hybrid",
    k: int = 10,
    fixture_dir: Path | None = None,
    persist: bool = True,
) -> list[dict]:
    """Run every golden query in ``mode`` and compute aggregate metrics.

    Returns per-query rows (for the dashboard) and persists a ``KbEvalRun``
    summary row when ``persist`` is true.
    """
    fixture_dir = fixture_dir or DEFAULT_FIXTURE_DIR
    runs: list[dict] = []
    searcher = KbSearcher(db, user_id)
    for path in sorted(fixture_dir.glob("*.json")):
        golden = load_golden_set(path)
        if not golden:
            continue
        results: list[tuple[list[int], set[int]]] = []
        for entry in golden:
            resp = searcher.search(
                entry["query"],
                mode=mode,
                limit=max(k, 10),
                page=1,
            )
            retrieved = [item["chunk_id"] for item in resp["items"]]
            results.append((retrieved, set(entry["relevant_chunk_ids"])))
        metrics = evaluate(results, k=k)
        runs.append(
            {
                "golden_set": path.stem,
                "queries": metrics["queries"],
                "recall@k": metrics[f"recall@{k}"],
                "precision@k": metrics[f"precision@{k}"],
                "mrr": metrics["mrr"],
            }
        )
        if persist:
            db.add(
                KbEvalRun(
                    user_id=user_id,
                    golden_set=path.stem,
                    mode=mode,
                    queries=metrics["queries"],
                    recall_at_k=metrics[f"recall@{k}"],
                    precision_at_k=metrics[f"precision@{k}"],
                    mrr=metrics["mrr"],
                )
            )
    if persist:
        db.commit()
    return runs


REAL_DATASET = DEFAULT_FIXTURE_DIR.parent / "kb_eval_real" / "real_world_v1.json"
RELEVANT_GRADE = 2  # binary metrics treat grade >= 2 ("relevant", "directly answers") as relevant
GRADED_POOL = 30  # chunks fetched per query, deduped to documents before scoring


def load_graded_dataset(path: Path | None = None) -> dict:
    """Load a document-level graded golden set (see ``kb_eval_real/``)."""
    path = Path(path or REAL_DATASET)
    raw = path.read_bytes()
    ds = json.loads(raw)
    if not ds.get("queries"):
        raise ValueError(f"{path} has no queries")
    ds["sha256"] = hashlib.sha256(raw).hexdigest()
    return ds


@contextmanager
def _rerank_override(enabled: bool | None):
    previous = settings.KB_RERANK_ENABLED
    if enabled is not None:
        settings.KB_RERANK_ENABLED = enabled
    try:
        yield
    finally:
        settings.KB_RERANK_ENABLED = previous


def _snapshot(db: Session, user_id: int) -> dict:
    """Identity of the data a run was measured on (stable across file copies)."""
    rows = (
        db.query(KbDocument.id, KbDocument.content_hash)
        .filter(KbDocument.user_id == user_id)
        .order_by(KbDocument.id)
        .all()
    )
    digest = hashlib.sha256("|".join(f"{i}:{h}" for i, h in rows).encode()).hexdigest()
    return {
        "documents": len(rows),
        "chunks": db.query(KbChunk).filter(KbChunk.user_id == user_id).count(),
        "fingerprint": digest[:16],
    }


def _doc_ranking(items: list[dict]) -> list[int]:
    seen: list[int] = []
    for it in items:
        if it["document_id"] not in seen:
            seen.append(it["document_id"])
    return seen


def run_graded_eval(
    db: Session,
    user_id: int,
    mode: str = "hybrid",
    rerank: bool | None = None,
    dataset_path: Path | None = None,
    persist: bool = True,
) -> dict:
    """Evaluate ``KbSearcher`` on the graded document-level golden set.

    ``rerank`` overrides ``KB_RERANK_ENABLED`` for this run only (None keeps
    the setting). Binary metrics count grade >= 2 as relevant; NDCG uses the
    raw grades. Off-topic queries (no relevant docs) are scored separately:
    they report how often retrieval still returns results. Persists a
    ``KbEvalRun`` with the full configuration so the run can be reproduced.
    """
    from app.services.kb.search import KbSearcher

    ds = load_graded_dataset(dataset_path)
    wanted = {r["document_id"]: r["path_rel"] for q in ds["queries"] for r in q["relevant"]}
    present = dict(db.query(KbDocument.id, KbDocument.path_rel).filter(KbDocument.id.in_(wanted)).all())
    stale = [d for d, p in wanted.items() if present.get(d) != p]
    if stale:
        raise ValueError(
            f"Dataset does not match this database ({len(stale)} labelled documents missing or renamed, "
            f"e.g. id {stale[0]}). Evaluate on the snapshot it was built from."
        )

    searcher = KbSearcher(db, user_id)
    space = embedding_space.active(db, user_id)
    rows: list[dict] = []
    started = time.perf_counter()
    with _rerank_override(rerank):
        effective_rerank = bool(settings.KB_RERANK_ENABLED and mode == "hybrid")
        # Untimed-in-stats warm-up so model loads don't pollute p50/p95; its
        # duration is the cold-start cost of this configuration.
        w0 = time.perf_counter()
        searcher.search(ds["queries"][0]["query"], mode=mode, limit=GRADED_POOL, page=1)
        warmup_ms = (time.perf_counter() - w0) * 1000
        for q in ds["queries"]:
            t0 = time.perf_counter()
            items = searcher.search(q["query"], mode=mode, limit=GRADED_POOL, page=1)["items"]
            latency_ms = (time.perf_counter() - t0) * 1000
            ranked = _doc_ranking(items)
            grades = {r["document_id"]: r["grade"] for r in q["relevant"]}
            relevant = {d for d, g in grades.items() if g >= RELEVANT_GRADE}
            rows.append({
                "id": q["id"], "category": q["category"], "latency_ms": latency_ms,
                "ranked": ranked, "grades": grades, "relevant": relevant,
                "top_score": items[0]["score"] if items else None,
            })

    scored = [r for r in rows if r["relevant"]]
    off = [r for r in rows if r["category"] == "off_topic"]
    results = [(r["ranked"], r["relevant"]) for r in scored]
    m5, m10 = evaluate(results, k=5), evaluate(results, k=10)
    lat = [r["latency_ms"] for r in rows]

    def by_cat(cat: str) -> dict:
        sub = [(r["ranked"], r["relevant"]) for r in scored if r["category"] == cat]
        e = evaluate(sub, k=10)
        return {"queries": e["queries"], "recall@10": e["recall@10"], "mrr": e["mrr"]}

    metrics = {
        "scored_queries": len(scored),
        "recall@5": m5["recall@5"], "recall@10": m10["recall@10"],
        "precision@5": m5["precision@5"], "precision@10": m10["precision@10"],
        "mrr": m10["mrr"],
        "ndcg@10": sum(ndcg_at_k(r["ranked"], r["grades"], 10) for r in scored) / len(scored) if scored else 0.0,
        "latency_ms_p50": percentile(lat, 50), "latency_ms_p95": percentile(lat, 95),
        "off_topic": {
            "queries": len(off),
            "returned_any": sum(1 for r in off if r["ranked"]),
            "mean_docs_returned": (sum(len(r["ranked"]) for r in off) / len(off)) if off else 0.0,
        },
        "by_category": {c: by_cat(c) for c in sorted({r["category"] for r in scored})},
        "per_query": {r["id"]: {"rr": next((1 / (i + 1) for i, d in enumerate(r["ranked"]) if d in r["relevant"]), 0.0)} for r in scored},
        "warmup_ms": warmup_ms,
        "wall_seconds": time.perf_counter() - started,
    }
    config = {
        "dataset": {"name": ds["name"], "version": ds["version"], "sha256": ds["sha256"][:16], "queries": len(ds["queries"])},
        "snapshot": _snapshot(db, user_id),
        "embedding_space": space.id,
        "mode": mode, "pool_chunks": GRADED_POOL, "relevant_grade": RELEVANT_GRADE,
        "rerank": {"enabled": effective_rerank, "model": settings.KB_RERANK_MODEL, "top_n": settings.KB_RERANK_TOP_N},
        "semantic_min_score": settings.KB_SEMANTIC_MIN_SCORE,
    }
    run_id = None
    if persist:
        row = KbEvalRun(
            user_id=user_id, golden_set=f"{ds['name']}_v{ds['version']}", mode=mode,
            queries=len(scored), recall_at_k=metrics["recall@10"], precision_at_k=metrics["precision@10"],
            mrr=metrics["mrr"], config_json=json.dumps(config), metrics_json=json.dumps(metrics),
        )
        db.add(row)
        db.commit()
        run_id = row.id
    return {"run_id": run_id, "config": config, "metrics": metrics}


def compare_runs(db: Session, a_id: int, b_id: int) -> dict[str, tuple[float, float, float]]:
    """Metric-by-metric (a, b, b-a) for two persisted graded runs."""
    ms = []
    for rid in (a_id, b_id):
        row = db.get(KbEvalRun, rid)
        if row is None or not row.metrics_json:
            raise ValueError(f"eval run {rid} not found or has no extended metrics")
        ms.append(json.loads(row.metrics_json))
    keys = ["recall@5", "recall@10", "precision@5", "precision@10", "mrr", "ndcg@10", "latency_ms_p50", "latency_ms_p95"]
    return {k: (ms[0][k], ms[1][k], ms[1][k] - ms[0][k]) for k in keys}


__all__ = ["load_golden_set", "run_eval", "DEFAULT_FIXTURE_DIR", "REAL_DATASET", "load_graded_dataset", "run_graded_eval", "compare_runs"]
