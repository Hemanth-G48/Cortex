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
_SOURCE_MARK_RE = re.compile(r"[ \t]*\[source:\s*([^\]]+)\]")
# Citation-looking syntax inside document text: [source: x] or [n]. Shown to the model
# as plain parentheses so an injected marker cannot be mistaken for a real citation.
_MARKER_LIKE_RE = re.compile(r"\[(source\s*:[^\]]*|\d+)\]", re.IGNORECASE)
# A fence tag inside document text would close the excerpt block early.
_FENCE_TAG_RE = re.compile(r"</?\s*passage\b", re.IGNORECASE)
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


def neutralise(text: str) -> str:
    """Make document text unable to pose as a citation or close the excerpt fence.

    Same length in characters: ``[source: x]`` and ``[2]`` become ``(source: x)``
    and ``(2)``; a fence tag's ``<`` becomes ``‹``.
    """
    text = _MARKER_LIKE_RE.sub(lambda m: f"({m.group(1)})", text)
    return _FENCE_TAG_RE.sub(lambda m: m.group(0).replace("<", "‹"), text)


def passage_text(item: dict, max_chars: int = MAX_PASSAGE_CHARS) -> str:
    """The text an LLM should read for this hit.

    Prefers the full chunk (``content``); falls back to the display snippet
    with highlight tags removed when the hit was resolved without content.
    Citation syntax inside the text is neutralised (see ``neutralise``).
    """
    content = (item.get("content") or "").strip()
    if not content:
        content = strip_marks(item.get("snippet")).strip()
    return neutralise(content[:max_chars])


def source_label(item: dict) -> str:
    """The name a citation shows: the title for a UUID-named upload, else the path."""
    path = item.get("source_path") or ""
    title = (item.get("title") or "").strip()
    if path and title and _UUID_NAME_RE.match(os.path.basename(path)):
        return title
    return path or f"doc {item.get('document_id')}"


def build_context(items: list[dict], max_chars: int = MAX_PASSAGE_CHARS) -> str:
    """Numbered context blocks: ``[n] [source: path] <passage>(heading) text</passage>``.

    The passage is fenced and its text is data, not instructions: the header
    is the only citation label a block has (see ``neutralise``).
    """
    blocks = []
    for n, item in enumerate(items, start=1):
        text = passage_text(item, max_chars)
        heading = neutralise((item.get("heading_path") or "").strip())
        if heading:
            text = f"({heading}) {text}"
        blocks.append(f"[{n}] [source: {source_label(item)}] <passage>{text}</passage>")
    return "\n\n".join(blocks)


def _words(text: str) -> set[str]:
    return set(_WORD_RE.findall((text or "").lower()))


_FUNCTION_WORDS = frozenset(
    "a an and are as at be by for from in is it its of on or that the this to was were which with".split()
)


def _stem(word: str) -> str:
    """Drops a plural 's' so 'steps' matches 'step'; a light stem, not a full stemmer."""
    return word[:-1] if len(word) > 3 and word.endswith("s") and not word.endswith("ss") else word


def content_words(text: str | None) -> set[str]:
    """The answer's content words, with citation markers and function words removed."""
    plain = _MARKER_LIKE_RE.sub(" ", text or "")
    return {_stem(w) for w in _WORD_RE.findall(plain.lower()) if w not in _FUNCTION_WORDS}


SUPPORT_MIN = 0.4  # a sentence counts as supported by a block at this share of its content words


def support(words: set[str], item: dict) -> float:
    """Share of the answer's content words found in one block's passage; 0 when there are none."""
    if not words:
        return 0.0
    block = {_stem(w) for w in _words(passage_text(item))}
    return len(words & block) / len(words)


def _path_block(label: str, answer: str, items: list[dict]) -> int | None:
    """The block a ``[source: label]`` marker credits: one block, or none.

    Blocks sharing the label are told apart by a heading or snippet the answer
    names; if none is named, by the most words shared with the answer.
    """
    candidates = [pos for pos, item in enumerate(items, start=1) if source_label(item) == label]
    if len(candidates) <= 1:
        return candidates[0] if candidates else None
    low = answer.lower()

    def named(pos: int) -> bool:
        item = items[pos - 1]
        heading = (item.get("heading_path") or "").strip().lower()
        snippet = strip_marks(item.get("snippet")).strip().lower()[:40]
        return bool(heading and heading in low) or bool(snippet and snippet in low)

    pool = [pos for pos in candidates if named(pos)] or candidates
    words = _words(answer)
    return max(pool, key=lambda pos: len(words & _words(passage_text(items[pos - 1]))))


def map_citations(answer: str | None, items: list[dict]) -> dict:
    """Map the citation markers in ``answer`` to the context blocks they cite.

    Two marker styles are recognised, matching what the prompts ask for:
    ``[n]`` (the n-th block only; a number outside the block range cites
    nothing) and ``[source: path]`` (one block: the only block from that path,
    or, when several blocks share the path, the one whose heading or words the
    answer names).

    Returns ``{citations, cited_chunk_ids, missing}`` where ``citations`` lists
    each cited block once (in order of block number) and ``missing`` holds up
    to five chunk ids that were supplied as context but never cited.
    """
    if not items:
        return {"citations": [], "missing": [], "cited_chunk_ids": []}
    answer = answer or ""

    # Block positions cited, by either marker style the prompts allow.
    positions: set[int] = set()
    for match in _CITE_NUM_RE.finditer(answer):
        n = int(match.group(1))
        if 1 <= n <= len(items):
            positions.add(n)  # ``[n]`` = the n-th context block
    for match in _CITE_SOURCE_RE.finditer(answer):
        pos = _path_block(match.group(1).strip(), answer, items)
        if pos is not None:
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


def strip_unresolved(answer: str | None, items: list[dict]) -> str:
    """Remove ``[source: ...]`` markers that name no supplied block (W3-1).

    A fabricated marker is not a citation, so it must not reach the user as
    if it were one. Out-of-range ``[n]`` numbers are left in the text; they
    never count as citations, so they cannot ground an answer.
    """
    labels = {source_label(item) for item in items}
    return _SOURCE_MARK_RE.sub(
        lambda m: m.group(0) if m.group(1).strip() in labels else "", answer or ""
    )


__all__ = [
    "MAX_PASSAGE_CHARS",
    "build_context",
    "map_citations",
    "strip_unresolved",
    "passage_text",
    "preview",
    "source_label",
    "strip_marks",
]
