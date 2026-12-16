"""Readable-content extraction for clipped web pages.

Adapted from DeepTutor (https://github.com/HKUDS/DeepTutor), Apache License 2.0.
Source: ``deeptutor/services/web_source/html_extractor.py`` (v1.7.7, commit
1961fbe). Copyright (c) 2025 Data Intelligence Lab, The University of Hong
Kong. See ``app/services/deeptutor/LICENSE`` and ``app/services/deeptutor/NOTICE``.

Changes for Cortex:
  * Exposed one entry point, :func:`extract_article`, returning an
    ``ExtractedArticle`` value object (title, markdown, plain text, language,
    canonical URL) instead of a ``(title, markdown)`` tuple.
  * Metadata extraction (``og:title``, canonical, language) added.
  * Navigation/sidebar helpers that Cortex does not use were dropped; the
    content scoring, chrome removal and markdown conversion are unchanged in
    behaviour.
  * Regex fallback retained for pages lxml cannot parse.
"""

from __future__ import annotations

import html as _html
import re
from dataclasses import dataclass
from urllib.parse import urljoin, urlparse

import lxml.html as lxml_html  # nosec B410 - HTML parser, not XML

# Tags completely removed before extraction.
_STRIP_TAGS = (
    "script",
    "style",
    "noscript",
    "nav",
    "header",
    "footer",
    "aside",
    "iframe",
    "svg",
    "form",
    "button",
    "input",
    "select",
    "template",
)

# Candidate article roots, scored rather than first-match.
_CONTENT_XPATHS = [
    "//*[@itemprop='articleBody']",
    "//article",
    "//div[contains(@class, 'sl-markdown')]",
    "//div[contains(@class, 'theme-doc-markdown')]",
    "//div[contains(@class, 'markdown-body')]",
    "//div[contains(@class, 'md-content')]",
    "//*[@role='main']",
    "//main",
    "//*[@id='main-content']",
    "//div[contains(@class, 'content')]",
]

# Exact class/id components that identify navigation or page chrome.
_CHROME_NAME_PARTS = frozenset(
    {
        "backtotop",
        "breadcrumb",
        "breadcrumbs",
        "editsection",
        "editthispage",
        "footer",
        "lastupdated",
        "leftsidebar",
        "menu",
        "mobileheader",
        "navbar",
        "navbox",
        "navigation",
        "pagination",
        "printfooter",
        "rightsidebar",
        "search",
        "share",
        "sharing",
        "sidebar",
        "siteheader",
        "skiptocontent",
        "skiplink",
        "social",
        "socialicons",
        "sronly",
        "tableofcontents",
        "themetoggle",
        "toc",
        "toolbar",
    }
)
_CHROME_ROLES = frozenset({"banner", "complementary", "contentinfo", "navigation", "search"})

_WALK_SKIP_TAGS = frozenset(
    {
        "script",
        "style",
        "svg",
        "input",
        "button",
        "form",
        "meta",
        "link",
        "br",
        "hr",
        "img",
    }
)

_LANGUAGE_RE = re.compile(r"^[a-z]{2,3}(?:-[a-z0-9]{1,8})*$")


@dataclass(frozen=True)
class ExtractedArticle:
    """The readable part of a page, plus the metadata Cortex keeps."""

    title: str
    content: str
    text: str
    language: str | None = None
    canonical_url: str | None = None


def _tag_name(el) -> str:
    """Return a lower-case HTML tag, or ``""`` for comments/PIs."""
    tag = getattr(el, "tag", "")
    return tag.lower() if isinstance(tag, str) else ""


def _content_score(el) -> tuple[int, int, int]:
    paragraphs = el.xpath(".//p")
    prose_chars = sum(len(re.sub(r"\s+", " ", row.text_content()).strip()) for row in paragraphs)
    heading_count = len(el.xpath(".//h1 | .//h2 | .//h3 | .//h4 | .//h5 | .//h6"))
    text_chars = len(re.sub(r"\s+", " ", el.text_content()).strip())
    return (prose_chars * 4 + heading_count * 400 + text_chars, prose_chars, heading_count)


def _select_content_element(tree):
    candidates = []
    seen: set[int] = set()
    for xpath in _CONTENT_XPATHS:
        for el in tree.xpath(xpath):
            identity = id(el)
            if identity in seen:
                continue
            seen.add(identity)
            candidates.append(el)
    if candidates:
        return max(candidates, key=_content_score)
    body = tree.xpath("//body")
    return body[0] if body else tree


def _looks_like_chrome(el) -> bool:
    role = str(el.get("role") or "").strip().lower()
    if role in _CHROME_ROLES:
        return True
    names = f"{el.get('class') or ''} {el.get('id') or ''}".lower()
    parts = set(re.findall(r"[a-z0-9]+", names))
    parts.update(re.sub(r"[^a-z0-9]", "", name) for name in names.split())
    return bool(parts & _CHROME_NAME_PARTS)


