"""Phase 5 W3-7 / D7: PDF page boundaries are stored at extraction and used for pages.

Boundaries live in ``KbDocument.metadata_json["page_boundaries"]`` as inclusive
``[start, end]`` character spans of each page inside ``extracted_text``. A page is
reported only where a boundary exists; no character-count guess is made.
"""
from __future__ import annotations

import json

import pytest

from app.models import KbChunk, KbDocument, User
from app.services.kb import citations, pipeline
from app.services.kb.search import KbSearcher

PAGES = [
    "Gradient descent updates the parameters step by step.",
    "Regularisation penalises large weights to reduce overfitting.",
    "Decision trees split the data on the most informative feature.",
]


@pytest.fixture
def user_id(db_session) -> int:
    u = User(name="pdf user", username="pdf-user", email="pdf-user@test.com", role="student")
    db_session.add(u)
    db_session.commit()
    return u.id


def _ingest_pdf(db_session, user_id, tmp_path, monkeypatch, pages: list[str]) -> KbDocument:
    pdf = tmp_path / "lecture.pdf"
    pdf.write_bytes(b"%PDF-1.4 stub")
    monkeypatch.setattr(pipeline, "extract_pdf_pages", lambda _path: pages)
    monkeypatch.setattr(pipeline.ocr, "needs_ocr", lambda _pages: False)
    doc = KbDocument(
        user_id=user_id,
        title="Lecture notes",
        doc_type="pdf",
        file_path=str(pdf),
        content_hash="w3-pdf-pages",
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


def _boundaries(doc: KbDocument) -> list[tuple[int, int]]:
    return [tuple(b) for b in json.loads(doc.metadata_json)["page_boundaries"]]


def test_ingest_stores_boundaries_that_slice_each_page(db_session, user_id, tmp_path, monkeypatch):
    """Each stored span is exactly its page's text inside the extracted text."""
    doc = _ingest_pdf(db_session, user_id, tmp_path, monkeypatch, PAGES)

    bounds = _boundaries(doc)
    assert len(bounds) == len(PAGES)
    for (start, end), page in zip(bounds, PAGES):
        assert doc.extracted_text[start:end + 1] == page


def test_boundaries_stay_aligned_when_text_is_stripped(db_session, user_id, tmp_path, monkeypatch):
    """Leading whitespace is stripped from the stored text; the spans still line up."""
    pages = ["   " + PAGES[0], PAGES[1]]
    doc = _ingest_pdf(db_session, user_id, tmp_path, monkeypatch, pages)

    bounds = _boundaries(doc)
    assert doc.extracted_text.startswith("Gradient")
    for (start, end), page in zip(bounds, pages):
        assert doc.extracted_text[start:end + 1] == page.strip()


def test_search_result_reports_the_page_of_its_chunk(db_session, user_id, tmp_path, monkeypatch):
    """A search hit carries the page its chunk starts on, from the stored boundaries."""
    doc = _ingest_pdf(db_session, user_id, tmp_path, monkeypatch, PAGES)
    bounds = _boundaries(doc)

    items = KbSearcher(db_session, user_id).search("regularisation", mode="keyword")["items"]

    assert items, "keyword search found no chunk"
    start = db_session.get(KbChunk, items[0]["chunk_id"]).char_start
    expected = next(n for n, (s, e) in enumerate(bounds, start=1) if s <= start <= e)
    assert items[0]["page"] == expected


def test_chunk_pages_follow_boundaries(db_session, user_id, tmp_path, monkeypatch):
    """Every chunk's page is the page whose span contains its start offset."""
    doc = _ingest_pdf(db_session, user_id, tmp_path, monkeypatch, PAGES)
    bounds = _boundaries(doc)

    chunks = db_session.query(KbChunk).filter(KbChunk.document_id == doc.id).all()
    assert chunks
    for chunk in chunks:
        page = citations.resolve_page("pdf", chunk.char_start, bounds)
        expected = next(n for n, (s, e) in enumerate(bounds, start=1) if s <= chunk.char_start <= e)
        assert page == expected
