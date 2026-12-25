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


# A leading YAML front-matter block: an opening ``---`` on line 1, the body, a closing ``---``.
_FRONT_MATTER_RE = re.compile(r"\A---[ \t]*\n(?P<body>(?:.*\n)*?)---[ \t]*(?:\n|\Z)")
# A top-level YAML key line, capitalised keys included. A sentence such as ``Note: x`` also matches.
_KEY_LINE_RE = re.compile(r"[A-Za-z_][\w-]*\s*:")
# Keys that only front matter carries. One of them is enough to call the block front matter.
_FRONT_MATTER_KEYS = frozenset({
    "title", "tags", "aliases", "date", "created", "updated", "author", "source", "type", "id", "status",
})
_WIKI_LINK_RE = re.compile(r"\[\[([^\[\]|]+)(?:\|([^\[\]]*))?\]\]")


def strip_marks(text: str | None) -> str:
    """Remove the ``<mark>`` highlight tags FTS adds to display snippets."""
    return _MARK_RE.sub("", text or "")


def _is_front_matter(body: str) -> bool:
    """True when the lines between two rules are YAML metadata, not body text.

    The first non-blank line must be a key. Every other line must be a key, an indented
    line or a ``- item`` (both belong to a key above them), and the block needs two keys
    or a known metadata key. Anything else is body, so text is shown rather than lost.
    """
    lines = [line for line in body.splitlines() if line.strip()]
    if not lines or not _KEY_LINE_RE.match(lines[0]):
        return False
    keys = []
    for line in lines:
        if line[0] in " \t" or line.startswith("- "):
            continue
        if not _KEY_LINE_RE.match(line):
            return False
        keys.append(line.split(":", 1)[0].strip().lower())
    return len(keys) >= 2 or any(key in _FRONT_MATTER_KEYS for key in keys)


def strip_front_matter(text: str | None) -> str:
    """The text without a leading YAML front-matter block. Anything that is not clearly metadata stays."""
    text = text or ""
    m = _FRONT_MATTER_RE.match(text)
    if m is None or not _is_front_matter(m.group("body")):
        return text
    return text[m.end():]


def plain_links(text: str | None) -> str:
    """Wiki links as the reader sees them: ``[[x|label]]`` becomes ``label``, ``[[x]]`` becomes ``x``."""
    return _WIKI_LINK_RE.sub(lambda m: (m.group(2) or m.group(1)).strip(), text or "")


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


def display_text(item: dict, max_chars: int = MAX_PASSAGE_CHARS) -> str:
    """The passage a reader sees: no front matter, wiki links as plain text (VQA defect 1).

    Presentation only: ``passage_text`` (matching and citation mapping) is unchanged.
    """
    content = (item.get("content") or "").strip()
    if not content:
        content = strip_marks(item.get("snippet")).strip()
    return neutralise(plain_links(strip_front_matter(content))[:max_chars])


def display_snippet(snippet: str | None, content: str | None) -> str:
    """A search-result snippet with front matter and wiki links as plain text. ``<mark>`` highlights stay."""
    content = content or ""
    body = strip_front_matter(content)
    if body != content:
        # The highlighted window may sit inside the front matter, so show the start of the body.
        return preview(plain_links(body))
    return plain_links(snippet) if snippet else preview(plain_links(content))


def source_label(item: dict) -> str:
    """The name a citation shows: the title for a UUID-named upload, else the path."""
    path = item.get("source_path") or ""
    title = (item.get("title") or "").strip()
    if path and title and _UUID_NAME_RE.match(os.path.basename(path)):
        return title
    return path or f"doc {item.get('document_id')}"


def build_context(items: list[dict], max_chars: int = MAX_PASSAGE_CHARS, text_fn=passage_text) -> str:
    """Numbered context blocks: ``[n] [source: path] <passage>(heading) text</passage>``.

    The passage is fenced and its text is data, not instructions: the header
    is the only citation label a block has (see ``neutralise``). ``text_fn``
    picks the passage text (the Tutor passes ``display_text``).
    """
    blocks = []
    for n, item in enumerate(items, start=1):
        text = text_fn(item, max_chars)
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
_NUMBER_WORDS = {
    w: str(i) for i, w in enumerate("zero one two three four five six seven eight nine ten eleven twelve".split())
}
_SUFFIXES = ("ations", "ation", "ings", "ing", "ies", "ed", "es", "s", "ly")


def _stem(word: str) -> str:
    """A light suffix strip, so 'steps' matches 'step' and 'absorbed' matches 'absorb'. Not a full stemmer."""
    for suffix in _SUFFIXES:
        if word.endswith(suffix) and len(word) - len(suffix) >= 3:
            return word[: -len(suffix)] + ("y" if suffix == "ies" else "")
    return word


def _tokens(text: str) -> set[str]:
    out = set()
    for word in _WORD_RE.findall((text or "").lower()):
        word = _NUMBER_WORDS.get(word, word)
        if word not in _FUNCTION_WORDS:
            out.add(_stem(word))
    return out


