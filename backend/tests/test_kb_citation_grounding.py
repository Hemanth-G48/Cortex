"""Citation grounding: six answer categories, five wordings each (citefix, cortex-96 section 4a).

rag.generate_grounded and tutor.tutor_chat run with the model stubbed. A ``[source: ...]``
or ``[n]`` marker must name a retrieved block, and the sentence it follows must be
supported by that block. An answer with no such citation is not grounded, and neither
is an answer whose cited block does not support its sentence. Conflicting sources are
not flagged yet (deferred, see CITE_FIX_IMPLEMENTATION.md).
"""
from __future__ import annotations

import pytest

from app.models import User
from app.services import ai_client
from app.services.kb import rag, tutor

BIO = "Chlorophyll absorbs sunlight to make glucose in plants."
FW = "A stateful firewall tracks connections."
MITO = "Mitochondria produce ATP through cellular respiration."
BIO_B = "Plants do not make glucose; chlorophyll only reflects light."
QUERY = "How do plants make glucose?"


def _block(n: int, path: str, content: str) -> dict:
    return {
        "chunk_id": n, "document_id": n, "seq": 0, "title": path,
        "source_path": path, "heading_path": "", "doc_type": "md",
        "char_start": 0, "char_end": len(content), "content": content,
        "snippet": content[:60], "score": 1.0,
    }


ITEMS = [_block(1, "bio.md", BIO), _block(2, "fw.md", FW), _block(3, "mito.md", MITO)]
CONFLICT_ITEMS = [_block(1, "bio-a.md", BIO), _block(2, "bio-b.md", BIO_B)]

WORDINGS = {
    "valid": [
        "Chlorophyll absorbs sunlight to make glucose in plants. [source: bio.md]",
        "Plants use chlorophyll to absorb sunlight and make glucose. [source: bio.md]",
        "Glucose is made in plants when chlorophyll absorbs sunlight [source: bio.md].",
        "In plants, sunlight absorbed by chlorophyll is turned into glucose [source: bio.md]",
        "Chlorophyll in plants absorbs sunlight, which makes glucose. [source: bio.md]",
    ],
    "fabricated": [
        "Chlorophyll absorbs sunlight to make glucose in plants. [source: ghost.md]",
        "Plants use chlorophyll to absorb sunlight and make glucose. [source: made-up.md]",
        "Glucose is made in plants when chlorophyll absorbs sunlight [source: missing.md].",
        "In plants, sunlight absorbed by chlorophyll is turned into glucose [source: nope.md]",
        "Chlorophyll in plants absorbs sunlight, which makes glucose. [source: fake-notes.md]",
    ],
    "missing": [
        "Chlorophyll absorbs sunlight to make glucose in plants.",
        "Plants use chlorophyll to absorb sunlight and make glucose.",
        "Glucose is made in plants when chlorophyll absorbs sunlight.",
        "In plants, sunlight absorbed by chlorophyll is turned into glucose",
        "Chlorophyll in plants absorbs sunlight, which makes glucose.",
    ],
    "conflicting": [
        "Chlorophyll absorbs sunlight to make glucose in plants [source: bio-a.md]. "
        "Plants do not make glucose; chlorophyll only reflects light [source: bio-b.md].",
        "Plants make glucose from sunlight [source: bio-a.md]. Plants do not make glucose [source: bio-b.md].",
        "Chlorophyll absorbs sunlight to make glucose [source: bio-a.md]. Chlorophyll only reflects light [source: bio-b.md].",
        "Glucose is made in plants [source: bio-a.md] but plants do not make glucose [source: bio-b.md].",
        "Sunlight makes glucose in plants [source: bio-a.md]; chlorophyll only reflects light [source: bio-b.md].",
    ],
    "irrelevant": [
        "Chlorophyll absorbs sunlight to make glucose in plants. [source: fw.md]",
        "Plants make glucose using sunlight and chlorophyll [source: fw.md]",
        "Glucose is made in plants when chlorophyll absorbs sunlight [source: fw.md].",
        "In plants, sunlight absorbed by chlorophyll is turned into glucose [source: mito.md]",
        "Chlorophyll in plants absorbs sunlight, which makes glucose. [source: mito.md]",
    ],
}

