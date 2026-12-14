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
# Source: deeptutor/notes/anki_export.py (DeepTutor commit 1961fbe, v1.7.7)
# Modified for Cortex: cards_from_document and cards_from_storage removed
# (Cortex has no CoWriter notebook store); all DeepTutor imports removed;
# deck name is now "Cortex::<deck name>" and tags are "cortex <slug>";
# GUID is "cortex-<card id>-<created_at unix seconds>" so re-imports update
# the same Anki note without an old note being overwritten after SQLite
# reuses a deleted id. ANKI_HEADERS, the regexes, markdown_to_anki_html,
# render_anki_export, _paragraphs and _anki_field are unchanged. See
# NOTICE/LICENSE in this package.
"""Render Cortex flashcards as Anki's tab-separated import text.

The format follows Anki 2.1.55+ header lines so File -> Import creates Basic
notes in a deck named after each note. GUIDs are stable
(``cortex-<card id>-<created_at unix seconds>``), so a later import updates
the same cards instead of duplicating them.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
import html
import re
from typing import Any

ANKI_HEADERS: tuple[str, ...] = (
    "#separator:tab",
    "#html:true",
    "#notetype:Basic",
    "#deck column:3",
    "#tags column:4",
    "#guid column:5",
)

_PROTECTED_SPANS = re.compile(
    r"(?P<fence>```[\s\S]*?```)|(?P<code>`[^`]+`)|"
    r"(?P<block_math>\$\$[\s\S]+?\$\$)|"
    # Inline math follows pandoc: no space just inside either $, and no digit
    # right after the closing one, so "$5 and $10" stays literal text. A body
    # padded with spaces still counts when it reads like math (a \command, ^, _
    # or =), as model output often writes "$ \frac{1}{2} $"; the web renderer
    # accepts these too.
    r"(?P<math>(?<!\$)\$(?:(?![\s$])[^$\n]*?[^\s$]"
    r"|(?=[^$\n]*?(?:\\[A-Za-z]|[\^_=]))[^$\n]+?)\$(?!\d))"
)
_BOLD = re.compile(r"\*\*(.+?)\*\*|__(.+?)__")
_ITALIC = re.compile(
    r"(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)|(?<![A-Za-z0-9_])_(?!_)(.+?)(?<!_)_(?![A-Za-z0-9_])"
)
_CONTROL_CHARS = re.compile(r"[\x00-\x1f\x7f]")
_SLUG_SPLIT = re.compile(r"[^\w]+", flags=re.UNICODE)
_SLOT = re.compile(r"\x00(\d+)\x00")


def deck_name(title: str) -> str:
    """Return the Anki deck name ``Cortex::<deck name>``.

    Args:
        title: Deck name. ``::`` is replaced so it cannot create extra decks.

    Returns:
        A sanitised hierarchical deck name.
    """
    cleaned = _CONTROL_CHARS.sub("", (title or "").strip()) or "Untitled"
    cleaned = cleaned.replace("::", " — ")
    return f"Cortex::{cleaned}"


def note_tags(title: str) -> str:
    """Return space-separated Anki tags for a deck.

    Args:
        title: Deck name, turned into a slug after the ``cortex`` tag.

    Returns:
        ``cortex`` plus an optional deck-name slug.
    """
    slug = _SLUG_SPLIT.sub("-", (title or "").strip())
    slug = re.sub(r"-{2,}", "-", slug).strip("-").lower()
    if not slug or slug == "cortex":
        return "cortex"
    return f"cortex {slug}"


def markdown_to_anki_html(text: str) -> str:
    """Convert card Markdown to minimal HTML Anki can import safely.

    Paragraphs, bold, italic, code, and line breaks are preserved. ``$...$`` /
    ``$$...$$`` become Anki MathJax ``\\(...\\)`` / ``\\[...\\]``. Existing
    markup is escaped so it cannot run as HTML.

    Args:
        text: Flashcard front or back, as stored in Cortex.

    Returns:
        HTML with no raw tab or newline characters.
    """
    if not text:
        return ""
    normalized = text.replace("\r\n", "\n").replace("\r", "\n").replace("\x00", "")
    slots: list[str] = []

    def stash(fragment: str) -> str:
        slots.append(fragment)
        return f"\x00{len(slots) - 1}\x00"

    def protect(match: re.Match[str]) -> str:
        raw = match.group()
        if match.lastgroup == "fence":
            inner = raw[3:-3]
            # The opening fence line holds the optional info string (language),
            # which is not code; the body starts after that line's newline.
            newline = inner.find("\n")
            code = inner[newline + 1 :] if newline != -1 else inner
            body = html.escape(code.strip("\n")).replace("\n", "<br>")
            return stash(f"<pre><code>{body}</code></pre>")
        if match.lastgroup == "code":
            return stash(f"<code>{html.escape(raw[1:-1])}</code>")
        if match.lastgroup == "block_math":
            return stash(rf"\[{html.escape(raw[2:-2].strip())}\]")
        return stash(rf"\({html.escape(raw[1:-1].strip())}\)")

    # Match spans once: code inside math (or math inside code) is literal,
    # never a nested placeholder. NUL is removed above before reserving slots.
    protected = _PROTECTED_SPANS.sub(protect, normalized)
    escaped = html.escape(protected)
    marked = _BOLD.sub(lambda match: f"<b>{match.group(1) or match.group(2)}</b>", escaped)
    marked = _ITALIC.sub(lambda match: f"<i>{match.group(1) or match.group(2)}</i>", marked)
    html_body = _paragraphs(marked)
    html_body = _SLOT.sub(lambda match: slots[int(match.group(1))], html_body)
    return _anki_field(html_body)


def render_anki_export(cards: Sequence[Mapping[str, Any]]) -> str:
    """Render cards as Anki 2.1.55+ tab-separated import text.

    Args:
        cards: Mapping with ``front``, ``back``, ``deck_name`` (or legacy
            ``page_title``), and ``guid`` (or legacy ``card_id``).

    Returns:
        UTF-8 text with header lines, one row per card, and a trailing newline.
    """
    lines = list(ANKI_HEADERS)
    for card in cards:
        title = str(card.get("deck_name") or card.get("page_title") or "")
        front = markdown_to_anki_html(str(card.get("front", "")))
        back = markdown_to_anki_html(str(card.get("back", "")))
        deck = _anki_field(deck_name(title))
        tags = _anki_field(note_tags(title))
        guid_value = card.get("guid")
        if guid_value is None or str(guid_value) == "":
            guid_value = card.get("card_id", "")
        guid = _anki_field(str(guid_value))
        lines.append("\t".join((front, back, deck, tags, guid)))
    return "\n".join(lines) + "\n"


def _paragraphs(text: str) -> str:
    chunks = re.split(r"\n{2,}", text.strip())
    parts = [f"<p>{chunk.replace(chr(10), '<br>')}</p>" for chunk in chunks if chunk != ""]
    return "".join(parts)


def _anki_field(value: str) -> str:
    return value.replace("\t", " ").replace("\r", "").replace("\n", "")
