"""Phase 5 round 4 (blocker 1): a citation must answer the question, not only be true of its block.

Irrelevant citation = the answer's claim is supported by the cited block, but the block does not address the
question (round-3 verifier probe: "The fuel tank holds 50 litres [source: notes/cars.md]" for "When does the
workshop start?"). The support gate alone accepts it. The question-relevance floor in grounding.supported
rejects it when a question is passed in. Hash-embedder variants run everywhere; fastembed variants skip when
the local model cannot load offline. Every model call is mocked.
"""
from __future__ import annotations

import pytest

from app.config import settings
from app.services import ai_client
from app.services.kb import embedding_space as spaces
from app.services.kb import grounding, rag, tutor

Q_WORKSHOP = "When does the workshop start?"
WORKSHOP = {
    "chunk_id": 501, "document_id": 601, "source_path": "notes/workshop-c.md", "title": "notes/workshop-c.md",
    "heading_path": "", "doc_type": "md", "content": "The workshop starts at 10:00 in room B2.",
    "snippet": "The workshop starts at 10:00 in room B2.", "char_start": 0, "char_end": 40, "score": 0.9,
}
CARS = {
    "chunk_id": 502, "document_id": 602, "source_path": "notes/cars.md", "title": "notes/cars.md",
    "heading_path": "", "doc_type": "md", "content": "The sedan fuel tank holds 50 litres.",
    "snippet": "The sedan fuel tank holds 50 litres.", "char_start": 0, "char_end": 35, "score": 0.9,
}
FEE = {
    "chunk_id": 503, "document_id": 603, "source_path": "notes/workshop-fees.md", "title": "notes/workshop-fees.md",
    "heading_path": "", "doc_type": "md", "content": "The workshop fee is 20 pounds for students.",
    "snippet": "The workshop fee is 20 pounds for students.", "char_start": 0, "char_end": 42, "score": 0.9,
}
EXAM_A = {
    "chunk_id": 504, "document_id": 604, "source_path": "notes/exam-date-a.md", "title": "notes/exam-date-a.md",
    "heading_path": "", "doc_type": "md", "content": "The exam is on 12 March.",
    "snippet": "The exam is on 12 March.", "char_start": 0, "char_end": 24, "score": 0.9,
}
EXAM_B = {
    "chunk_id": 505, "document_id": 605, "source_path": "notes/exam-date-b.md", "title": "notes/exam-date-b.md",
    "heading_path": "", "doc_type": "md", "content": "The exam is on 19 March.",
    "snippet": "The exam is on 19 March.", "char_start": 0, "char_end": 24, "score": 0.9,
}
# Close-domain irrelevant: same topic as the question, a different facet (round-4 probe irr_close_02).
CLOSE_IRRELEVANT = "The workshop fee is 20 pounds for students [source: notes/workshop-fees.md]."
FAR_IRRELEVANT = "The fuel tank holds 50 litres [source: notes/cars.md]."
VALID_WORKSHOP = "The workshop starts at 10:00 in room B2 [source: notes/workshop-c.md]."
EXAM_CONFLICT = (
    "The exam is on 12 March [source: notes/exam-date-a.md], but another note says 19 March "
    "[source: notes/exam-date-b.md]."
)


@pytest.fixture
def user_id(db_session) -> int:
    from app.models import User

    u = User(name="R4 cite user", username="r4-cite-user", email="r4-cite-user@test.com", role="student")
    db_session.add(u)
    db_session.commit()
    return u.id


def _allow(monkeypatch):
    monkeypatch.setattr(rag, "budget_allows", lambda db, uid: True)
    monkeypatch.setattr(rag, "record_generation", lambda *a, **k: None)
    monkeypatch.setattr(tutor, "budget_allows", lambda db, uid: True)
    monkeypatch.setattr(tutor, "record_generation", lambda *a, **k: None)


def _embedder(monkeypatch, name: str) -> None:
    """hash: the token embedder (lexical only, always runs). fastembed: the real local model, or skip."""
    if name == "hash":
        monkeypatch.setattr(settings, "EMBEDDINGS_BACKEND", "hash")
        return
    monkeypatch.setattr(settings, "EMBEDDINGS_BACKEND", "fastembed")
    if spaces.configured().provider != spaces.FASTEMBED_PROVIDER:
        pytest.skip("the local fastembed model is not configured")
    try:
        spaces.embed(spaces.configured(), ["warm up"])
    except spaces.EmbeddingUnavailable as exc:
        pytest.skip(f"fastembed model unavailable offline: {exc}")