# Expected grounded decision per category. Conflicting answers cite both blocks and each
# claim is supported by its own block, so they are grounded; the conflict itself is not flagged.
EXPECT_GROUNDED = {
    "valid": True,
    "fabricated": False,
    "missing": False,
    "conflicting": True,
    "irrelevant": False,
}

CASES = [
    pytest.param(cat, text, id=f"{cat}-{i}")
    for cat, texts in WORDINGS.items() for i, text in enumerate(texts, start=1)
] + [pytest.param("empty", None, id="empty")]


@pytest.fixture
def stub_rag_model(monkeypatch):
    """Budget open; returns a setter that fixes the model answer and gives back the prompt list."""
    monkeypatch.setattr(rag, "budget_allows", lambda db, uid: True)
    monkeypatch.setattr(rag, "record_generation", lambda *a, **k: None)
    calls: list[str] = []

    def use(text):
        def fake(prompt, *a, **k):
            calls.append(prompt)
            return text

        monkeypatch.setattr(ai_client, "generate", fake)
        return calls

    return use


@pytest.mark.parametrize("cat,text", CASES)
def test_rag_generate_grounded(cat, text, stub_rag_model):
    if cat == "empty":
        calls = stub_rag_model("unused")
        result = rag.generate_grounded(None, 1, QUERY, [])
        assert result["grounded"] is False
        assert calls == [], "empty retrieval must not call the model"
        return
    items = CONFLICT_ITEMS if cat == "conflicting" else ITEMS
    stub_rag_model(text)
    result = rag.generate_grounded(None, 1, QUERY, items)
    assert result["grounded"] is EXPECT_GROUNDED[cat], (
        f"{cat}: score {result['faithfulness_score']} for {text!r}"
    )


def test_deterministic_fallback_stays_grounded(monkeypatch):
    """The fallback quotes the notes line by line, so it is grounded with no model."""
    monkeypatch.setattr(rag, "budget_allows", lambda db, uid: False)
    result = rag.generate_grounded(None, 1, QUERY, ITEMS)
    assert result["ai_used"] is False
    assert result["grounded"] is True


@pytest.fixture
def tutor_user(db_session) -> int:
    user = User(name="citefix", username="citefix-user", email="citefix@test.com", role="student")
    db_session.add(user)
    db_session.commit()
    return user.id


@pytest.fixture
def tutor_stub(monkeypatch):
    """Retrieval returns the given blocks and the model returns the given text; returns the prompt list."""
    monkeypatch.setattr(ai_client, "ai_available", lambda: True)
    monkeypatch.setattr(tutor, "budget_allows", lambda db, uid: True)
    calls: list[str] = []

    def use(items, text):
        monkeypatch.setattr(
            tutor, "retrieve_chunks",
            lambda db, uid, q, **kw: tutor.RetrievedChunks(items),
        )

        def fake(prompt, *a, **k):
            calls.append(prompt)
            return text

        monkeypatch.setattr(ai_client, "generate", fake)
        return calls

    return use


@pytest.mark.parametrize("cat,text", CASES)
def test_tutor_chat_cited(cat, text, db_session, tutor_user, tutor_stub):
    if cat == "empty":
        calls = tutor_stub([], "unused")
        out = tutor.tutor_chat(db_session, tutor_user, QUERY)
        assert not out.get("cited"), "the empty-retrieval reply carries no citation"
        assert calls == [], "empty retrieval must not call the model"
        return
    items = CONFLICT_ITEMS if cat == "conflicting" else ITEMS
    tutor_stub(items, text)
    out = tutor.tutor_chat(db_session, tutor_user, QUERY)
    assert out["cited"] is EXPECT_GROUNDED[cat], f"{cat}: {text!r} -> cited={out['cited']}"
