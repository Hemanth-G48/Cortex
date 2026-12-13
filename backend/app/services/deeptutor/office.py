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
# Source: deeptutor/utils/document_extractor.py and
# deeptutor/utils/document_images.py (DeepTutor commit 1961fbe, v1.7.7)
# Modified for Cortex: only the PowerPoint/Excel/Word OOXML text readers and
# their helpers were copied; DeepTutor error classes replaced with Cortex's
# NoExtractableTextError; no python-pptx/openpyxl/PyMuPDF code paths.
# See LICENSE/NOTICE in this package.
"""Office (OOXML) text readers adapted from DeepTutor for Cortex.

Reads .docx / .pptx / .xlsx packages with the standard library plus
defusedxml — no python-pptx, openpyxl or PyMuPDF. Bytes in, text out;
corrupt packages raise ``NoExtractableTextError``.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, Iterator
import io
import posixpath
import re
from typing import Any
import zipfile

from app.services.text_extractor import NoExtractableTextError

MATH_NS = "http://schemas.openxmlformats.org/officeDocument/2006/math"


def _local_name(tag: str) -> str:
    return tag.rsplit("}", 1)[-1] if "}" in tag else tag


def _open_ooxml(data: bytes, filename: str) -> zipfile.ZipFile:
    try:
        return zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile as exc:
        raise NoExtractableTextError(f"{filename}: failed to open Office ZIP package ({exc})") from exc

def _parse_xml_member(zf: zipfile.ZipFile, member: str, filename: str) -> Any | None:
    try:
        raw = zf.read(member)
    except KeyError:
        return None
    from defusedxml import ElementTree as DefusedElementTree
    from defusedxml.common import DefusedXmlException

    try:
        return DefusedElementTree.fromstring(raw)
    except (DefusedElementTree.ParseError, DefusedXmlException) as exc:
        raise NoExtractableTextError(f"{filename}: failed to parse {member} ({exc})") from exc

def _collect_ooxml_text(node: Any) -> str:
    parts: list[str] = []
    for child in node.iter():
        name = _local_name(child.tag)
        if name == "t" and child.text:
            parts.append(child.text)
        elif name == "tab":
            parts.append("\t")
        elif name in {"br", "cr"}:
            parts.append("\n")
    return "".join(parts).strip()

def _extract_paragraph_text(
    root: Any, *, renderer: Callable[[Any], str] = _collect_ooxml_text
) -> list[str]:
    paragraphs: list[str] = []
    for node in root.iter():
        if _local_name(node.tag) != "p":
            continue
        text = renderer(node).strip()
        if text:
            paragraphs.append(text)
    if paragraphs:
        return paragraphs
    text = renderer(root).strip()
    return [text] if text else []

def _extract_docx_ooxml(data: bytes, filename: str) -> str:
    with _open_ooxml(data, filename) as zf:
        names = zf.namelist()
        content_members = ["word/document.xml"]
        content_members.extend(
            sorted(
                name
                for name in names
                if re.match(r"word/(header|footer|footnotes|endnotes|comments)\d*\.xml$", name)
            )
        )

        chunks: list[str] = []
        for member in content_members:
            root = _parse_xml_member(zf, member, filename)
            if root is None:
                continue
            for paragraph in docx_paragraphs(root):
                text = render_docx_text(paragraph, nested_paragraphs=False).strip()
                if text:
                    chunks.append(text)
        return "\n\n".join(chunks)

def _xlsx_string_item_text(node: Any) -> str:
    """Text of a SpreadsheetML string item (``<si>`` or ``<is>``).

    Only the plain ``<t>`` and rich-text ``<r><t>`` runs are cell text.
    ``<rPh>`` runs hold phonetic readings (furigana) for East Asian text and
    are not part of the value, matching what openpyxl and Excel show.
    """
    parts: list[str] = []
    for child in node:
        name = _local_name(child.tag)
        if name == "t":
            parts.append(child.text or "")
        elif name == "r":
            parts.extend(sub.text or "" for sub in child if _local_name(sub.tag) == "t")
    return "".join(parts).strip()

def _xlsx_shared_strings(zf: zipfile.ZipFile, filename: str) -> list[str]:
    root = _parse_xml_member(zf, "xl/sharedStrings.xml", filename)
    if root is None:
        return []
    strings: list[str] = []
    for node in root:
        if _local_name(node.tag) != "si":
            continue
        strings.append(_xlsx_string_item_text(node))
    return strings

def _xlsx_sheet_names(zf: zipfile.ZipFile, filename: str) -> dict[str, str] | None:
    """Resolve worksheet parts and titles in workbook order, when available."""
    root = _parse_xml_member(zf, "xl/workbook.xml", filename)
    rels = _parse_xml_member(zf, "xl/_rels/workbook.xml.rels", filename)
    if root is None or rels is None:
        return None
    targets = {
        node.get("Id"): node.get("Target", "")
        for node in rels
        if _local_name(node.tag) == "Relationship" and node.get("TargetMode") != "External"
    }
    members = set(zf.namelist())
    out: dict[str, str] = {}
    for node in root.iter():
        if _local_name(node.tag) != "sheet":
            continue
        rid = node.get("{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id")
        target = targets.get(rid, "")
        if not target:
            continue
        member = posixpath.normpath(
            target.lstrip("/") if target.startswith("/") else f"xl/{target}"
        )
        if member in members:
            out[member] = node.get("name") or f"sheet{len(out) + 1}"
    return out

def _xlsx_cell_text(cell: Any, shared_strings: list[str]) -> str:
    cell_type = cell.attrib.get("t", "")
    if cell_type == "inlineStr":
        return "".join(
            _xlsx_string_item_text(child) for child in cell if _local_name(child.tag) == "is"
        )

    value = ""
    for child in cell:
        if _local_name(child.tag) == "v":
            value = child.text or ""
            break

    if cell_type == "s":
        try:
            return shared_strings[int(value)]
        except (ValueError, IndexError):
            return value
    return value

def _extract_xlsx_ooxml(data: bytes, filename: str) -> str:
    with _open_ooxml(data, filename) as zf:
        shared_strings = _xlsx_shared_strings(zf, filename)
        sheet_names = _xlsx_sheet_names(zf, filename)
        if sheet_names is None:
            # Keep best-effort extraction for archives without workbook metadata.
            sheet_members = sorted(
                (name for name in zf.namelist() if re.match(r"xl/worksheets/sheet\d+\.xml$", name)),
                key=lambda name: [
                    int(part) if part.isdigit() else part for part in re.split(r"(\d+)", name)
                ],
            )
            sheet_names = {member: f"sheet{index}" for index, member in enumerate(sheet_members, 1)}

        sheets: list[str] = []
        for member, sheet_name in sheet_names.items():
            root = _parse_xml_member(zf, member, filename)
            if root is None:
                continue
            rows: list[str] = []
            for row in root.iter():
                if _local_name(row.tag) != "row":
                    continue
                cells: list[str] = []
                for cell in row:
                    if _local_name(cell.tag) != "c":
                        continue
                    reference = re.fullmatch(r"([A-Za-z]{1,3})[1-9]\d*", cell.get("r", ""))
                    column = 0
                    if reference:
                        for letter in reference.group(1).upper():
                            column = column * 26 + ord(letter) - ord("A") + 1
                    text = _xlsx_cell_text(cell, shared_strings)
                    # XFD is the final Excel column. Invalid/missing references
                    # keep the legacy sequential fallback without huge padding.
                    if 1 <= column <= 16384:
                        cells.extend([""] * max(0, column - len(cells)))
                        cells[column - 1] = text
                    else:
                        cells.append(text)
                row_text = "\t".join(cells)
                if row_text.strip():
                    rows.append(row_text)
            if rows:
                sheets.append(f"--- Sheet: {sheet_name} ---\n" + "\n".join(rows))
        return "\n\n".join(sheets)

def _pptx_ooxml_lines(node: Any) -> Iterable[str]:
    """Preserve slide paragraphs and the column position of table cells."""
    name = _local_name(node.tag)
    if name == "tbl":
        for row in node:
            if _local_name(row.tag) == "tr":
                cells = [
                    "\n".join(_extract_paragraph_text(cell)).strip()
                    for cell in row
                    if _local_name(cell.tag) == "tc"
                ]
                if any(cells):
                    yield "\t".join(cells).rstrip("\t")
    elif name == "p":
        text = _collect_ooxml_text(node)
        if text:
            yield text
    else:
        for child in node:
            yield from _pptx_ooxml_lines(child)

def _extract_pptx_ooxml(data: bytes, filename: str) -> str:
    with _open_ooxml(data, filename) as zf:
        slide_members = ordered_pptx_slide_members(zf)
        slides: list[str] = []
        for index, member in enumerate(slide_members, 1):
            root = _parse_xml_member(zf, member, filename)
            if root is None:
                continue
            paragraphs = list(_pptx_ooxml_lines(root)) or _extract_paragraph_text(root)
            if paragraphs:
                slides.append(f"--- Slide {index} ---\n" + "\n".join(paragraphs))
        return "\n\n".join(slides)

def _namespace(tag: Any) -> str:
    """Return the namespace URI from an ElementTree expanded tag."""
    if isinstance(tag, str) and tag.startswith("{") and "}" in tag:
        return tag[1:].split("}", 1)[0]
    return ""

def _parse_xml(raw: bytes) -> Any:
    from defusedxml import ElementTree as DefusedElementTree

    return DefusedElementTree.fromstring(raw)

def _child_with_local_name(node: Any, name: str) -> Any | None:
    """Return the first direct child whose expanded tag has *name*."""
    return next((child for child in node if _local_name(child.tag) == name), None)

def _attribute_with_local_name(node: Any, name: str) -> str:
    """Read an attribute without coupling the parser to an OOXML prefix."""
    for key, value in node.attrib.items():
        if _local_name(key) == name:
            return str(value)
    return ""

def _omml_leaf_text(node: Any) -> str:
    """Flatten only math leaves, for an explicit unsupported-node warning."""
    return "".join(
        child.text or ""
        for child in node.iter()
        if _namespace(child.tag) == MATH_NS and _local_name(child.tag) == "t"
    ).strip()

def _omml_children(node: Any) -> str:
    return "".join(_render_omml(child) for child in node)

def _omml_argument(node: Any, name: str) -> str:
    child = _child_with_local_name(node, name)
    return _render_omml(child).strip() if child is not None else ""

def _omml_property(node: Any, property_name: str, value_name: str, default: str = "") -> str:
    """Return one ``m:val``-style value from a direct OMML property child."""
    properties = _child_with_local_name(node, property_name)
    value_node = _child_with_local_name(properties, value_name) if properties is not None else None
    return _attribute_with_local_name(value_node, "val") if value_node is not None else default

def _math_atom(text: str, *, script_operand: bool = False) -> str:
    """Parenthesise a compound operand while leaving simple atoms readable."""
    text = text.strip()
    if not text:
        return "?"
    if script_operand and ("^" in text or "_" in text):
        return f"({text})"
    if re.fullmatch(r"[\w.]+(?:_[\w.]+)?(?:\^[\w.]+)?", text, flags=re.UNICODE):
        return text
    root = re.fullmatch(r"(?:sqrt|root)(\(.*\))", text)
    grouped = root.group(1) if root else text
    if grouped.startswith(("(", "[")):
        opening, closing = ("(", ")") if grouped[0] == "(" else ("[", "]")
        depth = 0
        for index, char in enumerate(grouped):
            if char == opening:
                depth += 1
            elif char == closing:
                depth -= 1
                if depth == 0:
                    if index == len(grouped) - 1:
                        return text
                    break
    return f"({text})"

def _render_omml(node: Any) -> str:
    """Render a supported Office Math subtree as unambiguous plain math.

    This intentionally produces model-readable text rather than presentation
    markup. Unsupported structural nodes are labelled with their leaf content
    so a formula can never silently turn into a different, plausible problem.
    """
    if node is None:
        return ""
    name = _local_name(node.tag)
    if _namespace(node.tag) != MATH_NS:
        return "".join(render_docx_text(child) for child in node)

    if name == "t":
        return node.text or ""
    if name.endswith("Pr") or name in {"ctrlPr", "degHide"}:
        return ""
    if name in {
        "oMath",
        "r",
        "e",
        "num",
        "den",
        "sup",
        "sub",
        "deg",
        "lim",
        "fName",
    }:
        return _omml_children(node)

    if name == "oMathPara":
        expression = _omml_children(node).strip()
        return f"\n{expression}\n" if expression else ""

    if name == "f":
        numerator = _omml_argument(node, "num")
        denominator = _omml_argument(node, "den")
        return f"{_math_atom(numerator)}/{_math_atom(denominator)}"

    if name == "sSup":
        base = _omml_argument(node, "e")
        exponent = _omml_argument(node, "sup")
        return (
            f"{_math_atom(base, script_operand=True)}^{_math_atom(exponent, script_operand=True)}"
        )

    if name == "sSub":
        base = _omml_argument(node, "e")
        subscript = _omml_argument(node, "sub")
        return (
            f"{_math_atom(base, script_operand=True)}_{_math_atom(subscript, script_operand=True)}"
        )

    if name == "sSubSup":
        base = _omml_argument(node, "e")
        subscript = _omml_argument(node, "sub")
        exponent = _omml_argument(node, "sup")
        return f"{_math_atom(base, script_operand=True)}_{_math_atom(subscript, script_operand=True)}^{_math_atom(exponent, script_operand=True)}"

    if name == "rad":
        expression = _omml_argument(node, "e")
        degree = _omml_argument(node, "deg")
        properties = _child_with_local_name(node, "radPr")
        degree_hidden = (
            _child_with_local_name(properties, "degHide") if properties is not None else None
        )
        hidden_value = (
            _attribute_with_local_name(degree_hidden, "val").lower()
            if degree_hidden is not None
            else ""
        )
        if not degree or hidden_value in {"1", "true", "on"}:
            return f"sqrt({expression or '?'})"
        return f"root({degree}, {expression or '?'})"

    if name == "d":
        begin = _omml_property(node, "dPr", "begChr", "(")
        end = _omml_property(node, "dPr", "endChr", ")")
        separator = _omml_property(node, "dPr", "sepChr", "|")
        expressions = [
            _render_omml(child).strip() for child in node if _local_name(child.tag) == "e"
        ]
        content = separator.join(expression for expression in expressions if expression)
        return f"{begin}{content}{end}"

    flattened = _omml_leaf_text(node) or name
    return f"[unsupported equation: {flattened}]"

def render_docx_text(node: Any, *, nested_paragraphs: bool = True) -> str:
    """Render text below one DOCX node without flattening OMML structure.

    With
    ``nested_paragraphs=False`` a paragraph inside ``node``, such as a text
    box's, is left out: the caller reads it as a paragraph of its own.
    """
    name = _local_name(node.tag)
    namespace = _namespace(node.tag)
    if namespace == MATH_NS:
        return _render_omml(node)
    if name == "t":
        return node.text or ""
    if name == "tab":
        return "\t"
    if name in {"br", "cr"}:
        return "\n"
    return "".join(
        render_docx_text(child, nested_paragraphs=nested_paragraphs)
        for child in _docx_children(node)
        if nested_paragraphs or _local_name(child.tag) != "p"
    )

def _docx_children(node: Any) -> Iterator[Any]:
    """Select one readable representation and skip tracked deletions and move origins."""
    if _local_name(node.tag) == "AlternateContent":
        fallback = None
        for child in node:
            name = _local_name(child.tag)
            if name == "Choice" and any(
                (_local_name(item.tag) == "t" and item.text) or _local_name(item.tag) == "blip"
                for item in child.iter()
            ):
                yield child
                return
            if name == "Fallback":
                fallback = child
        if fallback is not None:
            yield fallback
        return
    yield from (child for child in node if _local_name(child.tag) not in {"moveFrom", "del"})

def docx_paragraphs(root: Any) -> Iterator[Any]:
    """Iterate paragraphs, including text boxes, in the visible document."""
    return (node for node in _docx_walk(root, into_paragraphs=True) if _local_name(node.tag) == "p")

def _docx_walk(node: Any, *, into_paragraphs: bool) -> Iterator[Any]:
    """Yield ``node`` and its descendants in document order.

    With
    ``into_paragraphs=False`` the walk does not enter a paragraph nested
    inside ``node``: a text box's paragraphs sit inside the body paragraph
    that anchors the box, and are emitted as paragraphs of their own.
    """
    yield node
    for child in _docx_children(node):
        if _local_name(child.tag) == "p" and not into_paragraphs:
            continue
        yield from _docx_walk(child, into_paragraphs=into_paragraphs)

def _office_rels(zf: zipfile.ZipFile, rels_member: str) -> dict[str, str]:
    """rId → normalised archive path for internal media targets."""
    try:
        raw = zf.read(rels_member)
    except KeyError:
        return {}
    try:
        root = _parse_xml(raw)
    except Exception:
        return {}
    base = posixpath.dirname(posixpath.dirname(rels_member))  # …/word/_rels → …/word
    targets: dict[str, str] = {}
    for node in root.iter():
        if _local_name(node.tag) != "Relationship":
            continue
        if (node.get("TargetMode") or "").lower() == "external":
            continue
        rid = node.get("Id") or ""
        target = node.get("Target") or ""
        if rid and target:
            targets[rid] = posixpath.normpath(posixpath.join(base, target))
    return targets

_SLIDE_MEMBER_PATTERN = re.compile(r"ppt/slides/slide\d+\.xml")

def _natural_slide_key(name: str) -> list[int]:
    digits = re.findall(r"\d+", posixpath.basename(name))
    return [int(digits[0])] if digits else [0]

def ordered_pptx_slide_members(zf: zipfile.ZipFile) -> list[str]:
    """Resolve slide parts in presentation order, with a metadata-free fallback."""
    names = set(zf.namelist())
    try:
        root = _parse_xml(zf.read("ppt/presentation.xml"))
    except Exception:
        root = None
    if root is not None and _local_name(root.tag) == "presentation":
        slide_ids = [node for node in root.iter() if _local_name(node.tag) == "sldId"]
        if not slide_ids:
            return []
        rels_member = "ppt/_rels/presentation.xml.rels"
        try:
            # An empty mapping can mean valid-but-unresolved relationships or
            # unreadable metadata. Only unreadable metadata permits fallback.
            _parse_xml(zf.read(rels_member))
        except Exception:
            pass
        else:
            targets = _office_rels(zf, rels_member)
            ordered: list[str] = []
            for node in slide_ids:
                rid = node.get(
                    "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"
                )
                target = targets.get(rid or "", "").lstrip("/")
                if target in names:
                    ordered.append(target)
            return ordered
    # Keep best-effort extraction for older/minimal archives without usable
    # presentation metadata, rather than requiring python-pptx to read them.
    return sorted(
        (name for name in names if _SLIDE_MEMBER_PATTERN.fullmatch(name)),
        key=_natural_slide_key,
    )

def extract_docx_text(data: bytes, filename: str = "document.docx") -> str:
    """Text of a .docx package (paragraphs and tables, in order)."""
    return _extract_docx_ooxml(data, filename)


def extract_xlsx_text(data: bytes, filename: str = "workbook.xlsx") -> str:
    """Text of an .xlsx package (sheets in workbook order)."""
    return _extract_xlsx_ooxml(data, filename)


def extract_pptx_text(data: bytes, filename: str = "slides.pptx") -> str:
    """Text of a .pptx package (slides in presentation order)."""
    return _extract_pptx_ooxml(data, filename)


__all__ = [
    "extract_docx_text",
    "extract_xlsx_text",
    "extract_pptx_text",
    "ordered_pptx_slide_members",
]
