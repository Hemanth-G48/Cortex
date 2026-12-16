"""Retrieval evaluation metrics (Phase 3, Idea 26, phrase 54).

Pure functions over ranked retrieval results: ``recall@k``, ``precision@k``,
and ``MRR`` (mean reciprocal rank). Used by the CLI eval harness and the
hermetic pytest suite.
"""

from __future__ import annotations

import math
from typing import Iterable


def recall_at_k(retrieved: Iterable[int], relevant: set[int], k: int | None = None) -> float:
    """Fraction of relevant chunks present in the top-k retrieved list."""
    if not relevant:
        return 0.0
    ranked = list(retrieved)
    if k is not None:
        ranked = ranked[:k]
    hits = sum(1 for cid in ranked if cid in relevant)
    return hits / len(relevant)


def precision_at_k(retrieved: Iterable[int], relevant: set[int], k: int | None = None) -> float:
    """Relevant items in the top k, divided by k (the standard definition).

    Dividing by ``len(ranked)`` instead would reward systems that return fewer
    results (RETRIEVAL_EVALUATION RE-6). With ``k=None`` the denominator is the
    length of the list.
    """
    ranked = list(retrieved)
    if k is not None:
        ranked = ranked[:k]
    denom = k if k is not None else len(ranked)
    if not denom:
        return 0.0
    hits = sum(1 for cid in ranked if cid in relevant)
    return hits / denom


def hit_at_k(retrieved: Iterable[int], relevant: set[int], k: int) -> float:
    """1.0 when any relevant item is in the top k, else 0.0 (hit rate per query)."""
    return 1.0 if any(cid in relevant for cid in list(retrieved)[:k]) else 0.0


def bootstrap_ci(values: list[float], n_boot: int = 1000, seed: int = 0, alpha: float = 0.05) -> tuple[float, float]:
    """Percentile bootstrap CI of the mean. Seeded, so reruns give the same interval."""
    import random

    if not values:
        return 0.0, 0.0
    rng = random.Random(seed)
    n = len(values)
    means = sorted(sum(values[rng.randrange(n)] for _ in range(n)) / n for _ in range(n_boot))
    lo = means[int(alpha / 2 * n_boot)]
    hi = means[min(n_boot - 1, int((1 - alpha / 2) * n_boot))]
    return lo, hi


def reciprocal_rank(retrieved: Iterable[int], relevant: set[int]) -> float:
    """1/rank of the first relevant chunk (0 if none retrieved)."""
    for rank, cid in enumerate(retrieved, start=1):
        if cid in relevant:
            return 1.0 / rank
    return 0.0


def ndcg_at_k(retrieved: Iterable[int], grades: dict[int, int], k: int = 10) -> float:
    """NDCG@k with linear gain (gain = grade). 0 when nothing is relevant."""
    import math

    ranked = list(retrieved)[:k]
    dcg = sum(grades.get(d, 0) / math.log2(i + 2) for i, d in enumerate(ranked))
    ideal = sorted((g for g in grades.values() if g > 0), reverse=True)[:k]
    idcg = sum(g / math.log2(i + 2) for i, g in enumerate(ideal))
    return dcg / idcg if idcg else 0.0


def percentile(values: list[float], pct: float) -> float:
    """Nearest-rank percentile (pct in 0..100); 0 for an empty list."""
    if not values:
        return 0.0
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, max(0, math.ceil(pct / 100 * len(ordered)) - 1))]


def mean_reciprocal_rank(
    per_query: Iterable[float],
) -> float:
    """MRR over a collection of per-query reciprocal ranks."""
    values = list(per_query)
    if not values:
        return 0.0
    return sum(values) / len(values)


def evaluate(
    results: list[tuple[list[int], set[int]]],
    k: int = 10,
) -> dict[str, float]:
    """Aggregate metrics over ``(retrieved_ids, relevant_ids)`` pairs.

    Returns ``{recall@k, precision@k, mrr, queries}``.
    """
    recalls: list[float] = []
    precisions: list[float] = []
    rrs: list[float] = []
    for retrieved, relevant in results:
        recalls.append(recall_at_k(retrieved, relevant, k))
        precisions.append(precision_at_k(retrieved, relevant, k))
        rrs.append(reciprocal_rank(retrieved, relevant))
    n = len(results)
    return {
        f"recall@{k}": (sum(recalls) / n) if n else 0.0,
        f"precision@{k}": (sum(precisions) / n) if n else 0.0,
        "mrr": mean_reciprocal_rank(rrs),
        "queries": n,
    }


__all__ = [
    "recall_at_k",
    "precision_at_k",
    "hit_at_k",
    "bootstrap_ci",
    "reciprocal_rank",
    "ndcg_at_k",
    "percentile",
    "mean_reciprocal_rank",
    "evaluate",
]
