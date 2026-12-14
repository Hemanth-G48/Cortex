# Copyright 2025 Data Intelligence Lab, The University of Hong Kong
#
# Licensed under the Apache License, Version 2.0 (the "License"); you may not
# use this file except in compliance with the License. You may obtain a copy
# of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS, WITHOUT
# WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the
# License for the specific language governing permissions and limitations
# under the License.
#
# Source: deeptutor/services/parsing/engines/liteparse/engine.py
# (DeepTutor commit 1961fbe, v1.7.7)
# Modified for Cortex: only the LiteParse call and its options were adapted
# (output_format="text" for ingestion, ocr_backend pinned to "tesseract");
# DeepTutor's Parser protocol, workdir contract and settings slice are not
# copied. See LICENSE/NOTICE in this package.
"""Scanned-PDF OCR via LiteParse — Tesseract backend only.

LiteParse (Apache 2.0) renders image-only PDF pages itself and OCRs them
in-process, so no Poppler/pytesseract/pdf2image chain is needed. Cortex
pins ``ocr_backend="tesseract"`` explicitly, in both config
(``KB_OCR_BACKEND``) and code: LiteParse switches to its ``ocria-nano``
models automatically once they have been pulled, and those models carry
use restrictions that Cortex does not accept — they are never downloaded,
pulled or referenced here. Any non-tesseract backend raises
:class:`OcrBackendError` before a parse starts.
"""

from __future__ import annotations

import importlib.util
import logging
from pathlib import Path
from typing import Any

from app.config import settings

logger = logging.getLogger(__name__)

#: The only OCR backend Cortex will ever run.
TESSERACT_BACKEND = "tesseract"

try:
    from liteparse import LiteParse  # noqa: F401
except Exception:  # noqa: BLE001 — liteparse absent: OCR degrades to unavailable
    LiteParse = None  # type: ignore[assignment,misc]


class OcrBackendError(RuntimeError):
    """Raised when the configured OCR backend is not ``tesseract``.

    This is a hard refusal, not a degradation: selecting the restricted
    ocria-nano models (or any other backend) must never silently proceed.
    """


class OcrUnavailableError(RuntimeError):
    """Raised when LiteParse cannot run (package missing or parse failed)."""


def liteparse_available() -> bool:
    """True when the ``liteparse`` package is importable."""
    if LiteParse is not None:
        return True
    return importlib.util.find_spec("liteparse") is not None


def resolve_ocr_backend() -> str:
    """Return the pinned OCR backend, refusing anything but tesseract."""
    backend = str(getattr(settings, "KB_OCR_BACKEND", "") or "").strip().lower()
    if backend != TESSERACT_BACKEND:
        raise OcrBackendError(
            f"KB_OCR_BACKEND={backend!r} refused: Cortex OCR is pinned to "
            f"{TESSERACT_BACKEND!r} (the ocria-nano models carry use "
            "restrictions and must never be downloaded or used)"
        )
    return backend


def ocr_pdf_text(path: str | Path) -> str:
    """OCR a scanned (image-only) PDF and return its text, page by page.

    Raises :class:`OcrBackendError` for any non-tesseract configuration and
    :class:`OcrUnavailableError` when liteparse is missing or the parse
    fails — callers (the ingestion pipeline) turn both into a readable
    document failure instead of a crash.
    """
    backend = resolve_ocr_backend()
    if not liteparse_available() or LiteParse is None:
        raise OcrUnavailableError("liteparse is not installed")

    # Adapted from LiteParseParser.parse in DeepTutor's liteparse engine:
    # output_format pinned (Cortex ingestion wants plain text, not the
    # workdir Markdown contract), and ocr_failure_fatal=False so one bad
    # page cannot lose the whole document.
    kwargs: dict[str, Any] = {
        "output_format": "text",
        "ocr_backend": backend,
        "ocr_enabled": True,
        "quiet": True,
        "ocr_failure_fatal": False,
    }
    try:
        result = LiteParse(**kwargs).parse(str(path))
    except Exception as exc:  # noqa: BLE001 — surface as OCR-unavailable
        logger.warning("LiteParse OCR failed for %s: %s", path, exc)
        raise OcrUnavailableError(f"LiteParse OCR failed: {exc}") from exc

    # Prefer per-page text so page boundaries survive into the joined text;
    # fall back to the whole-document text when pages are not reported.
    pages = getattr(result, "pages", None) or []
    page_texts = [str(getattr(page, "text", "") or "") for page in pages]
    if any(text.strip() for text in page_texts):
        return "\n".join(page_texts)
    return str(getattr(result, "text", "") or "")


__all__ = [
    "LiteParse",
    "OcrBackendError",
    "OcrUnavailableError",
    "TESSERACT_BACKEND",
    "liteparse_available",
    "ocr_pdf_text",
    "resolve_ocr_backend",
]
