"""Background indexing has its own generation cap and never spends the interactive cap.

Index-time model calls (concepts, tags, metadata enrichment) record ``index_*`` kinds and
count against ``KB_BACKGROUND_GEN_LIMIT``. Interactive kinds count against
``KB_DAILY_GEN_LIMIT``. When the background cap is hit, indexing uses its deterministic
fallback and logs it; it does not raise.
"""

from __future__ import annotations

import logging
from contextlib import ExitStack
from pathlib import Path

import pytest

from app.config import settings
from app.models import KbSource
from app.services.kb import concepts, eval_harness, tagger
from app.services.kb.budget import (
    background_budget,
    generation_budget,
    record_model_answer,
)
from app.services.kb.reindex import mark_dirty, reindex_documents

CORPUS = Path(__file__).parent / "fixtures" / "kb_eval_corpus"


@pytest.fixture
def interactive_limit(monkeypatch):
    monkeypatch.setattr(settings, "KB_DAILY_GEN_LIMIT", 20)
    return 20


@pytest.fixture
def uid(client, db_session):
    from app.services.security import decode_bearer_token

    resp = client.post(
        "/api/auth/signup",
        json={"name": "Bg", "username": "bg-user", "email": "bg@test.com",
              "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    return decode_bearer_token(resp.json()["token"])["user_id"]


def test_background_rows_do_not_count_toward_interactive_cap(db_session, uid, interactive_limit):
    for _ in range(5):
        record_model_answer(db_session, uid, "concepts", background=True)
    db_session.commit()

    assert generation_budget(db_session, uid) == {"today": 0, "limit": 20, "remaining": 20}
    assert background_budget(db_session, uid)["today"] == 5


def test_interactive_calls_still_count(db_session, uid, interactive_limit):
    record_model_answer(db_session, uid, "tags")
    db_session.commit()

    assert generation_budget(db_session, uid)["today"] == 1
    assert generation_budget(db_session, uid)["remaining"] == interactive_limit - 1


def test_background_cap_is_separate_from_interactive_cap(db_session, uid, monkeypatch):
    monkeypatch.setattr(settings, "KB_BACKGROUND_GEN_LIMIT", 2)
    for _ in range(2):
        record_model_answer(db_session, uid, "tags", background=True)
    db_session.commit()

    from app.services.kb.budget import background_allows, budget_allows

    assert background_allows(db_session, uid) is False
    assert budget_allows(db_session, uid) is True


def test_concept_extraction_falls_back_and_logs_when_background_cap_hit(
    db_session, uid, monkeypatch, caplog
):
    from app.models import KbDocument

    monkeypatch.setattr(settings, "AI_ENABLED", True)
    monkeypatch.setattr(settings, "KB_BACKGROUND_GEN_LIMIT", 0)
    monkeypatch.setattr(concepts, "ai_available", lambda: True)

    def must_not_call(*a, **k):
        raise AssertionError("model called after background cap was hit")

    monkeypatch.setattr(concepts, "generate_json", must_not_call)
    text = "Photosynthesis converts light into chemical energy in plants."
    doc = KbDocument(user_id=uid, title="Plants", doc_type="md", extracted_text=text,
                     content_hash="bg-h1", status="ready", char_count=len(text))
    db_session.add(doc)
    db_session.commit()

    with caplog.at_level(logging.INFO, logger="app.services.kb.budget"):
        result = concepts.extract_concepts(db_session, doc)

    assert isinstance(result, list)  # deterministic fallback, no exception
    assert any("background generation cap" in r.getMessage() for r in caplog.records)
    assert background_budget(db_session, uid)["today"] == 0


def _mock_models(monkeypatch):
    calls = {"n": 0}

    def concept_answer(*a, **k):
        calls["n"] += 1
        return [{"concept": "Topic Alpha", "definition": "d", "aliases": []}]

    def tag_answer(*a, **k):
        calls["n"] += 1
        return ["alpha", "beta"]

    monkeypatch.setattr(settings, "AI_ENABLED", True)
    monkeypatch.setattr(concepts, "ai_available", lambda: True)
    monkeypatch.setattr(concepts, "generate_json", concept_answer)
    monkeypatch.setattr(tagger, "ai_available", lambda: True)
    monkeypatch.setattr(tagger, "generate_json", tag_answer)
    return calls


def _index_fixture(stack, tmp_path):
    """Ingest the 74-note eval corpus (production scan path), return (db, uid, source_id)."""
    db, engine, uid, _ids = eval_harness._build_index(tmp_path, CORPUS, [], "corpus", {}, stack)
    stack.callback(engine.dispose)
    stack.callback(db.close)
    src = db.query(KbSource).filter(KbSource.user_id == uid).first()
    return db, uid, src.id


def test_reindex_of_fixture_leaves_interactive_remaining_unchanged(tmp_path, monkeypatch):
    _mock_models(monkeypatch)
    with ExitStack() as stack:
        db, uid, source_id = _index_fixture(stack, tmp_path)
        interactive_before = generation_budget(db, uid)["remaining"]

        mark_dirty(db, uid, source_id=source_id)
        db.commit()
        result = reindex_documents(db, uid, source_id=source_id)
        db.commit()

        assert generation_budget(db, uid)["remaining"] == interactive_before
        assert background_budget(db, uid)["today"] > 0
        assert result["dirty_remaining"] == 0


def test_background_cap_stops_enrichment_but_reindex_completes(tmp_path, monkeypatch, caplog):
    calls = _mock_models(monkeypatch)
    monkeypatch.setattr(settings, "KB_BACKGROUND_GEN_LIMIT", 3)
    with ExitStack() as stack:
        db, uid, source_id = _index_fixture(stack, tmp_path)
        calls["n"] = 0
        interactive_before = generation_budget(db, uid)["remaining"]

        mark_dirty(db, uid, source_id=source_id)
        db.commit()
        with caplog.at_level(logging.INFO, logger="app.services.kb.budget"):
            result = reindex_documents(db, uid, source_id=source_id)
        db.commit()

        assert result["dirty_remaining"] == 0  # reindex completed
        assert result["documents"] > 0
        assert calls["n"] == 3  # model called only while the background cap allowed it
        assert background_budget(db, uid)["today"] == 3
        assert generation_budget(db, uid)["remaining"] == interactive_before
        assert any("background generation cap" in r.getMessage() for r in caplog.records)
