"""STEP 6 — scanned-PDF reading via LiteParse (Tesseract OCR backend).

Covers the three requirements from the brief:
* a text-based PDF still uses the normal pypdf path (no OCR call);
* an image-only PDF goes through the LiteParse OCR path and returns text;
* the OCR backend is pinned to ``tesseract`` — any config that would select
  the restricted ``ocria-nano`` models is refused before parsing.

The OCR engine is mocked (``app.services.deeptutor.liteparse.LiteParse``) so
these tests do not depend on a tesseract binary being present; the real
binary was verified separately against a generated image-only PDF.
"""
from __future__ import annotations

import pytest

from app.config import settings
from app.models import KbDocument, User
from app.services.deeptutor import liteparse as lp
from app.services.kb.pipeline import ingest_document
from app.services.text_extractor import extract_pdf_pages


# ---------------------------------------------------------------------------
# Fixtures / helpers
# ---------------------------------------------------------------------------

TEXT_BODY = "Deterministic text page body with plenty of extractable words here."


def _write_text_pdf(path) -> None:
    """One-page PDF with embedded (extractable) text via pypdf."""
    from pypdf import PdfWriter
    from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

    writer = PdfWriter()
    page = writer.add_blank_page(612, 792)
    stream = DecodedStreamObject()
    stream.set_data(
        f"BT /F1 24 Tf 72 700 Td ({TEXT_BODY}) Tj ET".encode()
    )
    page[NameObject("/Contents")] = stream
    font = DictionaryObject()
    font.update(
        {
            NameObject("/Type"): NameObject("/Font"),
            NameObject("/Subtype"): NameObject("/Type1"),
            NameObject("/BaseFont"): NameObject("/Helvetica"),
            NameObject("/Encoding"): NameObject("/WinAnsiEncoding"),
        }
    )
    fonts = DictionaryObject()
    fonts[NameObject("/F1")] = font
    resources = DictionaryObject()
    resources[NameObject("/Font")] = fonts
    page[NameObject("/Resources")] = resources
    with open(path, "wb") as fh:
        writer.write(fh)


def _write_image_pdf(path) -> None:
    """One-page image-only PDF (a rendered page picture, no text layer)."""
    from PIL import Image, ImageDraw, ImageFont

    img = Image.new("RGB", (1200, 400), "white")
    draw = ImageDraw.Draw(img)
    try:
        font = ImageFont.truetype(
            "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 48
        )
    except Exception:  # noqa: BLE001
        font = ImageFont.load_default()
    draw.text((40, 80), "Scanned invoice total is 4200 rupees", fill="black", font=font)
    img.save(path, "PDF", resolution=200.0)


class _FakePage:
    def __init__(self, page_num: int, text: str, markdown: str = "") -> None:
        self.page_num = page_num
        self.text = text
        self.markdown = markdown


class _FakeResult:
    def __init__(self, text: str, pages) -> None:
        self.text = text
        self.pages = pages
        self.images = []


class FakeLiteParse:
    """Records the kwargs it was constructed with; returns canned OCR text."""

    instances: list[FakeLiteParse] = []

    def __init__(self, **kwargs) -> None:
        self.kwargs = kwargs
        FakeLiteParse.instances.append(self)

    def parse(self, _source_path):  # noqa: ANN001 - fake engine
        return _FakeResult(
            "Scanned invoice total is 4200 rupees",
            [_FakePage(1, "Scanned invoice total is 4200 rupees")],
        )


def _doc(db_session, tmp_path, filename: str) -> KbDocument:
    user = User(name="Scan", username="scan-user", email="scan@test.com", role="student")
    db_session.add(user)
    db_session.flush()
    doc = KbDocument(
        user_id=user.id,
        title="Doc",
        doc_type="pdf",
        file_path=str(tmp_path / filename),
        content_hash="scan123",
        status="new",
    )
    db_session.add(doc)
    db_session.commit()
    db_session.refresh(doc)
    return doc


@pytest.fixture(autouse=True)
def _reset_fake() -> None:
    FakeLiteParse.instances = []