# Hidden inline styles are decided on parsed values: each declaration's number and unit,
# with comments and !important removed. An element is hidden when any of its declarations
# hides it (the conservative choice for a privacy filter).
# shortcut: inline styles and the hidden attribute only; stylesheet-class hiding (e.g. .sr-only) is not computed, upgrade if clips still keep hidden text.
# shortcut: relative units (%, vw, vh) are estimated at 10px per unit (a 1000px viewport); off-screen means a negative offset of at least 100px.
_OFFSCREEN_PX = 100.0
_CSS_COMMENT_RE = re.compile(r"/\*.*?\*/", re.S)
_IMPORTANT_RE = re.compile(r"!\s*important\s*$", re.I)
_LENGTH_RE = re.compile(
    r"^([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*(px|em|rem|pt|pc|in|cm|mm|q|ex|ch|vw|vh|%)?$",
    re.I,
)
_PX_PER_UNIT = {
    "": 1.0, "px": 1.0, "em": 16.0, "rem": 16.0, "pt": 96 / 72, "pc": 16.0,
    "in": 96.0, "cm": 96 / 2.54, "mm": 96 / 25.4, "q": 96 / 101.6, "ex": 8.0, "ch": 8.0,
    "vw": 10.0, "vh": 10.0, "%": 10.0,
}


def _px(value: str) -> float | None:
    """A CSS length in px, or None when the value is not a plain length."""
    m = _LENGTH_RE.match(value.strip())
    if m is None:
        return None
    return float(m.group(1)) * _PX_PER_UNIT[(m.group(2) or "").lower()]


def _declarations(style: str):
    css = _CSS_COMMENT_RE.sub("", style)
    for chunk in css.split(";"):
        name, sep, value = chunk.partition(":")
        if sep:
            yield name.strip().lower(), _IMPORTANT_RE.sub("", value.strip()).strip().lower()


def _declaration_hides(name: str, value: str) -> bool:
    if name == "display":
        return value == "none"
    if name == "visibility":
        return value in ("hidden", "collapse")
    if name in ("width", "height", "max-width", "max-height", "font-size", "opacity"):
        return _px(value) == 0.0
    if name in ("left", "top", "text-indent"):
        px = _px(value)
        return px is not None and px <= -_OFFSCREEN_PX
    if name == "color":
        return value == "transparent"
    if name == "clip":
        m = re.search(r"rect\(([^)]*)\)", value)
        if m is None:
            return False
        parts = [p for p in re.split(r"[\s,]+", m.group(1).strip()) if p]
        return len(parts) == 4 and all(_px(p) == 0.0 for p in parts)
    if name == "clip-path":
        m = re.search(r"inset\(\s*(\d+(?:\.\d+)?)%", value)
        return m is not None and float(m.group(1)) >= 50
    return False


def _style_hides(style: str) -> bool:
    return any(_declaration_hides(name, value) for name, value in _declarations(style))


def _is_hidden(el) -> bool:
    return el.get("hidden") is not None or _style_hides(el.get("style") or "")


def _remove_element(el) -> None:
    parent = el.getparent()
    if parent is not None:
        if el.tail:
            previous = el.getprevious()
            if previous is not None:
                previous.tail = (previous.tail or "") + el.tail
            else:
                parent.text = (parent.text or "") + el.tail
        parent.remove(el)


def _normalise_whitespace(value: str) -> str:
    return re.sub(r"\s+", " ", _html.unescape(value or "")).strip()


def _meta_content(tree, *, property_name: str | None = None, name: str | None = None) -> str:
    for meta in tree.xpath("//meta"):
        prop = (meta.get("property") or "").strip().lower()
        meta_name = (meta.get("name") or "").strip().lower()
        if property_name and prop == property_name.lower():
            return _normalise_whitespace(meta.get("content") or "")
        if name and meta_name == name.lower():
            return _normalise_whitespace(meta.get("content") or "")
    return ""


def _normalise_language(value: str | None) -> str | None:
    candidate = _normalise_whitespace(value or "").split(",")[0].split(";")[0].strip().lower()
    if not candidate:
        return None
    if not _LANGUAGE_RE.match(candidate):
        return None
    return candidate[:20]


