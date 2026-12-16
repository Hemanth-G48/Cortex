"""The RAG and Tutor expansion paths must not embed FTS syntax (same rule as run_pipeline).

``embedding_terms`` turns the expanded query into plain distinct terms for the vector
leg. RAG (``rag.run_pipeline`` -> ``retrieve``) and the Tutor's expansion fallback
(``tutor.retrieve_chunks``) used to pass the expanded string, with ``OR`` and
parentheses, straight to ``KbSearcher.search``, so the hash embedder counted them.
"""

from __future__ import annotations

import pytest

from app.config import settings
from app.models import KbSource, User
from app.services.kb import rag, tutor
from app.services.kb.scanner import scan_and_ingest
from app.services.kb.search import KbSearcher


@pytest.fixture
def ml_vault(db_session, tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "EMBEDDINGS_BACKEND", "hash")
    monkeypatch.setattr(settings, "KB_RERANK_ENABLED", False)
    monkeypatch.setattr(settings, "KB_QUERY_EXPANSION_ENABLED", True)
    (tmp_path / "ml").mkdir()
    (tmp_path / "ml" / "intro.md").write_text(
        "# Intro\n\nMachine learning models learn patterns from data.\n"
    )
    user = User(name="vec", username="vec", email="vec@test.com", role="student")
    db_session.add(user)
    db_session.commit()
    src = KbSource(user_id=user.id, name="notes", source_type="vault_folder",
                   root_path=str(tmp_path), enabled=True)
    db_session.add(src)
    db_session.commit()
    scan_and_ingest(db_session, src.id)
    return user.id


def _capture_semantic(monkeypatch):
    calls: list[str] = []
    real = KbSearcher.semantic

    def spy(self, query, limit=20):
        calls.append(query)
        return real(self, query, limit=limit)

    monkeypatch.setattr(KbSearcher, "semantic", spy)
    return calls


def _has_fts_syntax(text: str) -> bool:
    return " or " in f" {text.lower()} " or any(ch in text for ch in "()\"")


def test_rag_vector_leg_gets_plain_terms_not_fts_syntax(db_session, ml_vault, monkeypatch):
    calls = _capture_semantic(monkeypatch)

    result = rag.run_pipeline(db_session, ml_vault, "ML", generate=False)

    assert "ml/intro.md" in [i["source_path"] for i in result["items"]]
    assert calls, "vector leg did not run"
    assert not any(_has_fts_syntax(c) for c in calls), calls


def test_tutor_expansion_fallback_vector_leg_gets_plain_terms(db_session, ml_vault, monkeypatch):
    # Raw keyword pass misses "ML" and the vector leg is empty, so the Tutor falls
    # back to the expanded query. That fallback must embed plain terms.
    monkeypatch.setattr(KbSearcher, "semantic", lambda self, query, limit=20: [])
    calls: list[str] = []
    real_keyword = KbSearcher.keyword

    def spy_keyword(self, query, limit=20):
        calls.append(query)
        return real_keyword(self, query, limit=limit)

    monkeypatch.setattr(KbSearcher, "keyword", spy_keyword)

    hits = tutor.retrieve_chunks(db_session, ml_vault, "ML")

    assert "ml/intro.md" in [i["source_path"] for i in hits]
    assert len(calls) >= 2, "the expansion fallback did not run"


def test_tutor_fallback_semantic_input_is_plain_terms(db_session, ml_vault, monkeypatch):
    calls = _capture_semantic(monkeypatch)

    tutor.retrieve_chunks(db_session, ml_vault, "ML")

    # Every vector-leg call in the Tutor path must be plain terms.
    assert calls, "vector leg did not run"
    assert not any(_has_fts_syntax(c) for c in calls), calls
