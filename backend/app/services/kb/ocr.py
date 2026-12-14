"""OCR for scanned/image-only documents (Idea 6 / STEP 6).

Scanned pages are read with LiteParse (``app.services.deeptutor.liteparse``),
which renders image-only pages itself and runs its built-in Tesseract —
no Poppler/pytesseract/pdf2image chain. The OCR backend is pinned to
``tesseract`` in config (``KB_OCR_BACKEND``); the ocria-nano models are
never downloaded or used.

Fully import-guarded — when ``KB_OCR_ENABLED=false`` or liteparse is
missing, everything degrades to a warning and never crashes a scan.
"""

from __future__ import annotations

import logging

from app.config import settings

logger = logging.getLogger(__name__)

# A page that yields less than this many chars is treated as image-only.
LOW_TEXT_CHARS = 50


class OcrUnavailableError(RuntimeError):
    """Raised when OCR cannot run (disabled, missing deps, missing binary)."""


def ocr_available() -> bool:
    """True only when OCR is enabled AND liteparse is importable."""
    if not settings.KB_OCR_ENABLED:
        return False
    from app.services.deeptutor import liteparse as _lp

    return _lp.liteparse_available()


def needs_ocr(page_texts: list[str]) -> bool:
    """Flag a PDF when any page yields < ~50 chars (phrase 53)."""
    if not page_texts:
        return False
    return any(len((t or "").strip()) < LOW_TEXT_CHARS for t in page_texts)


def ocr_pdf(path: str) -> str:
    """OCR a scanned PDF via LiteParse (Tesseract). Returns merged text.

    Only pages with no extractable text reach here — the caller checks
    ``needs_ocr`` first. Raises :class:`OcrUnavailableError` when the
    engine is unavailable; a non-tesseract backend raises
    ``OcrBackendError`` from the liteparse adapter (a hard refusal, which
    the pipeline turns into a readable document failure).
    """
    from app.services.deeptutor import liteparse as _lp

    if not ocr_available():
        raise OcrUnavailableError("OCR is not available")

    try:
        return _lp.ocr_pdf_text(path)
    except _lp.OcrBackendError:
        raise
    except _lp.OcrUnavailableError as exc:
        logger.warning("OCR failed for %s: %s", path, exc)
        raise OcrUnavailableError("OCR failed") from exc