def _rag(monkeypatch, question: str, items: list[dict], answer: str) -> dict:
    _allow(monkeypatch)
    monkeypatch.setattr(ai_client, "generate", lambda *a, **k: answer)
    return rag.generate_grounded(None, 1, question, items)


def _tutor(db_session, user_id: int, monkeypatch, question: str, items: list[dict], answer: str) -> dict:
    _allow(monkeypatch)
    monkeypatch.setattr(ai_client, "ai_available", lambda: True)
    monkeypatch.setattr(ai_client, "generate", lambda *a, **k: answer)
    monkeypatch.setattr(tutor, "retrieve_chunks", lambda db, u, q, *a, **k: list(items))
    return tutor.tutor_chat(db_session, user_id, question)


@pytest.mark.xfail(
    strict=True,
    reason="residual: close-domain irrelevant citations score 0.61-0.80 against the question, the same range as valid "
           "answers; QUESTION_SEM_MIN 0.60 keeps them to protect valid keeps. Owner decision pending.",
)
@pytest.mark.parametrize("embedder", ["fastembed"])
def test_p5r4_irrelevant_close_domain_rejected(db_session, user_id, monkeypatch, embedder):
    """Same topic, different facet: the fee is true of its block but does not say when the workshop starts."""
    _embedder(monkeypatch, embedder)
    items = [WORKSHOP, FEE]
    result = _rag(monkeypatch, Q_WORKSHOP, items, CLOSE_IRRELEVANT)
    assert bool(result["grounded"]) is False
    reply = _tutor(db_session, user_id, monkeypatch, Q_WORKSHOP, items, CLOSE_IRRELEVANT)
    assert reply["cited"] is False


@pytest.mark.parametrize("embedder", ["hash", "fastembed"])
def test_p5r4_irrelevant_far_domain_rejected(db_session, user_id, monkeypatch, embedder):
    """Unrelated subject in the same notebook: the fuel-tank claim is true of cars.md, not an answer to the question."""
    _embedder(monkeypatch, embedder)
    items = [WORKSHOP, CARS]
    assert grounding.supported([("The fuel tank holds 50 litres", 2)], items, question=Q_WORKSHOP) == [False]
    result = _rag(monkeypatch, Q_WORKSHOP, items, FAR_IRRELEVANT)
    assert bool(result["grounded"]) is False
    reply = _tutor(db_session, user_id, monkeypatch, Q_WORKSHOP, items, FAR_IRRELEVANT)
    assert reply["cited"] is False


@pytest.mark.parametrize("embedder", ["hash", "fastembed"])
def test_p5r4_valid_still_kept(db_session, user_id, monkeypatch, embedder):
    """An answer that cites the block answering the question is kept on both paths, on both embedders."""
    _embedder(monkeypatch, embedder)
    items = [WORKSHOP, CARS]
    result = _rag(monkeypatch, Q_WORKSHOP, items, VALID_WORKSHOP)
    assert bool(result["grounded"]) is True
    reply = _tutor(db_session, user_id, monkeypatch, Q_WORKSHOP, items, VALID_WORKSHOP)
    assert reply["cited"] is True


@pytest.mark.parametrize("embedder", ["hash", "fastembed"])
def test_p5r4_conflict_flag_unchanged(db_session, user_id, monkeypatch, embedder):
    """Two cited blocks that disagree are still kept and flagged on both paths."""
    _embedder(monkeypatch, embedder)
    items = [EXAM_A, EXAM_B]
    question = "When is the exam?"
    result = _rag(monkeypatch, question, items, EXAM_CONFLICT)
    assert bool(result["grounded"]) is True
    assert [c["blocks"] for c in result["conflicts"]] == [[1, 2]]
    reply = _tutor(db_session, user_id, monkeypatch, question, items, EXAM_CONFLICT)
    assert reply["cited"] is True
    assert [c["blocks"] for c in reply["conflicts"]] == [[1, 2]]
