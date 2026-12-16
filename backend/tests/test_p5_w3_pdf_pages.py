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


def _page_for_chunk(chunk: KbChunk, bounds) -> int | None:
    """The page a chunk is cited to: only when the whole chunk lies inside one page span."""
    for n, (s, e) in enumerate(bounds, start=1):
        if s <= chunk.char_start and chunk.char_end <= e:
            return n
    return None


def test_resolve_page_needs_the_whole_chunk_on_one_page():
    """A span that crosses a page boundary has no single page, so none is reported."""
    bounds = [(0, 49), (50, 99), (100, 149)]
    assert citations.resolve_page("pdf", 10, bounds, 40) == 1
    assert citations.resolve_page("pdf", 10, bounds, 120) is None
    assert citations.resolve_page("pdf", 10, bounds) == 1  # start-only callers keep working


def test_chunk_spanning_pages_1_to_3_reports_no_page(db_session, user_id, tmp_path, monkeypatch):
    """One chunk covers pages 1-3. Its start is on page 1, but the cited text may be on
    any of them, so the search hit must not report page 1."""
    doc = _ingest_pdf(db_session, user_id, tmp_path, monkeypatch, PAGES)
    bounds = _boundaries(doc)
    chunks = db_session.query(KbChunk).filter(KbChunk.document_id == doc.id).all()
    assert len(chunks) == 1
    assert chunks[0].char_end >= bounds[-1][0], "fixture chunk must reach page 3"

    items = KbSearcher(db_session, user_id).search("decision trees", mode="keyword")["items"]

    assert items, "keyword search found no chunk"
    assert items[0]["page"] is None


def test_search_pages_follow_chunk_span_across_a_multi_chunk_pdf(
    db_session, user_id, tmp_path, monkeypatch
):
    """Through search, each hit's page is set only when its chunk lies on one page.
    Long pages produce several chunks, some inside a page and some crossing one."""
    long_pages = [
        " ".join(f"Topic{p} sentence {i} explains idea {p}{i}." for i in range(60))
        for p in range(3)
    ]
    doc = _ingest_pdf(db_session, user_id, tmp_path, monkeypatch, long_pages)
    bounds = _boundaries(doc)
    chunks = db_session.query(KbChunk).filter(KbChunk.document_id == doc.id).all()
    assert len(chunks) > 3

    hits = KbSearcher(db_session, user_id).search("sentence", mode="keyword", limit=200)["items"]

    by_id = {c.id: c for c in chunks}
    assert hits
    for hit in hits:
        assert hit["page"] == _page_for_chunk(by_id[hit["chunk_id"]], bounds)