def _extract_metadata(tree, base_url: str) -> tuple[str, str | None, str | None]:
    """Return (title, language, canonical URL) before chrome is removed."""
    title = _meta_content(tree, property_name="og:title")
    if not title:
        title_nodes = tree.xpath("//title/text()")
        if title_nodes:
            title = _normalise_whitespace(str(title_nodes[0]))
    if not title:
        title = _meta_content(tree, name="title")

    language = None
    if isinstance(tree.tag, str) and tree.tag.lower() == "html":
        language = _normalise_language(tree.get("lang") or tree.get("xml:lang"))
    if not language:
        language = _normalise_language(_meta_content(tree, name="language"))
    if not language:
        language = _normalise_language(_meta_content(tree, name="content-language"))
    if not language:
        for meta in tree.xpath("//meta[@http-equiv]"):
            if (meta.get("http-equiv") or "").strip().lower() == "content-language":
                language = _normalise_language(meta.get("content"))
                if language:
                    break

    canonical = ""
    for link in tree.xpath("//link[@href]"):
        rel = (link.get("rel") or "").lower()
        if "canonical" in rel.split():
            href = (link.get("href") or "").strip()
            if href:
                canonical = urljoin(base_url, href) if base_url else href
                break
    return title, language, canonical or None


def extract_article(raw_html: str, base_url: str = "") -> ExtractedArticle:
    """Extract title, readable markdown/text, language and canonical URL.

    Tolerates malformed HTML (lxml recover mode plus a regex fallback) and
    returns empty values rather than raising when nothing readable exists.
    """
    title = ""
    language = None
    canonical = None
    content = ""
    text = ""

    try:
        tree = lxml_html.fromstring(raw_html)
    except Exception:  # noqa: BLE001 — malformed/empty payload
        tree = None
    parsed_ok = tree is not None

    if tree is not None:
        try:
            title, language, canonical = _extract_metadata(tree, base_url)
            content_el = _select_content_element(tree)

            for tag in _STRIP_TAGS:
                for el in content_el.xpath(f".//{tag}"):
                    _remove_element(el)
            for el in content_el.xpath(".//*[@aria-hidden='true']"):
                _remove_element(el)
            for el in content_el.xpath(".//*[@hidden or @style]"):
                if _is_hidden(el):
                    _remove_element(el)
            for el in content_el.xpath(".//*"):
                if _looks_like_chrome(el):
                    _remove_element(el)

            text = re.sub(r"[ \t]+", " ", content_el.text_content() or "")
            text = re.sub(r"\n{3,}", "\n\n", text).strip()
            content = _clean_markdown(
                _element_to_markdown(content_el, base_url=base_url)
            )
        except Exception:  # noqa: BLE001 — defensive: fall through to regex
            content = ""
            text = ""

    if not parsed_ok:
        fallback_title, fallback_text = _fallback_extract(raw_html)
        title = title or fallback_title
        text = fallback_text
        content = fallback_text

    title = _normalise_whitespace(title)
    if not title:
        h1 = re.search(r"<h1[^>]*>(.*?)</h1>", raw_html, re.I | re.S)
        if h1:
            title = _normalise_whitespace(re.sub(r"<[^>]+>", " ", h1.group(1)))

    if title and content and not content.lstrip().startswith("#"):
        content = f"# {title}\n\n{content}"

    return ExtractedArticle(
        title=title[:500],
        content=content.strip(),
        text=text.strip(),
        language=language,
        canonical_url=canonical,
    )


def _fallback_extract(raw_html: str) -> tuple[str, str]:
    """Regex text fallback for payloads lxml cannot parse."""
    title = ""
    match = re.search(r"<title[^>]*>(.*?)</title>", raw_html, re.I | re.S)
    if match:
        title = _normalise_whitespace(re.sub(r"<[^>]+>", " ", match.group(1)))

    text = re.sub(
        r"(?is)<(script|style|noscript|template|head|title)[^>]*>.*?</\1>", " ", raw_html
    )
    text = re.sub(r"(?s)<![^>]*>", " ", text)
    text = re.sub(r"(?i)<br\s*/?>", "\n", text)
    text = re.sub(r"(?i)</(p|div|li|h[1-6]|tr|section|article|blockquote|pre)>", "\n", text)
    text = re.sub(r"<[^>]+>", " ", text)
    text = _html.unescape(text)
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return title, text.strip()


def _pre_to_text(el) -> str:
    """Extract text from a <pre>, preserving line wrappers used by doc sites."""
    line_els = el.xpath(
        ".//div[contains(@class, 'ec-line')]"
        " | .//div[contains(@class, 'code-line')]"
        " | .//span[contains(@class, 'line')]"
    )
    if line_els:
        return "\n".join(le.text_content() for le in line_els)

    parts: list[str] = []

    def _walk_pre(node) -> None:
        if node.text:
            parts.append(node.text)
        for child in node:
            tag = _tag_name(child)
            if tag == "br":
                parts.append("\n")
            elif tag and tag not in _STRIP_TAGS:
                _walk_pre(child)
            if child.tail:
                parts.append(child.tail)

    _walk_pre(el)
    return "".join(parts)


