"""Phase 5 W3-7 / D7: PDF page boundaries are stored at extraction and used for pages.

Boundaries live in ``KbDocument.metadata_json["page_boundaries"]`` as inclusive
``[start, end]`` character spans of each page inside ``extracted_text``. A chunk's
``char_end`` is exclusive. A hit's page is the page of the cited sentence inside its
chunk; no character-count guess is made.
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


def test_resolve_page_is_the_page_holding_an_offset():
    """Boundaries are inclusive; an offset in a gap between pages has no page."""
    bounds = [(0, 49), (50, 99), (100, 149)]
    assert citations.resolve_page("pdf", 0, bounds) == 1
    assert citations.resolve_page("pdf", 49, bounds) == 1
    assert citations.resolve_page("pdf", 149, bounds) == 3
    assert citations.resolve_page("pdf", 150, bounds) is None
    assert citations.resolve_page("md", 10, bounds) is None


def test_chunk_ending_on_the_last_page_resolves_to_it():
    """Chunk ends are exclusive: a chunk that runs to the final character of the last
    page is wholly on that page and must resolve (the off-by-one of 56b4df5)."""
    pages = ["Alpha notes on the first topic.", "Beta notes on the second topic.",
             "Gamma notes on the final topic, ending here."]
    text = "\n".join(pages)
    bounds = pipeline._page_spans(pages)
    start = bounds[2][0]
    chunk = text[start:len(text)]

    assert citations.locate_cited_page("pdf", chunk, start, "final topic", bounds) == 3


def test_chunk_spanning_pages_1_to_3_reports_the_cited_page(
    db_session, user_id, tmp_path, monkeypatch
):
    """One chunk covers pages 1-3. Each search for a page's text reports that page,
    not the page where the chunk starts."""
    doc = _ingest_pdf(db_session, user_id, tmp_path, monkeypatch, PAGES)
    bounds = _boundaries(doc)
    chunks = db_session.query(KbChunk).filter(KbChunk.document_id == doc.id).all()
    assert len(chunks) == 1
    assert chunks[0].char_end - 1 >= bounds[-1][0], "fixture chunk must reach page 3"

    searcher = KbSearcher(db_session, user_id)
    page3 = searcher.search("decision trees", mode="keyword")["items"]
    page1 = searcher.search("gradient descent", mode="keyword")["items"]

    assert page3 and page3[0]["page"] == 3
    assert page1 and page1[0]["page"] == 1


def test_no_query_word_in_chunk_reports_the_opening_page(
    db_session, user_id, tmp_path, monkeypatch
):
    """A semantic-only hit shows the chunk's opening sentence; that is the cited text."""
    doc = _ingest_pdf(db_session, user_id, tmp_path, monkeypatch, PAGES)
    bounds = _boundaries(doc)
    chunk = db_session.query(KbChunk).filter(KbChunk.document_id == doc.id).one()

    assert citations.locate_cited_page("pdf", chunk.content, chunk.char_start, "zebra", bounds) == 1


def test_search_pages_follow_the_cited_sentence_across_a_multi_chunk_pdf(
    db_session, user_id, tmp_path, monkeypatch
):
    """Long pages give several chunks, some crossing a page break. Each hit reports the
    page of the sentence that matches the query, and every chunk that holds such a
    sentence reports its page, including chunks wholly on the last page."""
    long_pages = [
        " ".join(f"Topic{p} sentence {i} explains idea {p}{i}." for i in range(60))
        for p in range(3)
    ]
    doc = _ingest_pdf(db_session, user_id, tmp_path, monkeypatch, long_pages)
    chunks = db_session.query(KbChunk).filter(KbChunk.document_id == doc.id).all()
    assert len(chunks) > 3
    by_id = {c.id: c for c in chunks}
    searcher = KbSearcher(db_session, user_id)

    for topic, expected_page in (("topic1", 2), ("topic2", 3)):
        hits = searcher.search(topic, mode="keyword", limit=200)["items"]
        matching = [h for h in hits if f"{topic.capitalize()} sentence" in by_id[h["chunk_id"]].content]
        assert matching, f"no chunk holds the {topic} sentence"
        for hit in matching:
            assert hit["page"] == expected_page, (topic, hit["char_start"], hit["page"])