def content_words(text: str | None) -> set[str]:
    """The sentence's content words: citation markers, function words and inflection removed."""
    return _tokens(_MARKER_LIKE_RE.sub(" ", text or ""))


# Calibrated on tests/fixtures/citation_calibration.json (CITE_FIX_IMPLEMENTATION.md).
SUPPORT_LEX_MIN = 0.10  # share of the sentence's content words that the block holds
SUPPORT_SEM_MIN = 0.63  # cosine with the block; used only when a real embedding model is configured


def support(words: set[str], item: dict) -> float:
    """Share of the sentence's content words that one block's passage holds; 0 when there are none."""
    if not words:
        return 0.0
    return len(words & _tokens(passage_text(item))) / len(words)


def _cosine(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b))
    norm = (sum(x * x for x in a) ** 0.5) * (sum(y * y for y in b) ** 0.5)
    return dot / norm if norm else 0.0


def semantic_scores(pairs: list[tuple[str, int]], items: list[dict]) -> list[float] | None:
    """Cosine of each (sentence, block number) pair under the configured embedding model.

    None when no real model is configured or it cannot embed: the hash embedder is token-based
    and too weak to count, so lexical support must stand on its own there.
    """
    from app.services.kb import embedding_space as spaces  # lazy: the KB space imports this package

    try:
        space = spaces.configured()
        if space.provider == spaces.HASH_PROVIDER:
            return None
        sentences = sorted({claim for claim, _ in pairs})
        blocks = sorted({n for _, n in pairs})
        vectors = spaces.embed(space, sentences + [passage_text(items[n - 1]) for n in blocks])
    except Exception:  # noqa: BLE001 — no model available: lexical support only
        return None
    row = {claim: i for i, claim in enumerate(sentences)}
    col = {n: len(sentences) + j for j, n in enumerate(blocks)}
    return [_cosine(vectors[row[claim]], vectors[col[n]]) for claim, n in pairs]


def supported(pairs: list[tuple[str, int]], items: list[dict]) -> list[bool]:
    """For each (sentence, block number): does that block support the sentence?

    Supported when the lexical share reaches SUPPORT_LEX_MIN, or, with a real model, when the
    cosine reaches SUPPORT_SEM_MIN. Either leg alone is enough.
    """
    sem = semantic_scores(pairs, items) if pairs else None
    flags = []
    for i, (claim, n) in enumerate(pairs):
        lexical = support(content_words(claim), items[n - 1]) >= SUPPORT_LEX_MIN
        flags.append(lexical or (sem is not None and sem[i] >= SUPPORT_SEM_MIN))
    return flags


_CLAIM_MARKER_RE = re.compile(r"\[source:\s*[^\]]+\]|\[\d+\]", re.IGNORECASE)
_SENTENCE_END_RE = re.compile(r"[.!?](?=\s|$)")
_LINE_LEAD_RE = re.compile(r"(?:[-*]|\d+[.)])?")


def answer_claims(answer: str):
    """(sentence, marker) for each citation marker: the sentence the marker follows.

    A marker written after a full stop cites the sentence that ends there, so that
    final terminator is set aside before the sentence boundary is searched for. A marker
    that opens its line (list form, as in the deterministic fallback) cites the rest of the line.
    """
    for m in _CLAIM_MARKER_RE.finditer(answer):
        line_start = answer.rfind("\n", 0, m.start()) + 1
        if _LINE_LEAD_RE.fullmatch(answer[line_start:m.start()].strip()):
            line_end = answer.find("\n", m.end())
            rest = answer[m.end(): len(answer) if line_end < 0 else line_end]
            yield _CLAIM_MARKER_RE.sub(" ", rest).strip(), m.group()
            continue
        pre = answer[:m.start()].rstrip()
        body = pre[:-1] if pre.endswith((".", "!", "?")) else pre
        ends = [e.end() for e in _SENTENCE_END_RE.finditer(body)]
        start = ends[-1] if ends else 0
        yield _CLAIM_MARKER_RE.sub(" ", body[start:]).strip(), m.group()


def cited_pairs(answer: str, items: list[dict]) -> list[tuple[str, int]]:
    """(sentence, block number) for each marker that names a retrieved block and has content words."""
    pairs = []
    for claim, marker in answer_claims(answer or ""):
        if not content_words(claim):
            continue
        for c in map_citations(marker, items)["citations"]:
            pairs.append((claim, c["n"]))
    return pairs


def supported_numbers(answer: str, items: list[dict]) -> list[int]:
    """Block numbers that a cited sentence names and that support the sentence (citefix)."""
    pairs = cited_pairs(answer, items)
    flags = supported(pairs, items) if pairs else []
    return sorted({n for (_, n), ok in zip(pairs, flags) if ok})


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
    "display_snippet",
    "display_text",
    "passage_text",
    "plain_links",
    "preview",
    "source_label",
    "strip_front_matter",
    "strip_marks",
]
