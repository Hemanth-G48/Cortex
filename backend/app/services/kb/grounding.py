"""Grounding: turn search hits into LLM context and map citations back.

One implementation shared by the tutor, the explainer and the research
pipeline. The model is given the retrieved passage (the chunk text), not the
short highlighted snippet shown in search results.

Citations are positional: the model cites ``[n]``, and ``n`` indexes the
context blocks, each of which carries its chunk id and source path.
"""

from __future__ import annotations

import os
import re

# Cap on the passage text of one context block. Chunks are KB_CHUNK_SIZE
# (1,200 by default) characters, so this only trims oversized ones.
MAX_PASSAGE_CHARS = 1500

_MARK_RE = re.compile(r"</?mark>")
_WS_RE = re.compile(r"\s+")
_CITE_NUM_RE = re.compile(r"\[(\d+)\]")
_CITE_SOURCE_RE = re.compile(r"\[source:\s*([^\]]+)\]")
_WORD_RE = re.compile(r"[a-z0-9']+")
# Uploads and clips are stored under a generated UUID file name.
_UUID_NAME_RE = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\.[^.]+)?$", re.IGNORECASE
)


def strip_marks(text: str | None) -> str:
    """Remove the ``<mark>`` highlight tags FTS adds to display snippets."""
    return _MARK_RE.sub("", text or "")


def preview(text: str | None, max_chars: int = 240) -> str:
    """Single-line plain-text preview of a passage, for result lists."""
    flat = _WS_RE.sub(" ", text or "").strip()
    if len(flat) <= max_chars:
        return flat
    return flat[: max_chars - 1].rstrip() + "…"


def passage_text(item: dict, max_chars: int = MAX_PASSAGE_CHARS) -> str:
    """The text an LLM should read for this hit.

    Prefers the full chunk (``content``); falls back to the display snippet
    with highlight tags removed when the hit was resolved without content.
    """
    content = (item.get("content") or "").strip()
    if not content:
        content = strip_marks(item.get("snippet")).strip()
    return content[:max_chars]


def source_label(item: dict) -> str:
    """The name a citation shows: the title for a UUID-named upload, else the path."""
    path = item.get("source_path") or ""
    title = (item.get("title") or "").strip()
    if path and title and _UUID_NAME_RE.match(os.path.basename(path)):
        return title
    return path or f"doc {item.get('document_id')}"



def build_context(items: list[dict], max_chars: int = MAX_PASSAGE_CHARS) -> str:
    """Numbered context blocks: ``[n] [source: path] (heading) passage``."""
    blocks = []
    for n, item in enumerate(items, start=1):
        text = passage_text(item, max_chars)
        heading = item.get("heading_path") or ""
        if heading:
            text = f"({heading}) {text}"
        blocks.append(f"[{n}] [source: {source_label(item)}] {text}")
    return "\n\n".join(blocks)


def map_citations(answer: str | None, items: list[dict]) -> dict:
    """Map the citation markers in ``answer`` to the context blocks they cite.

    Two marker styles are recognised, matching what the prompts ask for:
    ``[n]`` (the n-th block; a number outside the block range that equals a
    supplied chunk id is accepted as that chunk) and ``[source: path]``
    (every supplied block from that path; one document can contribute
    several blocks and the marker does not say which).

    Returns ``{citations, cited_chunk_ids, missing}`` where ``citations`` lists
    each cited block once (in order of block number) and ``missing`` holds up
    to five chunk ids that were supplied as context but never cited.
    """
    if not items:
        return {"citations": [], "missing": [], "cited_chunk_ids": []}
    answer = answer or ""
    by_chunk_id = {i.get("chunk_id"): pos for pos, i in enumerate(items, start=1)}

    # Block positions cited, by either marker style the prompts allow.
    positions: set[int] = set()
    for match in _CITE_NUM_RE.finditer(answer):
        n = int(match.group(1))
        if 1 <= n <= len(items):
            positions.add(n)  # ``[n]`` = the n-th context block
        elif n in by_chunk_id:
            positions.add(by_chunk_id[n])  # a caller that numbers by chunk id
        # anything else: the model cited a block that was never supplied
    for match in _CITE_SOURCE_RE.finditer(answer):
        cited_path = match.group(1).strip()
        for pos, item in enumerate(items, start=1):
            if source_label(item) == cited_path:
                positions.add(pos)

    citations = []
    for n in sorted(positions):
        item = items[n - 1]
        citations.append(
            {
                "n": n,
                "chunk_id": item.get("chunk_id"),
                "document_id": item.get("document_id"),
                "title": item.get("title"),
                "source_path": item.get("source_path"),
            }
        )
    cited = {c["chunk_id"] for c in citations}
    missing = [i.get("chunk_id") for i in items if i.get("chunk_id") not in cited][:5]
    return {
        "citations": citations,
        "missing": missing,
        "cited_chunk_ids": sorted(c for c in cited if c is not None),
    }


__all__ = [
    "MAX_PASSAGE_CHARS",
    "build_context",
    "map_citations",
    "passage_text",
    "preview",
    "source_label",
    "strip_marks",
]