def _element_to_markdown(el, base_url: str = "") -> str:
    """Recursively convert an lxml element to markdown."""
    parts: list[str] = []

    if el.text:
        parts.append(el.text)

    for child in el:
        tag = _tag_name(child)
        if not tag:
            if child.tail:
                parts.append(child.tail)
            continue
        if tag in _STRIP_TAGS:
            if child.tail:
                parts.append(child.tail)
            continue

        text = _element_to_markdown(child, base_url=base_url)

        if tag in ("h1", "h2", "h3", "h4", "h5", "h6"):
            level = int(tag[1])
            heading_text = _normalise_whitespace(child.text_content())
            heading_text = re.sub(r"\s*Section titled.*$", "", heading_text).strip()
            parts.append(f"\n\n{'#' * level} {heading_text}\n\n")
        elif tag == "p":
            parts.append(f"\n\n{text}\n\n")
        elif tag == "pre":
            code = _pre_to_text(child)
            lang = child.get("data-language", "") or ""
            if not lang:
                classes = child.get("class", "") or " ".join(
                    c.get("class", "") or "" for c in child.iterchildren()
                )
                for match in re.finditer(r"(?:language-|lang-)(\w+)", classes):
                    lang = match.group(1)
                    break
            parts.append(f"\n\n```{lang}\n{code.strip()}\n```\n\n")
        elif tag == "code":
            code_text = child.text_content().strip()
            parts.append(f"`{code_text}`" if code_text else text)
        elif tag in ("ul", "ol"):
            items = _list_to_markdown(child, ordered=(tag == "ol"), base_url=base_url)
            parts.append(f"\n\n{items}\n\n")
        elif tag == "blockquote":
            quoted = "\n".join(f"> {line}" for line in text.strip().split("\n"))
            parts.append(f"\n\n{quoted}\n\n")
        elif tag == "hr":
            parts.append("\n\n---\n\n")
        elif tag == "br":
            parts.append("\n")
        elif tag == "table":
            table_md = _table_to_markdown(child)
            if table_md:
                parts.append(f"\n\n{table_md}\n\n")
        elif tag == "a":
            href = child.get("href", "")
            link_text = child.text_content().strip()
            if href and link_text and not href.startswith("#"):
                href = _normalise_captured_url(href, base_url)
                parts.append(f"[{link_text}]({href})")
            elif link_text:
                parts.append(link_text)
        elif tag in ("strong", "b"):
            strong_text = child.text_content().strip()
            if strong_text:
                parts.append(f"**{strong_text}**")
        elif tag in ("em", "i"):
            em_text = child.text_content().strip()
            if em_text:
                parts.append(f"*{em_text}*")
        elif tag == "img":
            alt = child.get("alt", "")
            src = child.get("src", "")
            if src:
                src = _normalise_captured_url(src, base_url)
                parts.append(f"![{alt}]({src})")
        else:
            parts.append(text)

        if child.tail:
            parts.append(child.tail)

    return "".join(parts)


def _normalise_captured_url(value: str, base_url: str) -> str:
    candidate = str(value or "").strip()
    if not candidate or candidate.startswith("#") or not base_url:
        return candidate
    parsed = urlparse(candidate)
    if parsed.scheme and parsed.scheme.lower() not in {"http", "https"}:
        return candidate
    return urljoin(base_url, candidate)


def _list_to_markdown(el, ordered: bool = False, base_url: str = "") -> str:
    lines: list[str] = []
    index = 0
    for child in el:
        if _tag_name(child) == "li":
            index += 1
            prefix = f"{index}. " if ordered else "- "
            item = _element_to_markdown(child, base_url=base_url).strip()
            lines.append(f"{prefix}{item.replace(chr(10), chr(10) + '  ')}")
    return "\n".join(lines)


def _table_to_markdown(el) -> str:
    rows = []
    for tr in el.xpath(".//tr"):
        cells = []
        for cell in tr.xpath(".//td | .//th"):
            cells.append(cell.text_content().strip().replace("|", "\\|"))
        if cells:
            rows.append("| " + " | ".join(cells) + " |")
    if not rows:
        return ""
    header_cols = rows[0].count("|") - 1
    separator = "| " + " | ".join(["---"] * header_cols) + " |"
    rows.insert(1, separator)
    return "\n".join(rows)


def _clean_markdown(md: str) -> str:
    md = _html.unescape(md)
    lines = [line.rstrip() for line in md.split("\n")]
    md = "\n".join(lines)
    md = re.sub(r"\n{3,}", "\n\n", md)
    return md.strip()


__all__ = ["ExtractedArticle", "extract_article"]
