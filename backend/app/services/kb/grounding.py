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
from itertools import combinations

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


# Support is judged against the best sentences of the CITED block, never the block as a whole: a long
# block holds many everyday words, and spread over its sentences they would "support" any claim.
# Thresholds were chosen on the calibration half of the citation probe set (CITE_TIGHTEN_IMPLEMENTATION.md).
SUPPORT_LEX_MIN = 0.10  # lexical only (no real model): share of the claim's content words in the best two sentences
SUPPORT_LEX_STRONG = 0.60  # with a real model: this much word coverage is enough on its own
SUPPORT_SEM_MIN = 0.72  # cosine of the claim with its best matching sentence (or two adjacent ones); real model only. Raised from 0.70 (cite-tighten3): highest value at which union calibration keep stays >= 0.93
# Round 4: a claim can be true of its block and still answer another question. With a real model the question must be
# close to one sentence of the cited block (QUESTION_SEM_MIN); without one it must share a content word with the block.
# Floor 0.60: far-domain irrelevant citations score 0.34-0.48 and are all rejected. Valid answers, including keyword and
# paraphrased questions on the corpus, score 0.62 and up, so none is dropped. Close-domain irrelevant citations score
# 0.61-0.80 and mostly pass: a question-to-block floor cannot separate them from valid answers. Owner decision pending;
# default applied by the orchestrator, owner not yet decided (see R4_CITE_IMPLEMENTATION.md).
QUESTION_SEM_MIN = 0.60

_SENTENCE_SPLIT_RE = re.compile(r"(?<=[.!?])\s+")
_TABLE_RULE_RE = re.compile(r"^[\s|:\-]+$")
_LIST_LEAD_RE = re.compile(r"^\s*(?:[-*+]|\d+[.)])\s+")


def block_sentences(item: dict) -> list[str]:
    """The sentences of one block as a reader sees them: no front matter, headings or table rules.

    Hard-wrapped lines of a paragraph join up; a list item or table row is a unit of its own.
    """
    text = plain_links(strip_front_matter(passage_text(item)))
    units: list[str] = []
    para: list[str] = []

    def flush():
        if para:
            units.append(" ".join(para))
            para.clear()

    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or _TABLE_RULE_RE.match(line):
            flush()
        elif line.startswith("|"):
            flush()
            units.append(" ".join(cell.strip() for cell in line.strip("|").split("|") if cell.strip()))
        elif _LIST_LEAD_RE.match(raw):
            flush()
            units.append(_LIST_LEAD_RE.sub("", raw).strip())
        else:
            para.append(line)
    flush()
    return [s.strip() for unit in units for s in _SENTENCE_SPLIT_RE.split(unit) if s.strip()]


def _windows(sentences: list[str]) -> list[str]:
    """Each sentence, and each pair of neighbours (a long claim can join two adjacent facts)."""
    return sentences + [f"{a} {b}" for a, b in zip(sentences, sentences[1:])]


def support(words: set[str], item: dict) -> float:
    """Share of the claim's content words held by the best two sentences of one block; 0 when there are none."""
    if not words:
        return 0.0
    best = sorted((_tokens(s) for s in block_sentences(item)), key=lambda t: -len(words & t))[:2]
    return len(words & set().union(*best)) / len(words) if best else 0.0


def _cosine(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b))
    norm = (sum(x * x for x in a) ** 0.5) * (sum(y * y for y in b) ** 0.5)
    return dot / norm if norm else 0.0


def semantic_scores(pairs: list[tuple[str, int]], items: list[dict]) -> list[float] | None:
    """Cosine of each (claim, block number) pair under the configured embedding model.

    The claim is compared with each sentence of its block (and each pair of neighbouring sentences);
    the best match is the score. None when no real model is configured or it cannot embed: the hash
    embedder is token-based and too weak to count, so lexical support must stand on its own there.
    """
    from app.services.kb import embedding_space as spaces  # lazy: the KB space imports this package

    try:
        space = spaces.configured()
        if space.provider == spaces.HASH_PROVIDER:
            return None
        claims = sorted({claim for claim, _ in pairs})
        windows = {n: _windows(block_sentences(items[n - 1])) for n in {n for _, n in pairs}}
        texts = claims + sorted({w for ws in windows.values() for w in ws})
        vectors = dict(zip(texts, spaces.embed(space, texts)))
    except Exception:  # noqa: BLE001 — no model available: lexical support only
        return None
    return [max((_cosine(vectors[claim], vectors[w]) for w in windows[n]), default=0.0) for claim, n in pairs]


