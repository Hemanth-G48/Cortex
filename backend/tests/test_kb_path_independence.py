"""Ranking must not depend on where a vault lives or the order its files were written.

Exact score ties are common: the hash embedder ignores punctuation and FTS
scores identical text the same. Ties used to fall back to chunk id, which is
insertion order and follows directory order on disk, so the same corpus at
another path could rank tied hits differently. Ties now break on the relative
path (and sequence), which is the same wherever the vault sits.
"""

from __future__ import annotations

import shutil
from contextlib import ExitStack
from pathlib import Path

import pytest

from app.config import settings
from app.models import KbSource, User
from app.services.kb import eval_harness as h
from app.services.kb.scanner import scan_and_ingest
from app.services.kb.search import run_pipeline

NOTES = {
    "ml/gradient-descent.md": "# Gradient descent\n\nGradient descent updates the weights.\n",
    "ml/gradient-descent-copy.md": "# Gradient descent copy\n\nGradient descent updates the weights!\n",
    "ml/backprop.md": "# Backprop\n\nBackprop computes gradients for the weights.\n",
    "db/index.md": "# Indexes\n\nA database index speeds up lookups.\n",
}
QUERIES = ["gradient descent weights", "gradient", "database index", "weights"]
MODES = ["hybrid", "keyword", "semantic"]


@pytest.fixture
def hermetic(monkeypatch):
    monkeypatch.setattr(settings, "EMBEDDINGS_BACKEND", "hash")
    monkeypatch.setattr(settings, "KB_RERANK_ENABLED", False)


def _vault(db, root: Path, order: list[str], name: str) -> int:
    """Write the notes in ``order`` under ``root``, scan them, return the user id."""
    user = User(name=name, username=name, email=f"{name}@test.com", role="student")
    db.add(user)
    db.commit()
    for rel in order:
        target = root / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(NOTES[rel])
    src = KbSource(user_id=user.id, name="notes", source_type="vault_folder",
                   root_path=str(root), enabled=True)
    db.add(src)
    db.commit()
    scan_and_ingest(db, src.id)
    return user.id


def _rankings(db, uid: int) -> dict:
    return {
        (mode, q): [h_["source_path"] for h_ in run_pipeline(db, uid, q, mode=mode, limit=10)["items"]]
        for mode in MODES
        for q in QUERIES
    }


def test_ranking_is_the_same_at_another_path_and_creation_order(db_session, tmp_path, hermetic):
    order = list(NOTES)
    uid_a = _vault(db_session, tmp_path / "checkout-a" / "vault", order, "a")
    uid_b = _vault(db_session, tmp_path / "b" / "elsewhere" / "vault", list(reversed(order)), "b")

    assert _rankings(db_session, uid_a) == _rankings(db_session, uid_b)


def test_chunk_ids_follow_relative_path_order_not_directory_order(db_session, tmp_path, hermetic):
    # Chunk ids are insertion order. The scan must insert in relative-path
    # order, so a vault written in reverse (readdir order differs) gets the
    # same chunk ids in the same order as one written sorted.
    order = list(NOTES)
    uid = _vault(db_session, tmp_path / "reversed" / "vault", list(reversed(order)), "rev")

    from app.models import KbChunk, KbDocument

    rows = (
        db_session.query(KbDocument.path_rel)
        .join(KbChunk, KbChunk.document_id == KbDocument.id)
        .filter(KbDocument.user_id == uid)
        .order_by(KbChunk.id)
        .all()
    )
    paths = [p for (p,) in rows]
    assert paths == sorted(paths)


def _copy_corpus(src: Path, dest: Path, reverse: bool) -> Path:
    """Copy the eval corpus, writing its files in sorted (or reversed) order."""
    dest.mkdir(parents=True)
    for name in ("MANIFEST.json", "queries_v1.json", "build_corpus.py"):
        if (src / name).exists():
            shutil.copy2(src / name, dest / name)
    files = sorted(p for p in (src / "vault").rglob("*") if p.is_file())
    for path in reversed(files) if reverse else files:
        target = dest / "vault" / path.relative_to(src / "vault")
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(path, target)
    return dest


def _eval_rankings(corpus: Path, workdir: Path) -> dict:
    ds = h.load_corpus_queries(corpus)
    with ExitStack() as stack:
        stack.enter_context(h._settings_override({"KB_JOBS_SYNC": True}))
        db, _engine, uid, _docs = h._build_index(workdir, corpus, ds["concepts"], "xpath", {}, stack)
        runners = {mode: h._searcher_runner(mode) for mode in ("keyword", "semantic")}
        runners["hybrid"] = h._pipeline_runner("hybrid")
        out = {}
        for mode, run in runners.items():
            for i, q in enumerate(ds["queries"]):
                out[(mode, i)] = [it["source_path"] for it in run(db, uid, q["query"])[:10]]
        db.close()
    return out


def test_eval_corpus_gives_the_same_per_query_results_at_two_paths(tmp_path, hermetic):
    corpus_a = _copy_corpus(h.CORPUS_DIR, tmp_path / "checkout-a" / "corpus", reverse=False)
    corpus_b = _copy_corpus(h.CORPUS_DIR, tmp_path / "other" / "place" / "corpus", reverse=True)

    a = _eval_rankings(corpus_a, tmp_path / "work-a")
    b = _eval_rankings(corpus_b, tmp_path / "work-b")

    differing = sorted(k for k in a if a[k] != b[k])
    assert differing == [], f"{len(differing)} per-query rankings differ across paths, first: {differing[:3]}"
