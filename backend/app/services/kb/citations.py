"""Citation resolution (Phase 3, Idea 25, phrases 41–50).

Turns a search hit into an actionable citation: the source path (relative vault
path for scanned docs, ``/uploads/...`` for PDFs), an optional heading
breadcrumb, a PDF page number from the page boundaries stored at extraction
(none is guessed), and an open-in-vault target (plain file path, or an Obsidian
URI for vault sources).
"""

from __future__ import annotations

import re
from typing import Any

from app.config import settings


def resolve_source_path(doc_type: str, path_rel: str | None) -> str | None:
    """Absolute-ish display path for a document.

    Scanned docs carry a relative vault path; PDF uploads live under
    ``settings.UPLOAD_DIR``.
    """
    if not path_rel:
        return None
    return path_rel


_WORD_RE = re.compile(r"[a-z0-9']+")
_SENTENCE_RE = re.compile(r"[^.!?\n]+[.!?]*")
_STOPWORDS = frozenset(
    "a an and are as at be by do does for from how in is it of on or that the this to what "
    "when where which who why with".split()
)


def resolve_page(
    doc_type: str,
    char_offset: int,
    page_boundaries: list[tuple[int, int]] | None = None,
) -> int | None:
    """Return the PDF page holding the character ``char_offset`` (phrase 42).

    ``page_boundaries`` is a list of inclusive ``(char_start, char_end)`` per
    page, stored at extraction (W3-7, D7). An offset in a gap, or with no
    boundaries, or on a non-PDF, has no page: nothing is guessed.
    """
    if doc_type != "pdf" or not page_boundaries:
        return None
    for page_no, (start, end) in enumerate(page_boundaries, start=1):
        if start <= char_offset <= end:
            return page_no
    return None


def locate_cited_page(
    doc_type: str,
    chunk_text: str,
    chunk_start: int,
    query: str | None,
    page_boundaries: list[tuple[int, int]] | None,
) -> int | None:
    """The page of the sentence a hit cites, found inside its chunk (W3-7 fix).

    The cited sentence is the chunk sentence sharing the most content words with
    the query, earliest on a tie. With no shared word (a semantic-only hit), it is
    the chunk's opening sentence, which is the text the result card shows. The
    sentence's start offset gives the page. Returns None only when the document
    has no PDF page boundaries or the chunk holds no sentence.
    """
    if doc_type != "pdf" or not page_boundaries or not chunk_text:
        return None
    wanted = {w for w in _WORD_RE.findall((query or "").lower()) if w not in _STOPWORDS}
    best_start, best_score = None, 0
    opening = None
    for m in _SENTENCE_RE.finditer(chunk_text):
        raw = m.group()
        body = raw.strip()
        if not body:
            continue
        start = m.start() + (len(raw) - len(raw.lstrip()))
        if opening is None:
            opening = start
        score = len(wanted & set(_WORD_RE.findall(body.lower())))
        if score > best_score:
            best_start, best_score = start, score
    offset = best_start if best_start is not None else opening
    if offset is None:
        return None
    return resolve_page(doc_type, chunk_start + offset, page_boundaries)


def locate_sentence(block_text: str, sentence: str) -> int | None:
    """Offset of an answer sentence inside a block's text, or None when it is not there.

    The sentence's words must appear in order, ignoring case and punctuation. Failing
    that, the block sentence sharing at least 60% of the answer sentence's content
    words is taken as its paraphrase. Below that, nothing is located.
    shortcut: word overlap, not semantic match; a loose paraphrase is not located.
    """
    words = _WORD_RE.findall((sentence or "").lower())
    if not words or not block_text:
        return None
    exact = re.search(r"\b" + r"\W+".join(re.escape(w) for w in words), block_text, re.IGNORECASE)
    if exact:
        return exact.start()
    wanted = {w for w in words if w not in _STOPWORDS}
    if not wanted:
        return None
    best, best_score = None, 0
    for m in _SENTENCE_RE.finditer(block_text):
        raw = m.group()
        if not raw.strip():
            continue
        score = len(wanted & set(_WORD_RE.findall(raw.lower())))
        if score > best_score:
            best, best_score = m.start() + (len(raw) - len(raw.lstrip())), score
    if best is not None and best_score >= 0.6 * len(wanted):
        return best
    return None


def open_in_vault_target(source_path: str | None, source_type: str = "local_dir") -> str | None:
    """Build the open-in-vault target (phrase 46).

    Vault sources → an ``obsidian://open?vault=...`` URI; otherwise the file
    path. Returns None when no path is available.
    """
    if not source_path:
        return None
    if source_type == "vault_folder":
        return f"obsidian://open?vault=SecondBrain&file={source_path}"
    return source_path


def build_citation(item: dict[str, Any], source_type: str = "local_dir") -> dict[str, Any]:
    """Add citation fields to a unified search result dict (phrase 43)."""
    page = item["page"] if "page" in item else resolve_page(
        item.get("doc_type", ""),
        item.get("char_start", 0) or 0,
        item.get("page_boundaries"),
    )
    return {
        **item,
        "source_path": resolve_source_path(item.get("doc_type", ""), item.get("source_path")),
        "page": page,
        "open_in_vault": open_in_vault_target(item.get("source_path"), source_type),
        "heading": item.get("heading_path"),
    }