# --- details that must match: numbers and named terms ----------------------------------------------------
# A claim can share most of its words with a block and still be wrong in a number or a name ("thirty minutes"
# for ten, "Floyd-Warshall" for Bellman-Ford). Both checks run before any similarity score.
_TENS = {w: 10 * i for i, w in enumerate("twenty thirty forty fifty sixty seventy eighty ninety".split(), start=2)}
_UNITS = {w: i for i, w in enumerate(
    "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen "
    "seventeen eighteen nineteen".split())}
# Word-form cardinals: "twenty", "twenty-one", "three hundred twenty five". Ordinals are not normalised.
# "zero" is left out: it is usually "below zero", not a count (as the digit path has always treated it).
_CARDINAL_ALT = "|".join(sorted((set(_UNITS) - {"zero"}) | set(_TENS) | {"hundred"}, key=len, reverse=True))
_NUM_RE = re.compile(
    r"(?<![\w.\-/])(?P<num>\d+(?:[.,]\d+)?|(?:" + _CARDINAL_ALT + r")(?:[\s-]+(?:" + _CARDINAL_ALT + r"))*)"
    r"(?!\w)(?:\s+(?P<unit>second|minute|hour|day|week|month)s?\b)?",
    re.IGNORECASE,
)
_A_UNIT_RE = re.compile(r"\b(?:a|an)\s+(?P<unit>second|minute|hour|day|week|month)\b", re.IGNORECASE)
_SECONDS = {"second": 1, "minute": 60, "hour": 3600, "day": 86400, "week": 604800, "month": 2592000}
_NAMED_RE = re.compile(r"(?<![\w'])[A-Z][A-Za-z0-9_]*(?:-[A-Za-z0-9_]+)*")


def _value(raw: str) -> float:
    raw = raw.lower().replace(",", "")
    if raw[0].isdigit():
        return float(raw)
    total = 0
    for part in re.split(r"[\s-]+", raw):
        # "three hundred twenty five": 3, then 300, then 320, then 325.
        if part == "hundred":
            total = (total or 1) * 100
        else:
            total += _TENS.get(part, _UNITS.get(part, 0))
    return float(total)


def _numbers(text: str, *, skip_one: bool) -> list[tuple[float, str | None]]:
    """(value, time unit) for each number in the text. On the claim side the bare word 'one' is not a number
    ("one of the steps"); on the block side it is, so that "one minute" can equal "sixty seconds"."""
    out = []
    for m in _NUM_RE.finditer(text):
        if skip_one and m.group("num").lower() == "one" and not m.group("unit"):
            continue
        out.append((_value(m.group("num")), (m.group("unit") or "").lower() or None))
    if not skip_one:
        out += [(1.0, m.group("unit").lower()) for m in _A_UNIT_RE.finditer(text)]
    return out


def numbers_match(claim: str, passage: str) -> bool:
    """Every number the claim states is in the passage, as the same value or the same length of time."""
    have = _numbers(passage, skip_one=False)
    plain = {v for v, _ in have}
    seconds = {v * _SECONDS[u] for v, u in have if u}
    return all(v in plain or (u is not None and v * _SECONDS[u] in seconds) for v, u in _numbers(claim, skip_one=True))


def named_terms(text: str) -> list[str]:
    """Names in a sentence: capitalised words past the first, acronyms and names with digits or hyphens anywhere."""
    out = []
    for m in _NAMED_RE.finditer(text):
        word = m.group().removesuffix("'s")
        starts = not text[:m.start()].strip(" \"'([") or text[:m.start()].rstrip(" \"'([")[-1:] in ".!?:;"
        # at a sentence start only a name that cannot be an ordinary capitalised word counts: ACRONYM, Argon2, Bellman-Ford
        distinctive = word.isupper() or any(c.isdigit() or c == "_" or c.isupper() for c in word[1:])
        if len(word) >= 2 and (distinctive or not starts):
            out.append(word.lower())
    return out


def details_match(claim: str, item: dict) -> bool:
    """The claim's numbers and named terms all appear in the cited block."""
    # The whole passage the model saw, headings and title included: a quote may carry the heading line.
    passage = " ".join((passage_text(item), item.get("heading_path") or "", item.get("title") or ""))
    low = passage.lower()
    return numbers_match(claim, passage) and all(t.rstrip("s") in low for t in named_terms(claim))


