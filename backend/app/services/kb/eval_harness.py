"""Retrieval evaluation harness (Phase 3, Idea 26, phrases 51–60).

Loads golden sets from ``backend/tests/fixtures/kb_eval/*.json``, runs offline
retrieval in the three ``KB_SEARCH_MODE``s, computes recall@k / precision@k /
MRR, and records each run into ``kb_eval_runs`` for trend tracking.
"""

from __future__ import annotations

import json
import logging
from pathlib import Path

from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

import hashlib
import shutil
import tempfile
import time
from contextlib import ExitStack, contextmanager

from app.config import settings
from app.models import KbChunk, KbDocument, KbEvalRun
from app.services.kb import embedding_space
from app.services.kb.eval_metrics import (
    bootstrap_ci,
    evaluate,
    hit_at_k,
    ndcg_at_k,
    percentile,
    precision_at_k,
    recall_at_k,
    reciprocal_rank,
)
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

    Legacy: ``kb_eval/*.json`` lists database-specific chunk ids, so results do
    not transfer between databases (RETRIEVAL_EVALUATION RE-11). Use
    ``run_hermetic_eval`` or ``run_graded_eval`` for reproducible numbers.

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


# --------------------------------------------------------------------------- #
# Hermetic corpus evaluation (RETRIEVAL_EVALUATION RE-1..RE-12).
#
# Builds a fresh SQLite file from the checked-in synthetic corpus through the
# production scan/ingest path, maps path_rel to document ids at run time, and
# measures each retrieval path as its own labelled configuration. It never
# opens the application database (RE-3). Retrieval code is not changed here.
# --------------------------------------------------------------------------- #
CORPUS_DIR = DEFAULT_FIXTURE_DIR.parent / "kb_eval_corpus"
HERMETIC_POOL = 30  # items fetched per query before document de-duplication
N_BOOT = 1000  # bootstrap resamples for confidence intervals (RE-10)


def verify_corpus(corpus_dir: Path = CORPUS_DIR) -> dict:
    """Check every vault file against MANIFEST.json and return the manifest (with its hash)."""
    raw = (corpus_dir / "MANIFEST.json").read_bytes()
    man = json.loads(raw)
    vault = corpus_dir / "vault"
    listed = {f["path_rel"] for f in man["files"]}
    on_disk = {p.relative_to(vault).as_posix() for p in [*vault.rglob("*.md"), *vault.rglob("*.pdf")]}
    if listed != on_disk:
        raise ValueError(
            f"vault and MANIFEST.json differ: only on disk {sorted(on_disk - listed)[:3]}, "
            f"only in manifest {sorted(listed - on_disk)[:3]}"
        )
    for f in man["files"]:
        if hashlib.sha256((vault / f["path_rel"]).read_bytes()).hexdigest() != f["sha256"]:
            raise ValueError(f"corpus file changed since MANIFEST.json was written: {f['path_rel']}")
    man["sha256"] = hashlib.sha256(raw).hexdigest()
    return man


def load_corpus_queries(corpus_dir: Path = CORPUS_DIR) -> dict:
    """Load the labelled query set; ``sha256`` is the hash of the file as written."""
    raw = (corpus_dir / "queries_v1.json").read_bytes()
    ds = json.loads(raw)
    ds["sha256"] = hashlib.sha256(raw).hexdigest()
    return ds


def _norm(text: str) -> str:
    return " ".join(text.split())


@contextmanager
def _settings_override(overrides: dict):
    previous = {k: getattr(settings, k) for k in overrides}
    for k, v in overrides.items():
        setattr(settings, k, v)
    try:
        yield
    finally:
        for k, v in previous.items():
            setattr(settings, k, v)


@contextmanager
def _app_sessions_redirected(make_session):
    """Point the app's global ``SessionLocal`` names at ``make_session`` while active.

    Some ingest-time hooks (job tracking, automation, lifecycle) open the global
    application session by itself. Without this, a hermetic run would write
    those rows into whatever database the environment names. Only the names
    that resolve ``SessionLocal`` are swapped; no retrieval or ingest code changes.
    """
    import app.database as app_db
    from app.services.kb import jobs as kb_jobs

    saved = (app_db.SessionLocal, kb_jobs.SessionLocal)
    app_db.SessionLocal = make_session
    kb_jobs.SessionLocal = make_session
    try:
        yield
    finally:
        app_db.SessionLocal, kb_jobs.SessionLocal = saved


def _build_index(workdir: Path, corpus_dir: Path, concepts: list[dict], name: str, chunk_overrides: dict, stack):
    """Ingest the corpus into a new SQLite file via the production scan path.

    The app-session redirect is entered on ``stack`` and stays active for the
    rest of the run. Returns ``(session, engine, user_id, doc_id_by_path)``;
    the caller closes both.
    """
    from app.database import Base
    from app.models import KbConcept, KbSource, User
    from app.services.kb import vector_index
    from app.services.kb.scanner import scan_and_ingest

    base = workdir / name
    shutil.copytree(corpus_dir / "vault", base / "vault")
    engine = create_engine(f"sqlite:///{base / 'eval.db'}", connect_args={"check_same_thread": False})
    Base.metadata.create_all(bind=engine)
    vector_index.invalidate()
    make_session = sessionmaker(bind=engine)
    stack.enter_context(_app_sessions_redirected(make_session))
    db = make_session()
    user = User(name="eval-corpus")
    db.add(user)
    db.flush()
    for c in concepts:
        db.add(KbConcept(user_id=user.id, canonical_name=c["canonical"], aliases=json.dumps(c["aliases"])))
    src = KbSource(user_id=user.id, name="eval-corpus", root_path=str(base / "vault"))
    db.add(src)
    db.commit()
    with _settings_override(chunk_overrides):
        scan_and_ingest(db, src.id)
    # Lifecycle fixtures (W0-3): archive through the production function, then
    # remove the file and rescan so the folder sweep marks it deleted.
    from app.services.kb.neardup import archive_document

    manifest = json.loads((corpus_dir / "MANIFEST.json").read_text(encoding="utf-8"))
    lifecycle = {f["path_rel"]: f["status"] for f in manifest["files"] if f.get("status", "active") != "active"}
    ids = dict(db.query(KbDocument.path_rel, KbDocument.id).filter(KbDocument.user_id == user.id).all())
    for path_rel, state in lifecycle.items():
        if state == "archived":
            archive_document(db, user.id, ids[path_rel])
        elif state == "deleted":
            (base / "vault" / path_rel).unlink()
    if "deleted" in lifecycle.values():
        scan_and_ingest(db, src.id)
    ids = dict(db.query(KbDocument.path_rel, KbDocument.id).filter(KbDocument.user_id == user.id).all())
    return db, engine, user.id, ids


def _searcher_runner(mode: str):
    def run(db: Session, uid: int, query: str) -> list[dict]:
        return KbSearcher(db, uid).search(query, mode=mode, limit=HERMETIC_POOL, page=1)["items"]
    return run


def _pipeline_runner(mode: str):
    def run(db: Session, uid: int, query: str) -> list[dict]:
        from app.services.kb.search import run_pipeline

        return run_pipeline(db, uid, query, mode=mode, limit=HERMETIC_POOL)["items"]
    return run


def _tutor_runner(db: Session, uid: int, query: str) -> list[dict]:
    from app.services.kb import tutor

    return tutor.retrieve_chunks(db, uid, query)  # production limit: KB_TUTOR_MAX_CHUNKS


# name, what it is, runner, settings overrides. Ablations flip one setting.
HERMETIC_CONFIGS = [
    ("run_pipeline/hybrid", "/api/kb/search path, query expansion on", _pipeline_runner("hybrid"), {}),
    ("run_pipeline/hybrid/no_expansion", "ablation: KB_QUERY_EXPANSION_ENABLED off",
     _pipeline_runner("hybrid"), {"KB_QUERY_EXPANSION_ENABLED": False}),
    ("run_pipeline/graph_fused", "ablation: graph fusion on", _pipeline_runner("graph_fused"), {}),
    ("KbSearcher.search/hybrid", "building block, no expansion", _searcher_runner("hybrid"), {}),
    ("KbSearcher.search/keyword", "FTS only, no expansion", _searcher_runner("keyword"), {}),
    ("run_pipeline/keyword", "FTS through the user path (expansion on)", _pipeline_runner("keyword"), {}),
    ("KbSearcher.search/semantic", "vector only, no expansion", _searcher_runner("semantic"), {}),
    ("tutor.retrieve_chunks", "Tutor path: expansion, token drop, context cap", _tutor_runner, {}),
]


def _keys_by_doc(doc_by_path: dict, key_by_path: dict) -> dict:
    return {doc_by_path[p]: key for p, key in key_by_path.items() if p in doc_by_path}


def _aggregate(rows: list[dict]) -> dict:
    def mean(xs):
        xs = list(xs)
        return sum(xs) / len(xs) if xs else 0.0

    out: dict = {"queries": len(rows)}
    for k in (1, 5, 10):
        out[f"recall@{k}"] = mean(recall_at_k(r["ranked"], r["relevant"], k) for r in rows)
        out[f"precision@{k}"] = mean(precision_at_k(r["ranked"], r["relevant"], k) for r in rows)
        out[f"hit_rate@{k}"] = mean(hit_at_k(r["ranked"], r["relevant"], k) for r in rows)
    for k in (5, 10):
        out[f"ndcg@{k}"] = mean(ndcg_at_k(r["ranked"], r["grades"], k) for r in rows)
    out["mrr"] = mean(reciprocal_rank(r["ranked"], r["relevant"]) for r in rows)
    return out


def _ci(rows: list[dict], fn) -> list[float]:
    lo, hi = bootstrap_ci([fn(r) for r in rows], n_boot=N_BOOT)
    return [round(lo, 4), round(hi, 4)]


def _measure(db, uid, runner, queries, doc_by_path, key_by_doc, budget, repeats) -> dict:
    """Run one configuration over the query set ``repeats`` times and score it.

    Metrics come from the first pass; later passes exist only to measure
    latency and to check that the rankings are identical.
    """
    t0 = time.perf_counter()
    runner(db, uid, queries[0]["query"])  # untimed warm-up (model and index load)
    warmup_ms = (time.perf_counter() - t0) * 1000

    passes = []
    for _ in range(repeats):
        timed = []
        for q in queries:
            s = time.perf_counter()
            items = runner(db, uid, q["query"])
            timed.append((items, (time.perf_counter() - s) * 1000))
        passes.append(timed)
    signature = [[it["chunk_id"] for it in items] for items, _ in passes[0]]
    deterministic = all([[it["chunk_id"] for it in items] for items, _ in p] == signature for p in passes[1:])

    path_of = {doc_id: path for path, doc_id in doc_by_path.items()}
    status_of = dict(db.query(KbDocument.id, KbDocument.status).filter(KbDocument.user_id == uid).all())
    lifecycle_hits = {"archived": 0, "deleted": 0}  # non-live documents in the top 10, all queries
    rows, per_query = [], []
    for q, (items, _) in zip(queries, passes[0]):
        grades = {doc_by_path[r["path_rel"]]: r["grade"] for r in q["relevant"]}
        relevant = {d for d, g in grades.items() if g >= RELEVANT_GRADE}
        ranked = _doc_ranking(items)
        for d in ranked[:10]:
            if status_of.get(d) in lifecycle_hits:
                lifecycle_hits[status_of[d]] += 1
        budget_items = items[:budget]
        contents = {}
        if budget_items:
            contents = dict(
                db.query(KbChunk.id, KbChunk.content)
                .filter(KbChunk.id.in_([it["chunk_id"] for it in budget_items]))
                .all()
            )
        covered, supporting = set(), 0
        for it in budget_items:
            text = _norm(contents.get(it["chunk_id"]) or "")
            d = it["document_id"]
            if d in relevant and _norm(key_by_doc[d]) in text:
                covered.add(d)
                supporting += 1
        row = {
            "id": q["id"], "category": q["category"], "expect_abstain": q["expect_abstain"],
            "ranked": ranked, "grades": grades, "relevant": relevant, "n_items": len(items),
            "covered": covered, "supporting": supporting, "budget_n": len(budget_items),
            "context_chars": sum(len(contents.get(it["chunk_id"]) or "") for it in budget_items),
        }
        rows.append(row)
        rank = next((i + 1 for i, d in enumerate(ranked) if d in relevant), None)
        per_query.append({
            "id": q["id"], "category": q["category"], "n_items": len(items),
            "query": q["query"],
            "first_relevant_rank": rank,
            "top_docs": [path_of.get(d) for d in ranked[:3]],
            "relevant_docs": sorted(path_of.get(d) for d in relevant),
            "passage_recall": (len(covered) / len(relevant)) if relevant else None,
            "context_chars": row["context_chars"],
        })

    scored = [r for r in rows if r["relevant"]]
    off = [r for r in rows if r["expect_abstain"]]
    by_cat = {}
    for cat in sorted({r["category"] for r in scored}):
        sub = [r for r in scored if r["category"] == cat]
        agg = _aggregate(sub)
        by_cat[cat] = {
            "queries": len(sub), "recall@10": agg["recall@10"], "mrr": agg["mrr"],
            "recall@10_ci95": _ci(sub, lambda r: recall_at_k(r["ranked"], r["relevant"], 10)),
        }
    lat_p50 = [percentile([lat for _, lat in p], 50) for p in passes]
    lat_p95 = [percentile([lat for _, lat in p], 95) for p in passes]
    off_correct = sum(1 for r in off if r["n_items"] == 0)
    ans_nonempty = sum(1 for r in scored if r["n_items"] > 0)
    overall = _aggregate(scored)
    overall["recall@10_ci95"] = _ci(scored, lambda r: recall_at_k(r["ranked"], r["relevant"], 10))
    overall["mrr_ci95"] = _ci(scored, lambda r: reciprocal_rank(r["ranked"], r["relevant"]))
    overall["ndcg@10_ci95"] = _ci(scored, lambda r: ndcg_at_k(r["ranked"], r["grades"], 10))
    return {
        "metrics": overall,
        "by_category": by_cat,
        "abstention": {
            "off_topic_queries": len(off),
            "off_topic_empty_result": off_correct,
            "answerable_nonempty_result": ans_nonempty,
            "answerable_queries": len(scored),
            "accuracy": (off_correct + ans_nonempty) / (len(off) + len(scored)) if (off or scored) else 0.0,
        },
        "context": {
            "budget_chunks": budget,
            "passage_recall": mean_or_zero([len(r["covered"]) / len(r["relevant"]) for r in scored]),
            "passage_precision": mean_or_zero([r["supporting"] / r["budget_n"] for r in scored if r["budget_n"]]),
            "context_chars_mean": mean_or_zero([r["context_chars"] for r in rows]),
            "tokens": "not measured: no model is called by retrieval",
        },
        "latency": {
            "repeats": repeats,
            "warmup_ms": round(warmup_ms, 2),
            "p50_ms_per_repeat": [round(x, 2) for x in lat_p50],
            "p95_ms_per_repeat": [round(x, 2) for x in lat_p95],
            "p50_range_ms": [round(min(lat_p50), 2), round(max(lat_p50), 2)],
            "p95_range_ms": [round(min(lat_p95), 2), round(max(lat_p95), 2)],
        },
        "deterministic_across_repeats": deterministic,
        "non_live_in_top10": lifecycle_hits,
        "per_query": per_query,
    }


def mean_or_zero(xs) -> float:
    xs = list(xs)
    return sum(xs) / len(xs) if xs else 0.0


def _environment() -> dict:
    """Library versions that can change retrieval scores (BASELINE §3.3). ``None`` = not installed."""
    import platform
    import sqlite3
    from importlib import metadata

    import numpy

    def version(*names: str) -> str | None:
        for name in names:
            try:
                return metadata.version(name)
            except metadata.PackageNotFoundError:
                continue
        return None

    return {
        "python": platform.python_version(),
        "numpy": numpy.__version__,
        "sqlite": sqlite3.sqlite_version,
        "fastembed": version("fastembed", "fastembed-gpu"),
        "onnxruntime": version("onnxruntime", "onnxruntime-gpu"),
    }


def run_hermetic_eval(
    repeats: int = 3,
    max_queries: int | None = None,
    corpus_dir: Path = CORPUS_DIR,
    chunk_variants: tuple[int, ...] = (150,),
) -> dict:
    """Measure every hermetic configuration on the checked-in corpus.

    ``max_queries`` takes an evenly spaced subset (for quick checks). Chunk
    variants are separate ingests of the same corpus with a different
    ``KB_CHUNK_SIZE``; they are scored on ``run_pipeline/hybrid`` only.
    """
    manifest = verify_corpus(corpus_dir)
    ds = load_corpus_queries(corpus_dir)
    queries = ds["queries"]
    if max_queries and max_queries < len(queries):
        step = len(queries) / max_queries
        queries = [queries[int(i * step)] for i in range(max_queries)]
    key_by_path = {f["path_rel"]: f["key_passage"] for f in manifest["files"] if f["key_passage"]}
    budget = settings.KB_TUTOR_MAX_CHUNKS
    workdir = Path(tempfile.mkdtemp(prefix="kb-eval-"))
    stack = ExitStack()
    try:
        # Jobs run inline. Background jobs could outlive the temp database and
        # write after cleanup; pytest gets the same behaviour via sync_mode().
        stack.enter_context(_settings_override({"KB_JOBS_SYNC": True}))
        db, engine, uid, doc_by_path = _build_index(workdir, corpus_dir, ds["concepts"], "baseline", {}, stack)
        try:
            key_by_doc = _keys_by_doc(doc_by_path, key_by_path)
            configs = {}
            for name, _what, runner, overrides in HERMETIC_CONFIGS:
                with _settings_override(overrides):
                    configs[name] = _measure(db, uid, runner, queries, doc_by_path, key_by_doc, budget, repeats)
                configs[name]["description"] = _what
            variants = {}
            for size in chunk_variants:
                vdb, vengine, vuid, vdocs = _build_index(
                    workdir, corpus_dir, ds["concepts"], f"chunk{size}",
                    {"KB_CHUNK_SIZE": size, "KB_CHUNK_OVERLAP": min(settings.KB_CHUNK_OVERLAP, size // 5)},
                    stack,
                )
                try:
                    variants[f"chunk_size={size}"] = _measure(
                        vdb, vuid, _pipeline_runner("hybrid"), queries, vdocs,
                        _keys_by_doc(vdocs, key_by_path), budget, repeats,
                    )
                finally:
                    vdb.close()
                    vengine.dispose()
        finally:
            db.close()
            engine.dispose()
    finally:
        stack.close()
        shutil.rmtree(workdir, ignore_errors=True)
    return {
        "config": {
            "embedder": settings.EMBEDDINGS_BACKEND,
            "rerank_enabled": settings.KB_RERANK_ENABLED,
            "chunk_size": settings.KB_CHUNK_SIZE,
            "chunk_overlap": settings.KB_CHUNK_OVERLAP,
            "tutor_max_chunks": budget,
            "pool": HERMETIC_POOL,
            "repeats": repeats,
            "relevant_grade": RELEVANT_GRADE,
            "bootstrap_resamples": N_BOOT,
            "database": "temporary SQLite file, deleted after the run",
            "jobs": "run inline (KB_JOBS_SYNC=true for the run)",
            **_environment(),
        },
        "corpus": {
            "manifest_sha256": manifest["sha256"],
            "notes": len(manifest["files"]),
            "queries": len(queries),
            "queries_in_dataset": len(ds["queries"]),
            "dataset_sha256": ds["sha256"],
            "category_counts": ds["category_counts"],
        },
        "configs": configs,
        "chunk_variants": variants,
        "not_measured": {
            "per_stage_latency": "needs stage timers inside search.py; this change does not touch retrieval code",
            "rerank": "KB_RERANK_ENABLED is false in the hermetic settings; enabling it needs a model download",
            "metadata_filters": "not run in this pass",
            "tokens": "no model is called; context_chars_mean is a character count, not tokens",
            "pdfs_and_deleted_documents": "not in the corpus",
        },
    }


def main(argv: list[str] | None = None) -> int:
    import argparse

    parser = argparse.ArgumentParser(description="Hermetic retrieval evaluation on the synthetic corpus.")
    parser.add_argument("--out", type=Path, required=True, help="where to write the JSON result")
    parser.add_argument("--repeats", type=int, default=3)
    parser.add_argument("--max-queries", type=int, default=None)
    args = parser.parse_args(argv)
    result = run_hermetic_eval(repeats=args.repeats, max_queries=args.max_queries)
    args.out.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"wrote {args.out}")
    return 0


__all__ = [
    "load_golden_set", "run_eval", "DEFAULT_FIXTURE_DIR", "REAL_DATASET", "load_graded_dataset",
    "run_graded_eval", "compare_runs", "CORPUS_DIR", "verify_corpus", "load_corpus_queries",
    "run_hermetic_eval", "main",
]

if __name__ == "__main__":
    raise SystemExit(main())
