"""W7-2: per-stage retrieval timers in ``search.py``.

Behaviour under test: ``KbSearcher.search`` records wall time per stage
(fts, embed, vector, fusion, context, rerank) inside ``record_stages()``, and
the result is identical with or without the timers. No existing test covers
stage timing; the searcher is covered by test_kb_fts.py,
test_kb_semantic_search.py and test_kb_embedding_space.py.
"""
from __future__ import annotations

import pytest

from app.config import settings
from app.models import KbSource, User
from app.services.kb import search
from app.services.kb.embedder import embed_dirty_batch
from app.services.kb.scanner import scan_and_ingest
from app.services.kb.search import KbSearcher


def _seed(db, tmp_path) -> int:
    user = User(name="stage", username="stage-user", email="stage@test.com", role="student")
    db.add(user)
    db.commit()
    db.refresh(user)
    src = KbSource(
        user_id=user.id, name="vault", source_type="vault_folder",
        root_path=str(tmp_path), enabled=True,
    )
    db.add(src)
    db.commit()
    (tmp_path / "ml.md").write_text(
        "# Machine learning\n\nGradient descent updates weights step by step.\n"
    )
    (tmp_path / "bio.md").write_text("# Biology\n\nCells divide by mitosis.\n")
    scan_and_ingest(db, src.id)
    embed_dirty_batch(db, user.id)
    return user.id


def test_stage_timings_recorded(db_session, tmp_path):
    uid = _seed(db_session, tmp_path)

    with search.record_stages() as stages:
        timed = KbSearcher(db_session, uid).search("gradient descent", mode="hybrid")

    assert timed["items"], "seed corpus should answer the query"
    assert {"fts", "embed", "vector", "fusion", "context"} <= set(stages)
    assert all(ms >= 0.0 for ms in stages.values())
    # Rerank is off in test settings, so its stage must not be recorded.
    assert "rerank" not in stages

    plain = KbSearcher(db_session, uid).search("gradient descent", mode="hybrid")
    assert [i["chunk_id"] for i in plain["items"]] == [i["chunk_id"] for i in timed["items"]]


def test_rerank_stage_recorded_when_it_runs(db_session, tmp_path, monkeypatch):
    uid = _seed(db_session, tmp_path)
    monkeypatch.setattr(settings, "KB_RERANK_ENABLED", True)
    monkeypatch.setattr(search, "_score_pairs", lambda q, texts: [0.0] * len(texts))

    with search.record_stages() as stages:
        KbSearcher(db_session, uid).search("gradient descent", mode="hybrid")

    assert "rerank" in stages


@pytest.mark.parametrize("mode", ["keyword", "semantic"])
def test_single_retriever_modes_record_their_stage(db_session, tmp_path, mode):
    uid = _seed(db_session, tmp_path)

    with search.record_stages() as stages:
        KbSearcher(db_session, uid).search("gradient descent", mode=mode)

    expected = {"fts"} if mode == "keyword" else {"embed", "vector"}
    assert expected <= set(stages)
    assert "rerank" not in stages