# --- distinctive terms --------------------------------------------------------------------------------
# A misattributed claim usually reuses words that belong to ANOTHER block the model was shown. A word
# held by only a few of the retrieved blocks, and not by the cited one, is evidence against the citation.
# Rarity is measured over the retrieved blocks (the only corpus the answer could have drawn on, and no
# database is needed); with fewer than DISTINCT_MIN_BLOCKS blocks nothing is rare, so no check is made.
DISTINCT_MIN_BLOCKS = 3
DISTINCT_MIN_TERMS = 2  # distinctive words missing from the cited block that make a claim unsupported
_DISTINCT_MIN_LEN = 4


def _rare_missing(words: set[str], index: int, items: list[dict]) -> tuple[set[str], set[str]]:
    """(the claim's rare words the cited block lacks, the cited block's words); empty when too few blocks."""
    if len(items) < DISTINCT_MIN_BLOCKS:
        return set(), set()
    tokens = [_tokens(" ".join(block_sentences(item))) for item in items]
    limit = max(1, len(items) // 3)
    rare = {
        w
        for w in words - tokens[index]
        if len(w) >= _DISTINCT_MIN_LEN and not w.isdigit() and 1 <= sum(w in t for t in tokens) <= limit
    }
    return rare, tokens[index]


def distinctive_missing(words: set[str], index: int, items: list[dict]) -> int:
    """How many of the claim's words are rare among the retrieved blocks and absent from the cited one.

    ``index`` is the cited block's position in ``items`` (0-based). A word is rare when at most a third
    of the blocks (at least one) hold it. Short words and numbers never count.
    """
    return len(_rare_missing(words, index, items)[0])


def leans_elsewhere(words: set[str], index: int, items: list[dict]) -> bool:
    """The claim rests on rare words of other blocks (DISTINCT_MIN_TERMS or more) more than on the cited block's own."""
    rare, own = _rare_missing(words, index, items)
    return len(rare) >= DISTINCT_MIN_TERMS and len(rare) > len(words & own)


def answers_question(question: str | None, pairs: list[tuple[str, int]], items: list[dict]) -> list[bool]:
    """For each (claim, block number): does the cited block address the question? True for all when no question.

    Round 4: the support rules judge the claim against its block only, so a claim that is true of the block but
    about another subject (the round-3 probe's fuel-tank claim for a workshop question) passed. With a real
    model the question must be close to one sentence of the block (QUESTION_SEM_MIN); without one it must share
    a content word with the block. A question with no content words is not judged.
    """
    if not question or not pairs or not content_words(question):
        return [True] * len(pairs)
    qsem = semantic_scores([(question, n) for _, n in pairs], items)
    if qsem is None:
        qwords = content_words(question)
        return [bool(qwords & content_words(passage_text(items[n - 1]))) for _, n in pairs]
    return [s >= QUESTION_SEM_MIN for s in qsem]


def supported(pairs: list[tuple[str, int]], items: list[dict], question: str | None = None) -> list[bool]:
    """For each (claim, block number): does that block support the claim, and does it address the question?

    First the claim's numbers and named terms must all be in the block (details_match), and it must not lean on
    words that belong to another retrieved block (leans_elsewhere). Then, with a real embedding model: the claim must be close to one sentence of the block (SUPPORT_SEM_MIN),
    or share most of its words with the block's best sentences (SUPPORT_LEX_STRONG). Without one the
    lexical share alone decides (SUPPORT_LEX_MIN): it is the weakest rule here and lets a claim through
    on a few shared words, so it is documented as the conservative-by-name, permissive-in-fact fallback.
    With ``question`` the block must also address it (answers_question); without one that rule is skipped.
    """
    sem = semantic_scores(pairs, items) if pairs else None
    relevant = answers_question(question, pairs, items)
    flags = []
    for i, (claim, n) in enumerate(pairs):
        if not relevant[i] or not details_match(claim, items[n - 1]) or leans_elsewhere(content_words(claim), n - 1, items):
            flags.append(False)
            continue
        lexical = support(content_words(claim), items[n - 1])
        if sem is None:
            flags.append(lexical >= SUPPORT_LEX_MIN)
        else:
            flags.append(sem[i] >= SUPPORT_SEM_MIN or lexical >= SUPPORT_LEX_STRONG)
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
    prev_end = 0  # X-CITE: a marker closes the claim it follows, so the next claim starts after it
    for m in _CLAIM_MARKER_RE.finditer(answer):
        line_start = answer.rfind("\n", 0, m.start()) + 1
        if _LINE_LEAD_RE.fullmatch(answer[line_start:m.start()].strip()):
            line_end = answer.find("\n", m.end())
            rest = answer[m.end(): len(answer) if line_end < 0 else line_end]
            yield _CLAIM_MARKER_RE.sub(" ", rest).strip(), m.group()
            prev_end = m.end()
            continue
        pre = answer[:m.start()].rstrip()
        body = pre[:-1] if pre.endswith((".", "!", "?")) else pre
        ends = [e.end() for e in _SENTENCE_END_RE.finditer(body)]
        start = max(ends[-1] if ends else 0, prev_end)
        yield _CLAIM_MARKER_RE.sub(" ", body[start:]).strip(), m.group()
        prev_end = m.end()


def cited_pairs(answer: str, items: list[dict]) -> list[tuple[str, int]]:
    """(sentence, block number) for each marker that names a retrieved block and has content words."""
    pairs = []
    for claim, marker in answer_claims(answer or ""):
        if not content_words(claim):
            continue
        for c in map_citations(marker, items)["citations"]:
            pairs.append((claim, c["n"]))
    return pairs


def supported_numbers(answer: str, items: list[dict], question: str | None = None) -> list[int]:
    """Block numbers that a cited sentence names and that support the sentence (citefix), and address ``question``."""
    pairs = cited_pairs(answer, items)
    flags = supported(pairs, items, question) if pairs else []
    return sorted({n for (_, n), ok in zip(pairs, flags) if ok})


# --- conflicting sources (X-CITE) --------------------------------------------------------------------
# Two cited blocks disagree when a sentence of each is the same statement with a different number, or with
# the negation on one side only. "Same statement": the same words once numbers and negation are removed.
# Numbers reuse numbers_match and the same word tokens as the support gate; no model call is made.
# Limit: a disagreement phrased with any extra word on one side is not detected (the cost of a low
# false-flag rate on valid multi-block answers).
_NEGATION_WORDS = frozenset({"not", "no", "never", "cannot", "without"})
_NEGATION_RE = re.compile(r"\b(?:not|no|never|cannot|without)\b|n't\b", re.IGNORECASE)
# A disagreement is the same statement with another value. Looser word-overlap rules flagged valid pairs:
# at Jaccard 0.5, 13 of 20 hand-written valid same-subject pairs ("9 hours on weekdays" / "4 hours on
# Saturdays") were flagged; at 0.8, 2 of 20 ("Week 1 ... 3 topics" / "Week 2 ... 4 topics"). So the
# sentences must match word for word apart from the number or the negation (X-CITE measurement).
_IDENTIFIER_RE = re.compile(
    r"\b(week|chapter|lesson|step|section|part|unit|module|question|figure|table|page)\s+(\d+)\b", re.IGNORECASE
)


def _subject(sentence: str) -> set[str]:
    """The sentence's words that name what it is about: numbers and negation words removed."""
    return {w for w in _tokens(sentence) if not w.isdigit() and w not in _NEGATION_WORDS}


def _identifiers(sentence: str) -> set[tuple[str, str]]:
    """Labelled numbers ("Week 2"): they name which item is meant, so two different labels are two different items."""
    return {(w.lower(), n) for w, n in _IDENTIFIER_RE.findall(sentence)}


def _best_sentence(claim: str, item: dict) -> str:
    """The block sentence that shares the most content words with the claim it supports."""
    words = content_words(claim)
    return max(block_sentences(item), key=lambda s: len(words & _tokens(s)), default="")


def _disagree(a: str, b: str) -> str | None:
    """Why two sentences about one subject cannot both be true, or None."""
    if _subject(a) != _subject(b) or _identifiers(a) != _identifiers(b):
        return None
    if bool(_NEGATION_RE.search(a)) != bool(_NEGATION_RE.search(b)):
        return "opposite polarity for the same subject"
    # A number is in conflict only when neither sentence's numbers are all in the other (12 March vs 19 March).
    if not numbers_match(a, b) and not numbers_match(b, a):
        return "different numbers for the same subject"
    return None


def conflicts(answer: str | None, items: list[dict]) -> list[dict]:
    """Pairs of cited blocks whose supporting sentences disagree: ``[{"blocks": [i, j], "reason": ...}]``.

    Every cited block counts, supported claim or not: its best-matching sentence is the evidence. A claim
    that fails the support gate can still name the block whose sentence disagrees, and unrelated blocks
    are kept out by the same-subject test. Two blocks conflict when one of their sentences disagrees with
    one of the other's. The answer is not changed here: the caller returns it together with this flag.
    """
    pairs = cited_pairs(answer or "", items)
    if len(pairs) < 2:
        return []
    evidence: dict[int, list[str]] = {}
    for claim, n in pairs:
        evidence.setdefault(n, []).append(_best_sentence(claim, items[n - 1]))
    out = []
    for i, j in combinations(sorted(evidence), 2):
        reason = None
        for a in evidence[i]:
            for b in evidence[j]:
                reason = reason or _disagree(a, b)
        if reason:
            out.append({"blocks": [i, j], "reason": reason})
    return out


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


# --- Cortex-data claims (P8-06) -----------------------------------------------------------------------
# A sentence that states a date, deadline, grade or score is a claim about the student's own data. It
# is kept only when every number and named term it states is in the evidence (the Cortex data labels
# and the retrieved passages). Heuristic, like numbers_match: it does not prove every claim (risk R10).
# A number in word form or a percentage is a data claim too ("three overdue tasks", "twenty percent").
_DATA_CLAIM_RE = re.compile(
    r"\d|%|\b(?:due|deadlines?|grades?|marks?|scores?|scored|gpa|exams?|midterms?|submitted|submission"
    r"|mondays?|tuesdays?|wednesdays?|thursdays?|fridays?|saturdays?|sundays?"
    r"|jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\b"
    r"|\b(?:" + _CARDINAL_ALT + r"|percent(?:ile|age)?)\b",
    re.IGNORECASE,
)
# Achievement wording that only the notes or Cortex data can support: (pattern, is it about the student).
# "always" and "never" count only in a sentence about the student ("you", "my"); a note may say them generally.
_ACHIEVEMENT_CLAIMS = (
    (re.compile(r"\baced\b", re.IGNORECASE), False),
    (re.compile(r"\btop of (?:your|my|the) class\b", re.IGNORECASE), False),
    (re.compile(r"\bperfect (?:score|grade|marks?|attendance)\b", re.IGNORECASE), False),
    (re.compile(r"\bpercentile\b", re.IGNORECASE), False),
    (re.compile(r"\b(?:always|never)\b", re.IGNORECASE), True),
    # Ranking and superlatives: "came second", "placed in the top", "ranked first", "best student".
    (re.compile(r"\b(?:came|finished|placed|ranked)\s+(?:in\s+)?(?:the\s+)?"
                r"(?:first|second|third|fourth|fifth|last|top|\d+(?:st|nd|rd|th))\b", re.IGNORECASE), True),
    (re.compile(r"\b(?:best|top) student\b", re.IGNORECASE), True),
    # Improvement and progress: "improved a lot", "much better", "progressed".
    (re.compile(r"\bimproved (?:a lot|a great deal|greatly|significantly|much)\b|\bmuch better\b"
                r"|\bprogress(?:ed|ing)\b", re.IGNORECASE), True),
    # Certainty about an outcome: "certain to pass", "guaranteed to pass", "sure to pass".
    (re.compile(r"\b(?:certain|guaranteed|sure) to (?:pass|succeed)\b", re.IGNORECASE), True),
)
_STUDENT_SUBJECT_RE = re.compile(r"\b(?:you|your|you're|you've|i|my|i'm|i've)\b", re.IGNORECASE)


def _unsupported_achievement(claim: str, evidence: str) -> bool:
    """True when the sentence makes an achievement claim the evidence does not contain (the same wording)."""
    for pattern, about_student in _ACHIEVEMENT_CLAIMS:
        if pattern.search(claim) and (not about_student or _STUDENT_SUBJECT_RE.search(claim)) \
                and not pattern.search(evidence):
            return True
    return False
_CITE_MARK_RE = re.compile(r"\[source:\s*[^\]]+\]|\[\d+\]", re.IGNORECASE)
_CLAIM_SPLIT_RE = re.compile(r"(?<=[.!?])\s+|\n+")
# The app's own name is not a claim about the student's data ("in your Cortex data").
_APP_TERMS = frozenset({"cortex"})
# A number word that counts or names a source ("Note two", "two notes") labels the source; it is not a
# data claim. Left in, it reads as the number 2 and fails numbers_match, which strips a cited conflict.
_SOURCE_COUNT_RE = re.compile(
    r"\b(?:notes?|sources?|documents?)\s+(?:one|two|three|four|five|six|seven|eight|nine|ten)\b"
    r"|\b(?:one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:notes?|sources?|documents?)\b",
    re.IGNORECASE,
)


# Status claims: "was submitted", "handed in", "is mastered", "passed". Negated or question sentences are not claims.
_STATUS_CLAIM_RE = re.compile(
    r"\b(?:submitted|handed in|turned in|completed|finished|mastered|passed|graded)\b", re.IGNORECASE
)
_NEGATION_RE = re.compile(r"\b(?:not|never|no|yet|cannot)\b|n't\b", re.IGNORECASE)
_SUBMIT_WORD_RE = re.compile(r"\b(?:submitted|handed in|turned in|completed|finished)\b", re.IGNORECASE)
_GRADE_WORD_RE = re.compile(r"\b(?:passed|graded)\b", re.IGNORECASE)
_SUBMIT_FACT_RE = _SUBMIT_WORD_RE
_MASTERY_FACT_RE = re.compile(r"\b(?:proficient|strong)\b", re.IGNORECASE)
_GRADE_FACT_RE = re.compile(r"\b(?:grade|gpa|marks?|score)\b", re.IGNORECASE)


def _status_claim(claim: str) -> bool:
    return bool(_STATUS_CLAIM_RE.search(claim)) and not _NEGATION_RE.search(claim) and not claim.endswith("?")


def _status_supported(claim: str, fact_lines: list[str]) -> bool:
    """A status claim is supported only by a Cortex-data fact line that names the same item and states the status.

    Submission needs a submitted fact: open assignments are listed without one, so they never support it.
    Mastery needs a proficient or strong state that the bundle inferred from evidence. Grades need a grade fact.
    Note text is never passed in as a fact.
    """
    names = [t.rstrip("s") for t in named_terms(claim) if t.rstrip("s") not in _APP_TERMS]
    if not names:
        return False
    if _SUBMIT_WORD_RE.search(claim):
        status_ok = _SUBMIT_FACT_RE.search
    elif _GRADE_WORD_RE.search(claim):
        status_ok = _GRADE_FACT_RE.search
    else:
        def status_ok(line: str) -> bool:
            return "inferred from evidence" in line.lower() and _MASTERY_FACT_RE.search(line) is not None
    return any(all(t in line.lower() for t in names) and status_ok(line) for line in fact_lines)


def unsupported_data_claims(answer: str | None, evidence: str, facts: str | None = None) -> list[str]:
    """Sentences of ``answer`` that state a date, deadline, grade, score or status the evidence does not contain.

    ``evidence`` is all the text the answer may draw on: Cortex data labels and passage text. A sentence
    without such a claim is never flagged. Citation markers are ignored, so they cannot add support.
    ``facts`` (default: ``evidence``) is the Cortex-data labels alone. Status claims (submitted, handed in,
    completed, mastered, passed, graded) are checked against it, so a note cannot support a status by its wording.
    """
    low = (evidence or "").lower()
    fact_lines = ((evidence if facts is None else facts) or "").splitlines()
    flagged = []
    for sentence in _CLAIM_SPLIT_RE.split(answer or ""):
        # A bullet marker is not a sentence start, so strip it before the capitalisation test in named_terms.
        claim = _LIST_LEAD_RE.sub("", _CITE_MARK_RE.sub("", sentence)).strip()
        claim = _SOURCE_COUNT_RE.sub(" ", claim)
        if not claim:
            continue
        if _status_claim(claim) and not _status_supported(claim, fact_lines):
            flagged.append(sentence.strip())
            continue
        if _unsupported_achievement(claim, evidence or ""):
            flagged.append(sentence.strip())
            continue
        if not _DATA_CLAIM_RE.search(claim):
            continue
        names = [t.rstrip("s") for t in named_terms(claim) if t.rstrip("s") not in _APP_TERMS]
        if not numbers_match(claim, evidence or "") or not all(t in low for t in names):
            flagged.append(sentence.strip())
    return flagged


__all__ = [
    "MAX_PASSAGE_CHARS",
    "block_sentences",
    "unsupported_data_claims",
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
