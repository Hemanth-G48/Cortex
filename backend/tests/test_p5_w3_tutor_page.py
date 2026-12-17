"""Phase 5 W3-7 (verification 00): a Tutor citation's page is the page of the ANSWER
sentence that carries its ``[source: n]`` marker, located inside that block's text.

The question-matched search page is not used for a Tutor citation. If the sentence
cannot be located in the block, the citation shows no page rather than a guess.
"""
from __future__ import annotations

import json
import re

import pytest

from app.models import KbDocument, User
from app.services import ai_client
from app.services.kb import citations, pipeline, tutor

PAGES = [
    "Gradient descent updates the parameters step by step.",
    "Regularisation penalises large weights to reduce overfitting.",
    "Decision trees split the data on the most informative feature.",
]
QUESTION = "What does gradient descent do?"  # matches page 1 only
CITED = "Regularisation penalises large weights to reduce overfitting."  # page 2
USERNAME = "pdf-tutor"


@pytest.fixture(autouse=True)
def _tutor_on(monkeypatch):
    monkeypatch.setattr("app.config.settings.AI_ENABLED", True)
    monkeypatch.setattr(tutor, "budget_allows", lambda db, uid: True)
    monkeypatch.setattr(ai_client, "ai_available", lambda: True)


def _ingest_pdf(db_session, user_id, tmp_path, monkeypatch) -> KbDocument:
    pdf = tmp_path / "lecture.pdf"
    pdf.write_bytes(b"%PDF-1.4 stub")
    monkeypatch.setattr(pipeline, "extract_pdf_pages", lambda _path: PAGES)
    monkeypatch.setattr(pipeline.ocr, "needs_ocr", lambda _pages: False)
    doc = KbDocument(
        user_id=user_id,
        title="Lecture notes",
        doc_type="pdf",
        file_path=str(pdf),
        content_hash="w3-tutor-page",
        status="new",
        needs_ocr=False,
    )
    db_session.add(doc)
    db_session.commit()
    result = pipeline.ingest_document(db_session, doc)
    assert result["status"] == "ok", result
    db_session.commit()
    db_session.refresh(doc)
    return doc


def _setup(client, db_session, tmp_path, monkeypatch, reply: str):
    """Sign up, ingest the PDF for that user, and stub the model to return ``reply``.

    The stub cites the first context block by its header label, the way a model does.
    """
    resp = client.post(
        "/api/auth/signup",
        json={"name": "Pdf", "username": USERNAME, "email": "pdf-tutor@test.com",
              "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    token = resp.json()["token"]
    user = db_session.query(User).filter(User.username == USERNAME).one()
    _ingest_pdf(db_session, user.id, tmp_path, monkeypatch)

    def label_of_block_one(prompt: str) -> str:
        return re.search(r"\[1\] \[source: ([^\]]+)\]", prompt).group(1)

    def generate(prompt, *args, **kwargs):
        return reply.replace("LABEL", f"[source: {label_of_block_one(prompt)}]")

    def generate_stream(prompt, *args, **kwargs):
        yield from re.findall(r"\S+\s*", generate(prompt))  # keep the spaces inside a label

    monkeypatch.setattr(ai_client, "generate", generate)
    monkeypatch.setattr(ai_client, "generate_stream", generate_stream)
    return {"Authorization": f"Bearer {token}"}, user


def _events(body: str) -> list[tuple[str, dict]]:
    out = []
    for block in body.split("\n\n"):
        name = data = None
        for line in block.splitlines():
            if line.startswith("event: "):
                name = line[len("event: "):]
            elif line.startswith("data: "):
                data = json.loads(line[len("data: "):])
        if name:
            out.append((name, data))
    return out


def test_precondition_the_question_matches_page_one(client, db_session, tmp_path, monkeypatch):
    """The scenario: the retrieval for the question reports page 1, not the cited page 2."""
    headers, user = _setup(client, db_session, tmp_path, monkeypatch, f"{CITED} LABEL")

    items = tutor.retrieve_chunks(db_session, user.id, QUESTION)

    assert items and items[0]["page"] == 1


def test_sync_citation_page_is_the_answer_sentences_page(client, db_session, tmp_path, monkeypatch):
    headers, _ = _setup(client, db_session, tmp_path, monkeypatch, f"{CITED} LABEL")

    resp = client.post("/api/kb/tutor/chat", json={"message": QUESTION}, headers=headers)

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["cited"] is True
    assert body["sources"][0]["page"] == 2


def test_stream_citation_page_is_the_answer_sentences_page(client, db_session, tmp_path, monkeypatch):
    headers, _ = _setup(client, db_session, tmp_path, monkeypatch, f"{CITED} LABEL")

    resp = client.post("/api/kb/tutor/chat/stream", json={"message": QUESTION}, headers=headers)

    assert resp.status_code == 200, resp.text
    done = [data for name, data in _events(resp.text) if name == "done"]
    assert done, resp.text
    assert done[0]["cited"] is True
    assert done[0]["sources"][0]["page"] == 2


def test_sync_sentence_not_in_the_block_is_not_a_citation(client, db_session, tmp_path, monkeypatch):
    """citefix: a marker on a block that does not support its sentence cites nothing: no source, no page."""
    headers, _ = _setup(
        client, db_session, tmp_path, monkeypatch, "Quantum entanglement links distant particles. LABEL"
    )

    resp = client.post("/api/kb/tutor/chat", json={"message": QUESTION}, headers=headers)

    body = resp.json()
    assert body["cited"] is False
    assert body["sources"] == []


def test_stream_sentence_not_in_the_block_is_not_a_citation(client, db_session, tmp_path, monkeypatch):
    headers, _ = _setup(
        client, db_session, tmp_path, monkeypatch, "Quantum entanglement links distant particles. LABEL"
    )

    resp = client.post("/api/kb/tutor/chat/stream", json={"message": QUESTION}, headers=headers)

    done = [data for name, data in _events(resp.text) if name == "done"]
    assert done and done[0]["cited"] is False and done[0]["sources"] == []


def test_locate_sentence_matches_exact_words_and_ignores_case_and_punctuation():
    block = "Intro text. Regularisation penalises large weights to reduce overfitting. More."
    idx = citations.locate_sentence(block, "regularisation penalises large weights to reduce overfitting")

    assert idx == block.index("Regularisation")


def test_locate_sentence_tolerates_a_paraphrase_sharing_most_words():
    block = "Decision trees split the data on the most informative feature."
    idx = citations.locate_sentence(block, "Decision trees split data on the most informative feature")

    assert idx == 0


def test_locate_sentence_refuses_an_unrelated_sentence():
    block = "Decision trees split the data on the most informative feature."

    assert citations.locate_sentence(block, "Quantum entanglement links distant particles") is None
