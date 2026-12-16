"""Phase 5 — graded real-world evaluation harness, metrics and migration."""
from __future__ import annotations

import json

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.pool import StaticPool

from app.models import KbChunk, KbDocument, KbEvalRun, KbSource, User
from app.services.kb import eval_harness as h
from app.services.kb import eval_metrics as m


def test_ndcg_and_percentile():
    grades = {1: 3, 2: 1}
    assert m.ndcg_at_k([1, 2], grades, 10) == 1.0                       # ideal order
    assert 0 < m.ndcg_at_k([2, 1], grades, 10) < 1.0                    # worse order scores lower
    assert m.ndcg_at_k([9], grades, 10) == 0.0 and m.ndcg_at_k([1], {}, 10) == 0.0
    assert m.percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50) == 5 and m.percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95) == 10
    assert m.percentile([], 95) == 0.0


@pytest.fixture()
def corpus(db_session):
    db = db_session
    u = db.query(User).order_by(User.id).first()
    src = KbSource(user_id=u.id, name="v", root_path="/x")
    db.add(src); db.flush()
    docs = []
    for i in range(4):
        d = KbDocument(user_id=u.id, source_id=src.id, path_rel=f"d{i}.md", title=f"d{i}", doc_type="md", content_hash=f"h{i}")
        db.add(d); db.flush()
        db.add(KbChunk(user_id=u.id, document_id=d.id, seq=0, content="x", char_start=0, char_end=1))
        docs.append(d)
    db.commit()
    return db, u, docs


def _dataset(tmp_path, docs, bad_path=False):
    ds = {"name": "t", "version": "9", "queries": [
        {"id": "q1", "category": "factual", "query": "alpha", "relevant": [
            {"document_id": docs[0].id, "path_rel": "WRONG.md" if bad_path else "d0.md", "grade": 3},
            {"document_id": docs[1].id, "path_rel": "d1.md", "grade": 1}]},
        {"id": "q2", "category": "off_topic", "query": "zzz", "relevant": []},
    ]}
    p = tmp_path / "ds.json"; p.write_text(json.dumps(ds)); return p


def _fake_search(docs):
    def fake(self, query, mode=None, limit=20, page=1, filters=None, include_content=False):
        if query == "zzz":
            return {"items": []}
        ids = [docs[2].id, docs[0].id, docs[1].id]   # relevant doc ranked 2nd; grade-1 doc is not "relevant"
        return {"items": [{"document_id": d, "chunk_id": d, "score": 0.5} for d in ids]}
    return fake


def test_graded_eval_metrics_persistence_and_reproducibility(corpus, tmp_path, monkeypatch):
    from app.services.kb.search import KbSearcher
    db, u, docs = corpus
    monkeypatch.setattr(KbSearcher, "search", _fake_search(docs))
    path = _dataset(tmp_path, docs)
    out = h.run_graded_eval(db, u.id, mode="hybrid", rerank=False, dataset_path=path)
    x = out["metrics"]
    # precision@5 divides by K=5 (RE-6): one relevant document in the top 5 gives 1/5, not 1/3.
    assert x["scored_queries"] == 1 and x["recall@5"] == 1.0 and x["precision@5"] == 1 / 5 and x["mrr"] == 0.5
    assert 0 < x["ndcg@10"] < 1                                                   # relevant doc not first
    assert x["off_topic"] == {"queries": 1, "returned_any": 0, "mean_docs_returned": 0.0}
    row = db.get(KbEvalRun, out["run_id"])
    cfg = json.loads(row.config_json)
    assert cfg["dataset"]["version"] == "9" and cfg["rerank"]["enabled"] is False and cfg["snapshot"]["documents"] == 4
    assert cfg["embedding_space"] and row.mrr == 0.5 and row.recall_at_k == x["recall@10"]
    again = h.run_graded_eval(db, u.id, mode="hybrid", rerank=False, dataset_path=path)
    assert {k: v for k, v in again["metrics"].items() if "latency" not in k and k not in ("wall_seconds", "warmup_ms")} == \
           {k: v for k, v in x.items() if "latency" not in k and k not in ("wall_seconds", "warmup_ms")}
    assert h.compare_runs(db, out["run_id"], again["run_id"])["mrr"][2] == 0


def test_graded_eval_rejects_mismatched_snapshot_and_restores_rerank(corpus, tmp_path, monkeypatch):
    from app.config import settings
    db, u, docs = corpus
    before = settings.KB_RERANK_ENABLED
    with pytest.raises(ValueError, match="does not match"):
        h.run_graded_eval(db, u.id, dataset_path=_dataset(tmp_path, docs, bad_path=True), persist=False)
    assert settings.KB_RERANK_ENABLED == before


def test_eval_runs_column_migration_is_idempotent():
    import app.database as database
    old = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
    from app.database import Base
    Base.metadata.create_all(bind=old)                      # the app's startup creates tables first
    with old.begin() as c:
        c.execute(text("DROP TABLE kb_eval_runs"))
        c.execute(text("CREATE TABLE kb_eval_runs (id INTEGER PRIMARY KEY, golden_set VARCHAR(120), mrr FLOAT)"))
        c.execute(text("INSERT INTO kb_eval_runs (golden_set, mrr) VALUES ('legacy', 0.5)"))
    real = database.engine
    database.engine = old
    try:
        database.migrate_schema(); database.migrate_schema()      # twice: idempotent
    finally:
        database.engine = real
    with old.begin() as c:
        cols = {r[1] for r in c.execute(text("PRAGMA table_info(kb_eval_runs)"))}
        row = c.execute(text("SELECT golden_set, mrr, config_json, metrics_json FROM kb_eval_runs")).one()
    assert {"config_json", "metrics_json"} <= cols and tuple(row) == ("legacy", 0.5, None, None)   # legacy row preserved