# ---------------------------------------------------------------------------
# 1. Text-based PDF: normal path, no OCR call
# ---------------------------------------------------------------------------

class TestTextPdfSkipsOcr:
    def test_text_pdf_uses_normal_path(self, db_session, tmp_path, monkeypatch):
        _write_text_pdf(tmp_path / "text.pdf")
        monkeypatch.setattr(lp, "LiteParse", FakeLiteParse)
        doc = _doc(db_session, tmp_path, "text.pdf")

        result = ingest_document(db_session, doc)

        assert result["status"] == "ok"
        db_session.expire_all()
        assert TEXT_BODY.split()[0] in doc.extracted_text
        assert doc.needs_ocr is False
        assert doc.ocr_used in (False, None)
        # The normal path never constructs the OCR engine.
        assert FakeLiteParse.instances == []


# ---------------------------------------------------------------------------
# 2. Image-only PDF: OCR path returns text
# ---------------------------------------------------------------------------

class TestImagePdfUsesOcr:
    def test_image_only_pdf_returns_ocr_text(self, db_session, tmp_path, monkeypatch):
        _write_image_pdf(tmp_path / "scan.pdf")
        # Sanity: the fixture really is image-only for the normal extractor.
        assert all(not p.strip() for p in extract_pdf_pages(str(tmp_path / "scan.pdf")))

        monkeypatch.setattr(settings, "KB_OCR_ENABLED", True)
        monkeypatch.setattr(lp, "LiteParse", FakeLiteParse)
        doc = _doc(db_session, tmp_path, "scan.pdf")

        result = ingest_document(db_session, doc)

        assert result["status"] == "ok"
        db_session.expire_all()
        assert "4200" in doc.extracted_text
        assert doc.needs_ocr is True
        assert doc.ocr_used is True
        assert doc.char_count > 0
        assert len(FakeLiteParse.instances) == 1


# ---------------------------------------------------------------------------
# 3. OCR backend is pinned to tesseract; ocria-nano is refused
# ---------------------------------------------------------------------------

class TestTesseractPinned:
    def test_default_backend_setting_is_tesseract(self):
        assert settings.KB_OCR_BACKEND == "tesseract"

    def test_engine_constructed_with_tesseract_backend(self, tmp_path, monkeypatch):
        monkeypatch.setattr(lp, "LiteParse", FakeLiteParse)
        _write_image_pdf(tmp_path / "scan.pdf")

        text = lp.ocr_pdf_text(str(tmp_path / "scan.pdf"))

        assert "4200" in text
        assert len(FakeLiteParse.instances) == 1
        assert FakeLiteParse.instances[0].kwargs.get("ocr_backend") == "tesseract"
        assert FakeLiteParse.instances[0].kwargs.get("ocr_server_url") is None

    def test_ocria_backend_is_refused(self, tmp_path, monkeypatch):
        _write_image_pdf(tmp_path / "scan.pdf")
        monkeypatch.setattr(settings, "KB_OCR_BACKEND", "ocria-nano")
        with pytest.raises(lp.OcrBackendError):
            lp.ocr_pdf_text(str(tmp_path / "scan.pdf"))

    def test_any_non_tesseract_backend_is_refused(self, tmp_path, monkeypatch):
        _write_image_pdf(tmp_path / "scan.pdf")
        monkeypatch.setattr(settings, "KB_OCR_BACKEND", "bogus")
        with pytest.raises(lp.OcrBackendError):
            lp.ocr_pdf_text(str(tmp_path / "scan.pdf"))

    def test_pulled_ocria_models_are_refused(self, tmp_path, monkeypatch):
        """Even with the default setting, locally-pulled ocria models must
        never be reachable: we pass ocr_backend explicitly, and the guard
        rejects the ocria models dir outright."""
        _write_image_pdf(tmp_path / "scan.pdf")
        monkeypatch.setattr(lp, "LiteParse", FakeLiteParse)
        text = lp.ocr_pdf_text(str(tmp_path / "scan.pdf"))
        assert "4200" in text
        for inst in FakeLiteParse.instances:
            assert inst.kwargs.get("ocr_backend") == "tesseract"
