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
# Source of the readers under test: deeptutor/utils/document_extractor.py and
# deeptutor/utils/document_images.py (DeepTutor commit 1961fbe, v1.7.7),
# adapted into app/services/deeptutor/office.py. See LICENSE/NOTICE there.
"""Office readers (pptx/xlsx/docx) acceptance tests.

Built with ``zipfile``/``python-docx`` only (no python-pptx/openpyxl):
slides extract in presentation order with ``--- Slide N ---`` headers, an
uploaded .pptx is found by KB keyword search, and a broken .pptx marks the
document failed without crashing the upload.
"""
from __future__ import annotations

import io
import os
import tempfile
import zipfile

import pytest

from app.services.text_extractor import NoExtractableTextError, extract

AUTH = "Authorization"
PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation"


def _slide_xml(text: str) -> str:
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
        'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
        "<p:cSld><p:sp><p:txBody><a:p><a:r><a:t>"
        + text
        + "</a:t></a:r></a:p></p:txBody></p:sp></p:cSld></p:sld>"
    )


def _pptx_bytes(slides: list[str]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        for i, text in enumerate(slides, 1):
            zf.writestr(f"ppt/slides/slide{i}.xml", _slide_xml(text))
    return buf.getvalue()


def _xlsx_bytes() -> bytes:
    wb = (
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        '<sheets><sheet name="Results" sheetId="1" r:id="rId1"/></sheets></workbook>'
    )
    wbrels = (
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" '
        'Target="worksheets/sheet1.xml"/></Relationships>'
    )
    ss = (
        '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        "<si><t>Name</t></si><si><t>Score</t></si><si><t>Ana</t></si></sst>"
    )
    sh = (
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>'
        '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>'
        '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>42</v></c></row>'
        "</sheetData></worksheet>"
    )
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("xl/workbook.xml", wb)
        zf.writestr("xl/_rels/workbook.xml.rels", wbrels)
        zf.writestr("xl/sharedStrings.xml", ss)
        zf.writestr("xl/worksheets/sheet1.xml", sh)
    return buf.getvalue()


def _write_tmp(data: bytes, suffix: str) -> str:
    f = tempfile.NamedTemporaryFile(delete=False, suffix=suffix)
    f.write(data)
    f.close()
    return f.name


def _signup(client, uname="office-user", email="office@test.com"):
    resp = client.post(
        "/api/auth/signup",
        json={"name": "Office", "username": uname, "email": email,
              "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["token"]


class TestPptxExtraction:
    def test_slides_in_presentation_order_with_headers(self):
        path = _write_tmp(_pptx_bytes([
            "Photosynthesis converts sunlight into chemical energy.",
            "Chlorophyll absorbs blue and red light.",
        ]), ".pptx")
        try:
            result = extract(path, "pptx")
        finally:
            os.unlink(path)
        assert "--- Slide 1 ---" in result
        assert "--- Slide 2 ---" in result
        assert result.index("Photosynthesis") < result.index("Chlorophyll")

    def test_broken_pptx_raises_no_extractable_text(self):
        path = _write_tmp(b"this is not a zip file at all", ".pptx")
        try:
            with pytest.raises(NoExtractableTextError):
                extract(path, "pptx")
        finally:
            os.unlink(path)


class TestXlsxExtraction:
    def test_sheet_text_with_values(self):
        path = _write_tmp(_xlsx_bytes(), ".xlsx")
        try:
            result = extract(path, "xlsx")
        finally:
            os.unlink(path)
        assert "--- Sheet: Results ---" in result
        assert "Ana" in result
        assert "42" in result


class TestDocxTables:
    def test_docx_keeps_table_cells(self):
        from docx import Document

        doc = Document()
        doc.add_paragraph("Body paragraph text.")
        table = doc.add_table(rows=1, cols=2)
        table.rows[0].cells[0].text = "TableCellAlpha"
        table.rows[0].cells[1].text = "TableCellBeta"
        path = _write_tmp(b"", ".docx")
        doc.save(path)
        try:
            result = extract(path, "docx")
        finally:
            os.unlink(path)
        assert "Body paragraph" in result
        assert "TableCellAlpha" in result
        assert "TableCellBeta" in result


class TestUploadAcceptance:
    def test_uploaded_pptx_found_by_kb_search(self, client):
        token = _signup(client)
        deck = _pptx_bytes([
            "Introduction to quantum tunnelling experiments.",
            "The zephyrin catalyst accelerates the reaction pathway.",
        ])
        resp = client.post(
            "/api/kb/documents/upload",
            files={"file": ("deck.pptx", deck, PPTX_MIME)},
            headers={AUTH: f"Bearer {token}"},
        )
        assert resp.status_code == 201, resp.text
        doc = resp.json()["document"]
        assert doc["doc_type"] == "pptx"
        assert doc["status"] == "unchanged"

        search = client.get(
            "/api/kb/search", params={"q": "zephyrin", "mode": "keyword"},
            headers={AUTH: f"Bearer {token}"},
        )
        assert search.status_code == 200, search.text
        assert search.json()["total"] >= 1

    def test_broken_pptx_marks_document_failed_without_crashing(self, client):
        token = _signup(client, "broken-user", "broken@test.com")
        # Starts with the PK magic so the upload sniff passes, but is not a
        # readable ZIP package — extraction must fail softly.
        resp = client.post(
            "/api/kb/documents/upload",
            files={"file": ("broken.pptx", b"PK-not-a-real-zip-archive", PPTX_MIME)},
            headers={AUTH: f"Bearer {token}"},
        )
        assert resp.status_code == 201, resp.text
        doc = resp.json()["document"]
        assert doc["status"] == "failed"
