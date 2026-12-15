"""Feature 4b — Writer edit with a diff (selective acceptance + history).

All AI calls are mocked (ai_client.ai_status / generate_checked); every test
uses pytest's isolated in-memory SQLite database. The diff itself is the
stdlib difflib implementation in app.services.writer_edit.
"""

from __future__ import annotations

import json
import re
import time
import uuid

import pytest
from sqlalchemy.orm import Session as SASession

from app.config import settings
from app.models import (
    KbDocument,
    KbGenerationLog,
    User,
    WriterDraft,
    WriterDraftRevision,
    WriterEditProposal,
)
from app.services import ai_client, writer, writer_edit
from app.services.kb import utcnow

AUTH = "Authorization"


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _signup(client, uname: str = "edit-user", email: str = "edit@test.com") -> str:
    resp = client.post(
        "/api/auth/signup",
        json={
            "name": "Editor",
            "username": uname,
            "email": email,
            "password": "pass123",
            "role": "student",
        },
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["token"]


def _auth(token: str) -> dict[str, str]:
    return {AUTH: f"Bearer {token}"}


def _uid(db, email: str = "edit@test.com") -> int:
    user = db.query(User).filter(User.email == email).first()
    assert user is not None
    return user.id


def _make_doc(
    db,
    user_id: int,
    title: str = "Source Note",
    text: str = "Source body.",
    *,
    status: str = "new",
) -> KbDocument:
    doc = KbDocument(
        user_id=user_id,
        title=title,
        doc_type="md",
        path_rel=f"{title.lower().replace(' ', '-')}-{uuid.uuid4().hex[:6]}.md",
        extracted_text=text,
        content_hash=uuid.uuid4().hex + uuid.uuid4().hex,
        char_count=len(text or ""),
        status=status,
    )
    db.add(doc)
    db.commit()
    db.refresh(doc)
    return doc


def _make_draft(
    db,
    user_id: int,
    content: str,
    *,
    title: str = "Draft",
    source_ids: list[int] | None = None,
    sources: list[dict] | None = None,
) -> WriterDraft:
    ids = list(source_ids or [])
    if sources is None:
        sources = [
            {"id": sid, "title": f"Note {sid}", "path_rel": None, "char_count": 10}
            for sid in ids
        ]
    draft = WriterDraft(
        user_id=user_id,
        title=title,
        purpose="study_notes",
        length="medium",
        instructions=None,
        content=content,
        previous_content=None,
        source_document_ids=json.dumps(ids),
        source_snapshot_json=json.dumps(sources),
        grounding_json=json.dumps({}),
        ai_generated=True,
        generator="ai",
        client_request_id=None,
        updated_at=utcnow(),
    )
    db.add(draft)
    db.commit()
    db.refresh(draft)
    return draft


def _mock_ai(
    monkeypatch,
    *,
    text: str | None = None,
    error: tuple[str, str] | None = None,
    calls: list | None = None,
    status_state: tuple[str, str | None] = ("ready", None),
):
    monkeypatch.setattr(ai_client, "ai_status", lambda: status_state)

    def fake_checked(prompt, max_tokens=2048, temperature=0.7, model=None):
        if calls is not None:
            calls.append(
                {
                    "prompt": prompt,
                    "max_tokens": max_tokens,
                    "temperature": temperature,
                    "model": model,
                }
            )
        if error is not None:
            return None, error[0], error[1]
        return text, None, None

    monkeypatch.setattr(ai_client, "generate_checked", fake_checked)


def _propose(
    client,
    token: str,
    draft_id: int,
    base_hash: str,
    **overrides,
):
    payload = {
        "instruction": "Improve this",
        "preset": None,
        "scope": "document",
        "base_content_hash": base_hash,
    }
    payload.update(overrides)
    return client.post(
        f"/api/writer/drafts/{draft_id}/edits", json=payload, headers=_auth(token)
    )


def _accept(
    client,
    token: str,
    draft_id: int,
    proposal_id: int,
    hunk_ids: list[str],
    *,
    acknowledge: bool = False,
):
    return client.post(
        f"/api/writer/drafts/{draft_id}/edits/{proposal_id}/accept",
        json={
            "hunk_ids": hunk_ids,
            "acknowledge_attribution_removal": acknowledge,
        },
        headers=_auth(token),
    )


# ---------------------------------------------------------------------------
# Pure diff / assembly tests
# ---------------------------------------------------------------------------


class TestDiffEngine:
    def test_split_lines_roundtrip_preserves_bytes(self):
        cases = [
            "",
            "a",
            "a\n",
            "a\n\n",
            "\n\n",
            "a\r\nb\r\n",
            "# Heading\n\n- item 1\n- item 2\n\n```python\nprint('x')\n```\n",
            "Café — naïve 👩‍💻 中文\n\ttabbed\u00a0nbsp",
        ]
        for text in cases:
            assert "\n".join(writer_edit.split_lines(text)) == text

    def test_insertion_deletion_replacement_hunks(self):
        # Insertion between lines.
        base = "a\nb"
        proposed = "a\nx\nb"
        hunks = writer_edit.compute_hunks(base, proposed)
        assert len(hunks) == 1
        h = hunks[0]
        assert h["kind"] == "insert"
        assert h["old_lines"] == []
        assert h["new_lines"] == ["x"]
        # Empty old range: start = insertion point + 1, end = start - 1.
        assert (h["old_start_line"], h["old_end_line"]) == (2, 1)
        assert (h["new_start_line"], h["new_end_line"]) == (2, 2)
        assert h["old_text"] == ""
        assert h["new_text"] == "x"
        assert h["context_before"] == ["a"]
        assert h["context_after"] == ["b"]

        # Deletion.
        base = "a\nb\nc"
        proposed = "a\nc"
        hunks = writer_edit.compute_hunks(base, proposed)
        assert len(hunks) == 1
        h = hunks[0]
        assert h["kind"] == "delete"
        assert h["old_lines"] == ["b"]
        assert h["new_lines"] == []
        assert (h["old_start_line"], h["old_end_line"]) == (2, 2)
        assert (h["new_start_line"], h["new_end_line"]) == (2, 1)
        assert h["old_text"] == "b"
        assert h["new_text"] == ""

        # Replacement.
        base = "a\nold\nb"
        proposed = "a\nnew\nb"
        hunks = writer_edit.compute_hunks(base, proposed)
        assert len(hunks) == 1
        h = hunks[0]
        assert h["kind"] == "replace"
        assert h["old_lines"] == ["old"]
        assert h["new_lines"] == ["new"]
        assert (h["old_start_line"], h["old_end_line"]) == (2, 2)
        assert (h["new_start_line"], h["new_end_line"]) == (2, 2)

    def test_reordered_paragraphs_are_valid_and_reassemble_exactly(self):
        base = "\n\n".join(["P1 line one", "P2 line two", "P3 line three", "P4 line four"])
        proposed = "\n\n".join(["P3 line three", "P1 line one", "P2 line two", "P4 line four"])
        hunks = writer_edit.compute_hunks(base, proposed)
        assert hunks
        ids = [h["id"] for h in hunks]
        assert len(ids) == len(set(ids))
        assert writer_edit.assemble_scope(base, proposed, []) == base
        assert writer_edit.assemble_scope(base, proposed, ids) == proposed
        # Recomputing from the same texts yields identical hunks/ids.
        again = writer_edit.compute_hunks(base, proposed)
        assert [h["id"] for h in again] == ids
        assert again == hunks

    def test_selective_assembly_subsets_byte_exact(self):
        base = "line1\nline2\nline3\nline4\nline5"
        proposed = "LINE1\nline2\nline3\nline4\nLINE5\nline6"
        hunks = writer_edit.compute_hunks(base, proposed)
        assert len(hunks) == 2
        h0, h1 = hunks[0]["id"], hunks[1]["id"]
        assert writer_edit.assemble_scope(base, proposed, []) == base
        assert writer_edit.assemble_scope(base, proposed, [h0, h1]) == proposed
        assert (
            writer_edit.assemble_scope(base, proposed, [h0])
            == "LINE1\nline2\nline3\nline4\nline5"
        )
        assert (
            writer_edit.assemble_scope(base, proposed, [h1])
            == "line1\nline2\nline3\nline4\nLINE5\nline6"
        )

    def test_markdown_structure_and_line_endings_preserved(self):
        base = (
            "# Heading\n\n"
            "- item one\n"
            "  - nested item\n\n"
            "1. first\n"
            "2. second\n\n"
            "| Col A | Col B |\n"
            "| --- | --- |\n"
            "| 1 | 2 |\n\n"
            "> quote with [link](https://example.com)\n\n"
            "```python\n"
            "def hello():\n"
            "    return 'world'\n"
            "```\n"
        )
        proposed = base.replace("item one", "item ONE").replace("| 1 | 2 |", "| 1 | 3 |")
        hunks = writer_edit.compute_hunks(base, proposed)
        assert len(hunks) == 2
        ids = [h["id"] for h in hunks]
        assert writer_edit.assemble_scope(base, proposed, []) == base
        assert writer_edit.assemble_scope(base, proposed, ids) == proposed
        assert writer_edit.assemble_scope(base, proposed, [ids[0]]).endswith("```\n")
        # CRLF line endings survive both split/join and assembly.
        crlf_base = "a\r\nb\r\nc\r\n"
        crlf_proposed = "a\r\nB\r\nc\r\n"
        ch = writer_edit.compute_hunks(crlf_base, crlf_proposed)
        assert len(ch) == 1
        assert ch[0]["old_lines"] == ["b\r"]
        assert ch[0]["new_lines"] == ["B\r"]
        assert writer_edit.assemble_scope(crlf_base, crlf_proposed, [ch[0]["id"]]) == crlf_proposed
        assert writer_edit.assemble_scope(crlf_base, crlf_proposed, []) == crlf_base

    def test_unicode_roundtrip_exact(self):
        base = "Café naïve résumé\n中文句子\n👩‍💻 emoji\nline\u00a0with nbsp\nem—dash"
        proposed = "Café naïve résumé\n中文修改\n👩‍💻 emoji\nline\u00a0with nbsp\nem—dash"
        hunks = writer_edit.compute_hunks(base, proposed)
        assert len(hunks) == 1
        assert hunks[0]["new_lines"] == ["中文修改"]
        assert writer_edit.assemble_scope(base, proposed, [hunks[0]["id"]]) == proposed
        assert writer_edit.assemble_scope(base, proposed, []) == base

    def test_empty_and_identical_content(self):
        assert writer_edit.compute_hunks("", "") == []
        assert writer_edit.compute_hunks("same\ntext", "same\ntext") == []
        assert writer_edit.assemble_scope("same\ntext", "same\ntext", []) == "same\ntext"
        # Empty base -> non-empty proposal.
        hunks = writer_edit.compute_hunks("", "hello\nworld")
        assert len(hunks) == 1
        h = hunks[0]
        assert h["old_lines"] == [""]
        assert h["new_lines"] == ["hello", "world"]
        assert writer_edit.assemble_scope("", "hello\nworld", [h["id"]]) == "hello\nworld"
        assert writer_edit.assemble_scope("", "hello\nworld", []) == ""

    def test_large_and_repeated_line_docs_use_autojunk_false(self):
        # Repeated Markdown lines (>200 lines) that autojunk=True would mark as junk.
        repeated = ["---", "", "- bullet", "- bullet"] * 70  # 280 lines
        base = "\n".join(repeated)
        insert_at = 140
        proposed_lines = repeated[:insert_at] + ["- inserted item"] + repeated[insert_at:]
        proposed = "\n".join(proposed_lines)
        started = time.perf_counter()
        hunks = writer_edit.compute_hunks(base, proposed)
        elapsed = time.perf_counter() - started
        assert len(hunks) == 1
        assert hunks[0]["kind"] == "insert"
        assert hunks[0]["new_lines"] == ["- inserted item"]
        assert writer_edit.assemble_scope(base, proposed, [hunks[0]["id"]]) == proposed
        assert writer_edit.assemble_scope(base, proposed, []) == base
        assert elapsed < 30

        # Large natural document (4000 lines) with a small targeted change.
        big_lines = []
        for i in range(1000):
            big_lines += [f"## Section {i}", "", f"Paragraph text for section {i}.", ""]
        big_base = "\n".join(big_lines)
        big_proposed = big_base.replace(
            "Paragraph text for section 500.", "Paragraph TEXT for section 500."
        )
        started = time.perf_counter()
        big_hunks = writer_edit.compute_hunks(big_base, big_proposed)
        big_elapsed = time.perf_counter() - started
        assert len(big_hunks) == 1
        assert big_hunks[0]["kind"] == "replace"
        assert writer_edit.assemble_scope(big_base, big_proposed, []) == big_base
        assert (
            writer_edit.assemble_scope(big_base, big_proposed, [big_hunks[0]["id"]])
            == big_proposed
        )
        assert big_elapsed < 30

    def test_hunk_ids_are_stable_deterministic_format(self):
        base = "a\nb\nc"
        proposed = "a\nB\nc\nD"
        first = writer_edit.compute_hunks(base, proposed)
        second = writer_edit.compute_hunks(base, proposed)
        for index, hunk in enumerate(first):
            assert re.fullmatch(rf"h{index}-[0-9a-f]{{10}}", hunk["id"])
        assert [h["id"] for h in first] == [h["id"] for h in second]
        # Different content produces a different digest.
        other = writer_edit.compute_hunks(base, "a\nZ\nc\nD")
        assert other[0]["id"] != first[0]["id"]

    def test_assembly_never_calls_ai(self, monkeypatch):
        def boom(*args, **kwargs):
            raise AssertionError("assembly must never call the AI")

        monkeypatch.setattr(ai_client, "ai_status", boom)
        monkeypatch.setattr(ai_client, "generate_checked", boom)
        base = "a\nb"
        proposed = "a\nB\nc"
        hunks = writer_edit.compute_hunks(base, proposed)
        assert writer_edit.assemble_scope(base, proposed, [h["id"] for h in hunks]) == proposed
        assert writer_edit.assemble_scope(base, proposed, []) == base

    def test_citation_and_qualifier_metadata(self):
        base = (
            "This may help [note:1].\n"
            "We have up to 5 items [note:2].\n"
            "[elaboration] Extra."
        )
        proposed = "This helps.\nWe have items [note:2]."
        hunks = writer_edit.compute_hunks(base, proposed, [1, 2])
        assert len(hunks) == 1
        h = hunks[0]
        assert h["removed_citations"] == [1]
        assert h["added_citations"] == []
        assert h["removes_elaboration"] is True
        warnings = h["qualifier_warnings"]
        assert any("may" in w for w in warnings)
        assert any("up to" in w for w in warnings)
        assert any("5" in w for w in warnings)
        # Added citations are filtered to the draft's source ids.
        added = writer_edit.compute_hunks(
            "Alpha.", "Alpha [note:9] and [note:3].", [3]
        )
        assert added[0]["added_citations"] == [3]


# ---------------------------------------------------------------------------
# Presets, prompt, output cleaning, options
# ---------------------------------------------------------------------------


class TestPresetsAndPrompt:
    def test_edit_presets_exact_mapping(self):
        assert set(writer_edit.EDIT_PRESETS) == {
            "clarity",
            "grammar",
            "shorten",
            "expand",
            "simplify",
            "structure",
            "tone",
            "technical_precision",
        }
        for key, cfg in writer_edit.EDIT_PRESETS.items():
            assert cfg["label"]
            assert cfg["description"]
            assert cfg["guidance"]

    def test_options_exposes_edit_presets_without_changing_existing_fields(self, client):
        r = client.get("/api/writer/options")
        assert r.status_code == 200
        data = r.json()
        assert [p["key"] for p in data["edit_presets"]] == list(writer_edit.EDIT_PRESETS)
        for item in data["edit_presets"]:
            assert set(item) == {"key", "label", "description"}
        # Existing 4a options fields remain present and unchanged.
        assert [p["key"] for p in data["purposes"]] == list(writer.PURPOSES)
        assert [l["key"] for l in data["lengths"]] == ["short", "medium", "long"]
        assert data["default_purpose"] == writer.DEFAULT_PURPOSE
        assert data["default_length"] == writer.DEFAULT_LENGTH
        assert data["max_sources"] == writer.MAX_SOURCES
        assert data["max_source_chars"] == writer.MAX_SOURCE_CHARS
        assert data["max_instructions"] == writer.MAX_INSTRUCTIONS

    def test_prompt_contains_scope_preset_instruction_and_preservation_rules(self):
        prompt = writer_edit.build_edit_prompt(
            title="My Draft",
            scope_text="The sample may be contaminated [note:7] [elaboration].",
            instruction="Make it clearer",
            preset="clarity",
            source_ids=[7],
            sources=[{"id": 7, "title": "Lab Notes", "text": "SECRET SOURCE BODY"}],
        )
        assert "My Draft" in prompt
        assert "The sample may be contaminated [note:7] [elaboration]." in prompt
        assert "Make it clearer" in prompt
        assert writer_edit.EDIT_PRESETS["clarity"]["guidance"] in prompt
        for needle in [
            "Markdown structure",
            "Unicode",
            "may, might, could",
            "up to, at least, at most",
            "[note:<id>]",
            "[elaboration]",
            "Never remove a citation",
            "never invent",
            "Do not add facts",
            "[note:7]",
            "Lab Notes",
        ]:
            assert needle in prompt, needle
        # Only ids/titles are passed — never full source text.
        assert "SECRET SOURCE BODY" not in prompt
        # The model is asked for replacement text only, not a diff.
        assert "Return ONLY the complete replacement text" in prompt
        assert "Do not return a diff" in prompt
        # A preset or instruction is optional in the pure prompt helper.
        preset_only = writer_edit.build_edit_prompt(
            title="T",
            scope_text="Body",
            instruction=None,
            preset="shorten",
            source_ids=[],
            sources=[],
        )
        assert writer_edit.EDIT_PRESETS["shorten"]["guidance"] in preset_only
        assert "No source notes are attached" in preset_only

    def test_clean_ai_output_strips_one_outer_fence_only_when_appropriate(self):
        assert writer_edit.clean_ai_output("```markdown\nHello\n```", "Hello") == "Hello"
        assert writer_edit.clean_ai_output("```md\nA\nB\n```\n", "A\nB") == "A\nB"
        assert writer_edit.clean_ai_output("```\nPlain\n```", "Plain") == "Plain"
        # Base scope itself starts with a fence: keep the returned text as-is.
        fenced = "```python\nprint('x')\n```"
        assert writer_edit.clean_ai_output(fenced, fenced) == fenced
        # Raw text is not trimmed/modified otherwise.
        assert writer_edit.clean_ai_output("  Hello\n", "Hello") == "  Hello\n"
        assert writer_edit.clean_ai_output("", "") == ""


# ---------------------------------------------------------------------------
# Proposal creation: success, budget, validation, failures
# ---------------------------------------------------------------------------


class TestEditProposalCreation:
    def test_propose_document_success_creates_proposal_and_budget_row(
        self, client, db_session, monkeypatch
    ):
        token = _signup(client)
        uid = _uid(db_session)
        doc = _make_doc(db_session, uid)
        base = "line1\nline2\nline3\nline4\nline5"
        proposed = "LINE1\nline2\nline3\nline4\nLINE5\nline6"
        draft = _make_draft(db_session, uid, base, source_ids=[doc.id])
        calls = []
        _mock_ai(monkeypatch, text=proposed, calls=calls)

        r = _propose(
            client,
            token,
            draft.id,
            writer.content_hash(base),
            instruction="Tighten wording",
            preset="clarity",
        )
        assert r.status_code == 201, r.text
        data = r.json()
        assert data["id"] is not None
        assert data["draft_id"] == draft.id
        assert data["status"] == "pending"
        assert data["scope"] == "document"
        assert data["selection_start"] is None
        assert data["selection_end"] is None
        assert data["changed"] is True
        assert data["base_content_hash"] == writer.content_hash(base)
        assert data["proposed_content_hash"] == writer.content_hash(proposed)
        assert data["instruction"] == "Tighten wording"
        assert data["preset"] == "clarity"
        assert len(data["hunks"]) == 2
        assert [h["kind"] for h in data["hunks"]] == ["replace", "replace"]
        assert all(re.fullmatch(r"h\d+-[0-9a-f]{10}", h["id"]) for h in data["hunks"])
        assert data["warnings"] == []

        # Exactly one AI call with edit settings.
        assert len(calls) == 1
        expected_max = max(1200, min(6000, len(base) // 3 + 512))
        assert calls[0]["max_tokens"] == expected_max
        assert calls[0]["temperature"] == 0.2
        assert "Return ONLY the complete replacement text" in calls[0]["prompt"]

        # One budget row of kind writer; draft row untouched.
        logs = db_session.query(KbGenerationLog).filter(KbGenerationLog.user_id == uid).all()
        assert len(logs) == 1 and logs[0].kind == "writer"
        db_session.refresh(draft)
        assert draft.content == base
        assert draft.previous_content is None
        assert writer.content_hash(draft.content) == data["base_content_hash"]
        assert db_session.query(WriterEditProposal).count() == 1

        # GET proposal returns the same payload.
        got = client.get(
            f"/api/writer/drafts/{draft.id}/edits/{data['id']}", headers=_auth(token)
        )
        assert got.status_code == 200
        assert got.json()["id"] == data["id"]
        assert [h["id"] for h in got.json()["hunks"]] == [h["id"] for h in data["hunks"]]

    def test_preset_only_and_combined_preset_instruction_are_valid(
        self, client, db_session, monkeypatch
    ):
        token = _signup(client)
        uid = _uid(db_session)
        draft = _make_draft(db_session, uid, "Alpha may help.")
        _mock_ai(monkeypatch, text="Alpha helps.")
        r = _propose(
            client,
            token,
            draft.id,
            writer.content_hash("Alpha may help."),
            instruction=None,
            preset="shorten",
        )
        assert r.status_code == 201, r.text
        assert r.json()["instruction"] is None
        assert r.json()["preset"] == "shorten"
        assert any("may" in w for w in r.json()["warnings"])

    def test_selection_scope_edits_only_selection_and_prompt_excludes_outside(
        self, client, db_session, monkeypatch
    ):
        token = _signup(client)
        uid = _uid(db_session)
        content = "OUTSIDE TOP\nIN-SCOPE LINE\nOUTSIDE BOTTOM"
        start = content.index("IN-SCOPE LINE")
        end = start + len("IN-SCOPE LINE")
        draft = _make_draft(db_session, uid, content)
        calls = []
        _mock_ai(monkeypatch, text="EDITED SCOPE", calls=calls)

        r = _propose(
            client,
            token,
            draft.id,
            writer.content_hash(content),
            scope="selection",
            selection_start=start,
            selection_end=end,
            selected_text=content[start:end],
        )
        assert r.status_code == 201, r.text
        data = r.json()
        assert data["scope"] == "selection"
        assert data["selection_start"] == start
        assert data["selection_end"] == end
        assert len(data["hunks"]) == 1
        assert data["hunks"][0]["old_lines"] == ["IN-SCOPE LINE"]
        assert data["hunks"][0]["new_lines"] == ["EDITED SCOPE"]
        # Prompt includes the selected passage but not the surrounding text.
        assert "IN-SCOPE LINE" in calls[0]["prompt"]
        assert "OUTSIDE TOP" not in calls[0]["prompt"]
        assert "OUTSIDE BOTTOM" not in calls[0]["prompt"]

        # Accepting all hunk ids replaces only the selection span.
        accepted = _accept(client, token, draft.id, data["id"], [h["id"] for h in data["hunks"]])
        assert accepted.status_code == 200, accepted.text
        new_content = accepted.json()["draft"]["content"]
        assert new_content == "OUTSIDE TOP\nEDITED SCOPE\nOUTSIDE BOTTOM"

    def test_changed_false_returns_200_id_null_and_no_proposal_row(
        self, client, db_session, monkeypatch
    ):
        token = _signup(client)
        uid = _uid(db_session)
        base = "Same content\nSecond line"
        draft = _make_draft(db_session, uid, base, source_ids=[])
        _mock_ai(monkeypatch, text=base)
        r = _propose(client, token, draft.id, writer.content_hash(base))
        assert r.status_code == 200, r.text
        data = r.json()
        assert data["id"] is None
        assert data["status"] == "no_changes"
        assert data["changed"] is False
        assert data["hunks"] == []
        assert data["base_content_hash"] == writer.content_hash(base)
        assert data["proposed_content_hash"] == writer.content_hash(base)
        assert db_session.query(WriterEditProposal).count() == 0
        # The real LLM call still counts once against the budget.
        logs = db_session.query(KbGenerationLog).all()
        assert len(logs) == 1 and logs[0].kind == "writer"
        db_session.refresh(draft)
        assert draft.content == base

    def test_empty_and_whitespace_ai_output_is_502_without_side_effects(
        self, client, db_session, monkeypatch
    ):
        token = _signup(client)
        uid = _uid(db_session)
        base = "Some content"
        draft = _make_draft(db_session, uid, base)
        for output in ["", "   \n\t  "]:
            _mock_ai(monkeypatch, text=output)
            r = _propose(client, token, draft.id, writer.content_hash(base))
            assert r.status_code == 502, r.text
            assert "empty" in r.json()["detail"].lower()
        assert db_session.query(WriterEditProposal).count() == 0
        assert db_session.query(KbGenerationLog).count() == 0
        db_session.refresh(draft)
        assert draft.content == base

    def test_invalid_citation_only_output_becomes_empty_output_502(
        self, client, db_session, monkeypatch
    ):
        token = _signup(client)
        uid = _uid(db_session)
        doc = _make_doc(db_session, uid)
        draft = _make_draft(db_session, uid, "Base", source_ids=[doc.id])
        _mock_ai(monkeypatch, text="[note:99999]")
        r = _propose(client, token, draft.id, writer.content_hash("Base"))
        assert r.status_code == 502, r.text
        assert db_session.query(WriterEditProposal).count() == 0
        assert db_session.query(KbGenerationLog).count() == 0

    @pytest.mark.parametrize(
        "state,detail,needles",
        [
            ("disabled", "AI is turned off (AI_ENABLED=false).", ["turned off", "draft was not changed"]),
            ("unconfigured", "No AI provider is configured.", ["configured", "Settings", "not changed"]),
            ("invalid_config", "Provider 'X' has no model selected.", ["no model selected", "Settings"]),
        ],
    )
    def test_ai_disabled_unconfigured_invalid_config_rejected_503(
        self, client, db_session, monkeypatch, state, detail, needles
    ):
        token = _signup(client)
        uid = _uid(db_session)
        draft = _make_draft(db_session, uid, "Base content")
        calls = []
        _mock_ai(monkeypatch, status_state=(state, detail), calls=calls)
        r = _propose(client, token, draft.id, writer.content_hash("Base content"))
        assert r.status_code == 503, r.text
        text = r.json()["detail"].lower()
        for needle in needles:
            assert needle.lower() in text, (needle, text)
        assert calls == []
        assert db_session.query(WriterEditProposal).count() == 0
        assert db_session.query(KbGenerationLog).count() == 0
        db_session.refresh(draft)
        assert draft.content == "Base content"

    @pytest.mark.parametrize(
        "kind,status,needle",
        [
            ("unavailable", 503, "unavailable"),
            ("invalid_config", 503, "configuration"),
            ("rate_limit", 429, "rate"),
            ("timeout", 504, "timed out"),
            ("auth", 502, "credentials"),
            ("interrupted", 502, "interrupted"),
            ("malformed_output", 502, "malformed"),
            ("empty_output", 502, "empty"),
            ("http_error", 502, "rejected"),
        ],
    )
    def test_provider_failure_modes_map_to_actionable_errors_without_side_effects(
        self, client, db_session, monkeypatch, kind, status, needle
    ):
        token = _signup(client)
        uid = _uid(db_session)
        base = "Base content"
        draft = _make_draft(db_session, uid, base)
        _mock_ai(monkeypatch, error=(kind, f"detail about {kind}"))
        r = _propose(client, token, draft.id, writer.content_hash(base))
        assert r.status_code == status, r.text
        assert needle in r.json()["detail"].lower()
        assert db_session.query(WriterEditProposal).count() == 0
        assert db_session.query(KbGenerationLog).count() == 0
        db_session.refresh(draft)
        assert draft.content == base

    def test_budget_exhausted_returns_429_without_ai_call(
        self, client, db_session, monkeypatch
    ):
        token = _signup(client)
        uid = _uid(db_session)
        draft = _make_draft(db_session, uid, "Base content")
        for _ in range(settings.KB_DAILY_GEN_LIMIT):
            db_session.add(KbGenerationLog(user_id=uid, kind="summary"))
        db_session.commit()
        calls = []
        _mock_ai(monkeypatch, text="Changed", calls=calls)
        r = _propose(client, token, draft.id, writer.content_hash("Base content"))
        assert r.status_code == 429
        assert "budget" in r.json()["detail"].lower()
        assert calls == []
        assert db_session.query(WriterEditProposal).count() == 0
        assert db_session.query(KbGenerationLog).count() == settings.KB_DAILY_GEN_LIMIT

    def test_instruction_preset_and_scope_validation(self, client, db_session, monkeypatch):
        token = _signup(client)
        uid = _uid(db_session)
        base = "Alpha\nBeta"
        draft = _make_draft(db_session, uid, base)
        digest = writer.content_hash(base)
        calls = []
        _mock_ai(monkeypatch, text="Changed", calls=calls)

        # Neither instruction nor preset.
        assert _propose(client, token, draft.id, digest, instruction=None, preset=None).status_code == 422
        assert _propose(client, token, draft.id, digest, instruction="   ", preset="  ").status_code == 422
        # Unknown preset.
        assert _propose(client, token, draft.id, digest, preset="poetry").status_code == 422
        # Instruction too long.
        long_instruction = "x" * (writer.MAX_INSTRUCTIONS + 1)
        assert _propose(client, token, draft.id, digest, instruction=long_instruction).status_code == 422
        # Bad scope / selection offsets / selected_text mismatch.
        assert _propose(client, token, draft.id, digest, scope="paragraph").status_code == 422
        assert _propose(client, token, draft.id, digest, scope="selection").status_code == 422
        assert _propose(
            client, token, draft.id, digest, scope="selection", selection_start=0, selection_end=0
        ).status_code == 422
        assert _propose(
            client, token, draft.id, digest, scope="selection", selection_start=-1, selection_end=2
        ).status_code == 422
        assert _propose(
            client, token, draft.id, digest, scope="selection", selection_start=0, selection_end=999
        ).status_code == 422
        assert _propose(
            client, token, draft.id, digest, scope="selection", selection_start=2, selection_end=1
        ).status_code == 422
        assert _propose(
            client,
            token,
            draft.id,
            digest,
            scope="selection",
            selection_start=0,
            selection_end=5,
            selected_text="WRONG",
        ).status_code == 422
        # Missing base_content_hash is a schema error.
        missing = client.post(
            f"/api/writer/drafts/{draft.id}/edits",
            json={"instruction": "Improve", "scope": "document"},
            headers=_auth(token),
        )
        assert missing.status_code == 422
        assert calls == []
        assert db_session.query(WriterEditProposal).count() == 0
        assert db_session.query(KbGenerationLog).count() == 0

    def test_proposed_content_over_max_content_is_422_without_side_effects(
        self, client, db_session, monkeypatch
    ):
        token = _signup(client)
        uid = _uid(db_session)
        base = "a" * 60
        draft = _make_draft(db_session, uid, base)
        monkeypatch.setattr(writer, "MAX_CONTENT", 100)
        calls = []
        _mock_ai(monkeypatch, text="b" * 150, calls=calls)
        r = _propose(client, token, draft.id, writer.content_hash(base))
        assert r.status_code == 422, r.text
        assert "longer than" in r.json()["detail"] or "characters" in r.json()["detail"]
        assert len(calls) == 1
        assert db_session.query(WriterEditProposal).count() == 0
        assert db_session.query(KbGenerationLog).count() == 0
        db_session.refresh(draft)
        assert draft.content == base

    def test_stale_base_hash_on_propose_is_409_without_ai_call(
        self, client, db_session, monkeypatch
    ):
        token = _signup(client)
        uid = _uid(db_session)
        base = "Current content"
        draft = _make_draft(db_session, uid, base)
        calls = []
        _mock_ai(monkeypatch, text="Changed", calls=calls)
        r = _propose(client, token, draft.id, "0" * 64)
        assert r.status_code == 409
        assert "changed since you loaded" in r.json()["detail"]
        assert calls == []
        assert db_session.query(WriterEditProposal).count() == 0
        assert db_session.query(KbGenerationLog).count() == 0


# ---------------------------------------------------------------------------
# Acceptance, concurrency, attribution, rollback
# ---------------------------------------------------------------------------


class TestAcceptance:
    def test_selective_accept_assembles_only_accepted_hunks_and_preserves_draft(
        self, client, db_session, monkeypatch
    ):
        token = _signup(client)
        uid = _uid(db_session)
        doc = _make_doc(db_session, uid, title="Source", text="Original note body")
        base = "line1\nline2\nline3\nline4\nline5"
        proposed = "LINE1\nline2\nline3\nline4\nLINE5\nline6"
        draft = _make_draft(db_session, uid, base, source_ids=[doc.id])
        calls = []
        _mock_ai(monkeypatch, text=proposed, calls=calls)
        prop = _propose(client, token, draft.id, writer.content_hash(base)).json()
        assert len(prop["hunks"]) == 2
        h0, h1 = prop["hunks"][0]["id"], prop["hunks"][1]["id"]

        # Unknown / duplicate hunk ids are 422.
        assert _accept(client, token, draft.id, prop["id"], ["bogus"]).status_code == 422
        assert _accept(client, token, draft.id, prop["id"], [h0, h0]).status_code == 422
        assert _accept(client, token, draft.id, prop["id"], []).status_code == 422
        db_session.refresh(draft)
        assert draft.content == base

        before_doc = (
            doc.extracted_text,
            doc.title,
            doc.content_hash,
            doc.status,
            doc.char_count,
            doc.updated_at,
        )
        before_draft_sources = (draft.source_document_ids, draft.source_snapshot_json)

        accept = _accept(client, token, draft.id, prop["id"], [h0])
        assert accept.status_code == 200, accept.text
        data = accept.json()
        assert data["applied_hunk_ids"] == [h0]
        assert data["warnings"] == []
        assert data["revision_id"] is not None
        new_draft = data["draft"]
        assert new_draft["content"] == "LINE1\nline2\nline3\nline4\nline5"
        assert new_draft["previous_content"] == base
        assert new_draft["content_hash"] == writer.content_hash(new_draft["content"])
        assert new_draft["source_document_ids"] == [doc.id]
        # Source associations and source notes unchanged.
        db_session.refresh(draft)
        db_session.refresh(doc)
        assert (draft.source_document_ids, draft.source_snapshot_json) == before_draft_sources
        assert (
            doc.extracted_text,
            doc.title,
            doc.content_hash,
            doc.status,
            doc.char_count,
            doc.updated_at,
        ) == before_doc
        # AI was not called again during acceptance; no extra budget row.
        assert len(calls) == 1
        assert db_session.query(KbGenerationLog).count() == 1
        # Pre-change content was snapshotted.
        revisions = (
            db_session.query(WriterDraftRevision)
            .filter(WriterDraftRevision.draft_id == draft.id)
            .all()
        )
        assert len(revisions) == 1
        assert revisions[0].content == base
        assert revisions[0].origin == "accepted_edit"
        assert revisions[0].proposal_id == prop["id"]
        # Proposal CAS fields recorded.
        proposal_row = db_session.get(WriterEditProposal, prop["id"])
        assert proposal_row.status == "accepted"
        assert json.loads(proposal_row.accepted_hunk_ids_json) == [h0]
        assert proposal_row.applied_content_hash == new_draft["content_hash"]

    def test_accept_all_reproduces_proposed_exactly(self, client, db_session, monkeypatch):
        token = _signup(client)
        uid = _uid(db_session)
        base = "# Title\n\n- item 1\n- item 2\n\nEnding.\n"
        proposed = "# Title\n\n- item 1\n- item 2 (revised)\n\nEnding.\n"
        draft = _make_draft(db_session, uid, base)
        _mock_ai(monkeypatch, text=proposed)
        prop = _propose(client, token, draft.id, writer.content_hash(base)).json()
        accept = _accept(
            client, token, draft.id, prop["id"], [h["id"] for h in prop["hunks"]]
        )
        assert accept.status_code == 200, accept.text
        assert accept.json()["draft"]["content"] == proposed

    def test_tampered_stored_hunks_fail_integrity_check(
        self, client, db_session, monkeypatch
    ):
        token = _signup(client)
        uid = _uid(db_session)
        base = "a\nb"
        draft = _make_draft(db_session, uid, base)
        _mock_ai(monkeypatch, text="a\nB")
        prop = _propose(client, token, draft.id, writer.content_hash(base)).json()
        row = db_session.get(WriterEditProposal, prop["id"])
        stored = json.loads(row.hunks_json)
        stored[0]["id"] = "h0-deadbeef00"
        row.hunks_json = json.dumps(stored)
        db_session.commit()
        r = _accept(client, token, draft.id, prop["id"], [stored[0]["id"]])
        assert r.status_code == 409
        assert "integrity" in r.json()["detail"].lower()
        db_session.refresh(draft)
        assert draft.content == base

    def test_stale_accept_after_manual_edit_is_409_and_leaves_draft(
        self, client, db_session, monkeypatch
    ):
        token = _signup(client)
        uid = _uid(db_session)
        base = "Base content"
        draft = _make_draft(db_session, uid, base)
        _mock_ai(monkeypatch, text="Changed content")
        prop = _propose(client, token, draft.id, writer.content_hash(base)).json()
        # Manual edit changes the draft content after proposal creation.
        upd = client.put(
            f"/api/writer/drafts/{draft.id}",
            json={"content": "Manually edited"},
            headers=_auth(token),
        )
        assert upd.status_code == 200
        r = _accept(client, token, draft.id, prop["id"], [prop["hunks"][0]["id"]])
        assert r.status_code == 409
        assert "changed since you loaded" in r.json()["detail"]
        db_session.refresh(draft)
        assert draft.content == "Manually edited"
        assert db_session.get(WriterEditProposal, prop["id"]).status == "pending"

    def test_duplicate_accept_and_reject_after_accept_conflict(
        self, client, db_session, monkeypatch
    ):
        token = _signup(client)
        uid = _uid(db_session)
        base = "Base content"
        draft = _make_draft(db_session, uid, base)
        _mock_ai(monkeypatch, text="Changed content")
        prop = _propose(client, token, draft.id, writer.content_hash(base)).json()
        hunk_ids = [h["id"] for h in prop["hunks"]]
        first = _accept(client, token, draft.id, prop["id"], hunk_ids)
        assert first.status_code == 200
        content_after = first.json()["draft"]["content"]
        revisions_after = db_session.query(WriterDraftRevision).count()

        second = _accept(client, token, draft.id, prop["id"], hunk_ids)
        assert second.status_code == 409
        assert "already applied" in second.json()["detail"].lower()
        reject = client.post(
            f"/api/writer/drafts/{draft.id}/edits/{prop['id']}/reject",
            headers=_auth(token),
        )
        assert reject.status_code == 409
        db_session.refresh(draft)
        assert draft.content == content_after
        assert db_session.query(WriterDraftRevision).count() == revisions_after

    def test_reject_pending_is_idempotent_and_accept_after_reject_is_409(
        self, client, db_session, monkeypatch
    ):
        token = _signup(client)
        uid = _uid(db_session)
        base = "Base content"
        draft = _make_draft(db_session, uid, base)
        _mock_ai(monkeypatch, text="Changed content")
        prop = _propose(client, token, draft.id, writer.content_hash(base)).json()
        r1 = client.post(
            f"/api/writer/drafts/{draft.id}/edits/{prop['id']}/reject",
            headers=_auth(token),
        )
        assert r1.status_code == 200
        assert r1.json() == {"ok": True, "status": "rejected"}
        r2 = client.post(
            f"/api/writer/drafts/{draft.id}/edits/{prop['id']}/reject",
            headers=_auth(token),
        )
        assert r2.status_code == 200
        assert r2.json() == {"ok": True, "status": "rejected"}
        db_session.refresh(draft)
        assert draft.content == base
        assert draft.previous_content is None
        assert db_session.query(WriterDraftRevision).count() == 0
        assert db_session.get(WriterEditProposal, prop["id"]).status == "rejected"
        accept = _accept(client, token, draft.id, prop["id"], [prop["hunks"][0]["id"]])
        assert accept.status_code == 409
        assert "rejected" in accept.json()["detail"].lower()

    def test_attribution_removal_requires_acknowledgement(
        self, client, db_session, monkeypatch
    ):
        token = _signup(client)
        uid = _uid(db_session)
        doc = _make_doc(db_session, uid)
        base = f"Fact stays [note:{doc.id}] and more."
        proposed = "Fact stays and more."
        draft = _make_draft(db_session, uid, base, source_ids=[doc.id])
        _mock_ai(monkeypatch, text=proposed)
        prop = _propose(client, token, draft.id, writer.content_hash(base)).json()
        assert prop["hunks"][0]["removed_citations"] == [doc.id]
        assert any(f"[note:{doc.id}]" in w for w in prop["warnings"])
        assert any("attribution" in w.lower() for w in prop["warnings"])
        hunk_ids = [h["id"] for h in prop["hunks"]]

        blocked = _accept(client, token, draft.id, prop["id"], hunk_ids)
        assert blocked.status_code == 409
        assert f"[note:{doc.id}]" in blocked.json()["detail"]
        db_session.refresh(draft)
        assert draft.content == base
        assert db_session.get(WriterEditProposal, prop["id"]).status == "pending"
        assert db_session.query(WriterDraftRevision).count() == 0

        acknowledged = _accept(
            client, token, draft.id, prop["id"], hunk_ids, acknowledge=True
        )
        assert acknowledged.status_code == 200, acknowledged.text
        data = acknowledged.json()
        assert data["draft"]["content"] == proposed
        assert any(
            "Removed source attribution" in w and f"[note:{doc.id}]" in w
            for w in data["warnings"]
        )
        # Grounding report refreshed to reflect the dropped citation.
        grounding = data["draft"]["grounding"]
        assert grounding["cited_source_ids"] == []
        assert doc.id in grounding["uncited_source_ids"]
        assert grounding["grounded"] is False

    def test_qualifier_removal_is_flagged_but_does_not_block_acceptance(
        self, client, db_session, monkeypatch
    ):
        token = _signup(client)
        uid = _uid(db_session)
        base = "This may help with up to 5 cases."
        proposed = "This helps with cases."
        draft = _make_draft(db_session, uid, base)
        _mock_ai(monkeypatch, text=proposed)
        prop = _propose(client, token, draft.id, writer.content_hash(base)).json()
        warnings = prop["hunks"][0]["qualifier_warnings"]
        assert any("'may'" in w for w in warnings)
        assert any("'up to'" in w for w in warnings)
        assert any('5' in w for w in warnings)
        assert any("may" in w for w in prop["warnings"])
        accepted = _accept(client, token, draft.id, prop["id"], [h["id"] for h in prop["hunks"]])
        assert accepted.status_code == 200, accepted.text
        assert accepted.json()["draft"]["content"] == proposed
        assert any("removed qualifier" in w for w in accepted.json()["warnings"])

    def test_invalid_new_citation_stripped_and_warned_valid_preserved(
        self, client, db_session, monkeypatch
    ):
        token = _signup(client)
        uid = _uid(db_session)
        doc = _make_doc(db_session, uid)
        base = "Alpha."
        draft = _make_draft(db_session, uid, base, source_ids=[doc.id])
        _mock_ai(monkeypatch, text=f"Alpha [note:{doc.id}] [note:99999].")
        prop = _propose(client, token, draft.id, writer.content_hash(base)).json()
        assert prop["changed"] is True
        assert "99999" not in prop["hunks"][0]["new_text"]
        assert f"[note:{doc.id}]" in prop["hunks"][0]["new_text"]
        assert prop["hunks"][0]["added_citations"] == [doc.id]
        assert any("99999" in w for w in prop["warnings"])
        accepted = _accept(client, token, draft.id, prop["id"], [h["id"] for h in prop["hunks"]])
        assert accepted.status_code == 200, accepted.text
        assert accepted.json()["draft"]["content"] == f"Alpha [note:{doc.id}] ."

    def test_accept_failed_save_rolls_back_and_keeps_proposal_pending(
        self, client, db_session, monkeypatch
    ):
        token = _signup(client)
        uid = _uid(db_session)
        base = "Base content"
        draft = _make_draft(db_session, uid, base)
        _mock_ai(monkeypatch, text="Changed content")
        prop = _propose(client, token, draft.id, writer.content_hash(base)).json()
        hunk_ids = [h["id"] for h in prop["hunks"]]

        def boom(self):
            raise RuntimeError("disk full")

        monkeypatch.setattr(SASession, "commit", boom)
        r = _accept(client, token, draft.id, prop["id"], hunk_ids)
        assert r.status_code == 500, r.text
        detail = r.json()["detail"].lower()
        assert "unchanged" in detail and "pending" in detail and "try again" in detail
        monkeypatch.undo()
        db_session.expire_all()
        db_session.refresh(draft)
        assert draft.content == base
        assert draft.previous_content is None
        row = db_session.get(WriterEditProposal, prop["id"])
        assert row.status == "pending"
        assert row.accepted_hunk_ids_json is None
        assert db_session.query(WriterDraftRevision).count() == 0
        # Retry succeeds after the failure.
        retry = _accept(client, token, draft.id, prop["id"], hunk_ids)
        assert retry.status_code == 200, retry.text
        assert retry.json()["draft"]["content"] == "Changed content"

    def test_proposal_create_failed_save_rolls_back_proposal_and_budget(
        self, client, db_session, monkeypatch
    ):
        token = _signup(client)
        uid = _uid(db_session)
        base = "Base content"
        draft = _make_draft(db_session, uid, base)
        _mock_ai(monkeypatch, text="Changed content")

        def boom(self):
            raise RuntimeError("disk full")

        monkeypatch.setattr(SASession, "commit", boom)
        r = _propose(client, token, draft.id, writer.content_hash(base))
        assert r.status_code == 500, r.text
        detail = r.json()["detail"].lower()
        assert "unchanged" in detail and "try again" in detail
        monkeypatch.undo()
        db_session.expire_all()
        assert db_session.query(WriterEditProposal).count() == 0
        assert db_session.query(KbGenerationLog).count() == 0
        db_session.refresh(draft)
        assert draft.content == base


# ---------------------------------------------------------------------------
# Manual update stale guard, revisions, restoration, delete cleanup
# ---------------------------------------------------------------------------


class TestRevisionsAndOriginalPreservation:
    def test_initial_revision_manual_edit_accept_and_restore_flow(
        self, client, db_session, monkeypatch
    ):
        token = _signup(client)
        uid = _uid(db_session)
        doc = _make_doc(db_session, uid, title="Doc", text="Note body")
        content_a = f"# A [note:{doc.id}]"
        content_b = "Manual B"
        content_c = "Accepted C [note:1]"
        content_d = "Manual D"

        # Create draft through the public API -> initial revision snapshot.
        _mock_ai(monkeypatch, text=content_a)
        created = client.post(
            "/api/writer/drafts",
            json={
                "title": "History Draft",
                "source_document_ids": [doc.id],
                "purpose": "study_notes",
                "length": "medium",
                "client_request_id": "hist-req-1",
            },
            headers=_auth(token),
        )
        assert created.status_code == 201, created.text
        draft_id = created.json()["id"]
        assert created.json()["content_hash"] == writer.content_hash(content_a)

        revisions = client.get(
            f"/api/writer/drafts/{draft_id}/revisions", headers=_auth(token)
        )
        assert revisions.status_code == 200
        rows = revisions.json()
        assert len(rows) == 1
        assert rows[0]["origin"] == "initial"
        assert rows[0]["content_hash"] == writer.content_hash(content_a)
        assert rows[0]["char_count"] == len(content_a)
        assert "content" not in rows[0]
        detail = client.get(
            f"/api/writer/drafts/{draft_id}/revisions/{rows[0]['id']}",
            headers=_auth(token),
        )
        assert detail.status_code == 200
        assert detail.json()["content"] == content_a

        # Idempotent replay does not add an extra revision.
        replay = client.post(
            "/api/writer/drafts",
            json={
                "title": "History Draft",
                "source_document_ids": [doc.id],
                "purpose": "study_notes",
                "length": "medium",
                "client_request_id": "hist-req-1",
            },
            headers=_auth(token),
        )
        assert replay.status_code == 200
        assert replay.json()["id"] == draft_id
        assert len(
            client.get(
                f"/api/writer/drafts/{draft_id}/revisions", headers=_auth(token)
            ).json()
        ) == 1

        # Manual edit B: pre-change content A dedupes with the initial snapshot.
        upd = client.put(
            f"/api/writer/drafts/{draft_id}",
            json={"content": content_b, "base_content_hash": writer.content_hash(content_a)},
            headers=_auth(token),
        )
        assert upd.status_code == 200, upd.text
        assert upd.json()["content"] == content_b
        assert upd.json()["previous_content"] == content_a
        rows = client.get(
            f"/api/writer/drafts/{draft_id}/revisions", headers=_auth(token)
        ).json()
        assert len(rows) == 1
        assert rows[0]["origin"] == "initial"

        # Accept an edit B -> C: snapshot of pre-change B with accepted_edit.
        _mock_ai(monkeypatch, text=content_c)
        prop = _propose(
            client, token, draft_id, writer.content_hash(content_b)
        ).json()
        accept = _accept(
            client, token, draft_id, prop["id"], [h["id"] for h in prop["hunks"]]
        )
        assert accept.status_code == 200, accept.text
        rev_id = accept.json()["revision_id"]
        assert rev_id is not None
        assert accept.json()["draft"]["content"] == content_c
        assert accept.json()["draft"]["previous_content"] == content_b
        rows = client.get(
            f"/api/writer/drafts/{draft_id}/revisions", headers=_auth(token)
        ).json()
        assert [r["origin"] for r in rows] == ["accepted_edit", "initial"]
        assert rows[0]["id"] == rev_id
        assert rows[0]["proposal_id"] == prop["id"]
        assert rows[0]["content_hash"] == writer.content_hash(content_b)
        assert client.get(
            f"/api/writer/drafts/{draft_id}/revisions/{rev_id}", headers=_auth(token)
        ).json()["content"] == content_b

        # Manual edit C -> D: snapshot C with manual_edit.
        upd = client.put(
            f"/api/writer/drafts/{draft_id}",
            json={"content": content_d, "base_content_hash": writer.content_hash(content_c)},
            headers=_auth(token),
        )
        assert upd.status_code == 200
        rows = client.get(
            f"/api/writer/drafts/{draft_id}/revisions", headers=_auth(token)
        ).json()
        assert [r["origin"] for r in rows] == ["manual_edit", "accepted_edit", "initial"]
        assert rows[0]["content_hash"] == writer.content_hash(content_c)

        # Restore the original A: rotates previous_content, snapshots D.
        original_rev = rows[-1]["id"]
        restore = client.post(
            f"/api/writer/drafts/{draft_id}/revisions/{original_rev}/restore",
            json={"base_content_hash": writer.content_hash(content_d)},
            headers=_auth(token),
        )
        assert restore.status_code == 200, restore.text
        restored = restore.json()
        assert restored["content"] == content_a
        assert restored["previous_content"] == content_d
        rows = client.get(
            f"/api/writer/drafts/{draft_id}/revisions", headers=_auth(token)
        ).json()
        assert [r["origin"] for r in rows] == [
            "restore",
            "manual_edit",
            "accepted_edit",
            "initial",
        ]
        assert rows[0]["content_hash"] == writer.content_hash(content_d)
        assert rows[0]["char_count"] == len(content_d)

        # Restoring identical content is a no-op.
        before = len(rows)
        same = client.post(
            f"/api/writer/drafts/{draft_id}/revisions/{original_rev}/restore",
            json={"base_content_hash": writer.content_hash(content_a)},
            headers=_auth(token),
        )
        assert same.status_code == 200
        assert same.json()["content"] == content_a
        assert same.json()["previous_content"] == content_d
        assert len(
            client.get(
                f"/api/writer/drafts/{draft_id}/revisions", headers=_auth(token)
            ).json()
        ) == before

        # Stale base hash on restore -> 409, content unchanged.
        stale = client.post(
            f"/api/writer/drafts/{draft_id}/revisions/{original_rev}/restore",
            json={"base_content_hash": writer.content_hash(content_d)},
            headers=_auth(token),
        )
        assert stale.status_code == 409
        assert "changed since you loaded" in stale.json()["detail"]
        assert client.get(
            f"/api/writer/drafts/{draft_id}", headers=_auth(token)
        ).json()["content"] == content_a

        # Source notes were never modified.
        db_session.refresh(doc)
        assert doc.extracted_text == "Note body"

    def test_stale_hash_on_manual_put_is_409_and_leaves_draft(
        self, client, db_session, monkeypatch
    ):
        token = _signup(client)
        uid = _uid(db_session)
        base = "Base content"
        draft = _make_draft(db_session, uid, base)
        r = client.put(
            f"/api/writer/drafts/{draft.id}",
            json={
                "content": "New content",
                "base_content_hash": writer.content_hash("something else"),
            },
            headers=_auth(token),
        )
        assert r.status_code == 409
        assert "changed since you loaded" in r.json()["detail"]
        db_session.refresh(draft)
        assert draft.content == base
        assert draft.previous_content is None
        assert db_session.query(WriterDraftRevision).count() == 0

    def test_manual_update_failed_save_rolls_back_revision_snapshot(
        self, client, db_session, monkeypatch
    ):
        token = _signup(client)
        uid = _uid(db_session)
        base = "Base content"
        draft = _make_draft(db_session, uid, base)

        def boom(self):
            raise RuntimeError("disk full")

        monkeypatch.setattr(SASession, "commit", boom)
        r = client.put(
            f"/api/writer/drafts/{draft.id}",
            json={"content": "New content"},
            headers=_auth(token),
        )
        assert r.status_code == 500
        monkeypatch.undo()
        db_session.expire_all()
        db_session.refresh(draft)
        assert draft.content == base
        assert draft.previous_content is None
        assert db_session.query(WriterDraftRevision).count() == 0

    def test_restore_failed_save_keeps_draft_and_retry_works(
        self, client, db_session, monkeypatch
    ):
        token = _signup(client)
        uid = _uid(db_session)
        content_a = "Version A"
        content_b = "Version B"
        draft = _make_draft(db_session, uid, content_a)
        writer.record_revision(db_session, uid, draft.id, content_a, "initial")
        db_session.commit()
        rev = (
            db_session.query(WriterDraftRevision)
            .filter(WriterDraftRevision.draft_id == draft.id)
            .first()
        )
        # Move the draft to B.
        upd = client.put(
            f"/api/writer/drafts/{draft.id}",
            json={"content": content_b, "base_content_hash": writer.content_hash(content_a)},
            headers=_auth(token),
        )
        assert upd.status_code == 200

        def boom(self):
            raise RuntimeError("disk full")

        monkeypatch.setattr(SASession, "commit", boom)
        r = client.post(
            f"/api/writer/drafts/{draft.id}/revisions/{rev.id}/restore",
            json={"base_content_hash": writer.content_hash(content_b)},
            headers=_auth(token),
        )
        assert r.status_code == 500, r.text
        assert "unchanged" in r.json()["detail"].lower()
        monkeypatch.undo()
        db_session.expire_all()
        db_session.refresh(draft)
        assert draft.content == content_b
        assert draft.previous_content == content_a
        assert (
            db_session.query(WriterDraftRevision)
            .filter(WriterDraftRevision.draft_id == draft.id)
            .count()
        ) == 1
        retry = client.post(
            f"/api/writer/drafts/{draft.id}/revisions/{rev.id}/restore",
            json={"base_content_hash": writer.content_hash(content_b)},
            headers=_auth(token),
        )
        assert retry.status_code == 200, retry.text
        assert retry.json()["content"] == content_a

    def test_delete_draft_cleans_up_proposals_and_revisions(
        self, client, db_session, monkeypatch
    ):
        token = _signup(client)
        uid = _uid(db_session)
        base = "Base content"
        draft = _make_draft(db_session, uid, base)
        writer.record_revision(db_session, uid, draft.id, base, "initial")
        db_session.commit()
        _mock_ai(monkeypatch, text="Changed content")
        prop = _propose(client, token, draft.id, writer.content_hash(base)).json()
        assert db_session.query(WriterEditProposal).count() == 1
        assert db_session.query(WriterDraftRevision).count() == 1
        r = client.delete(f"/api/writer/drafts/{draft.id}", headers=_auth(token))
        assert r.status_code == 200
        assert db_session.query(WriterDraft).filter(WriterDraft.id == draft.id).count() == 0
        assert db_session.query(WriterEditProposal).filter(WriterEditProposal.id == prop["id"]).count() == 0
        assert db_session.query(WriterDraftRevision).filter(WriterDraftRevision.draft_id == draft.id).count() == 0
        # Revision/proposal routes now 404 with the draft gone.
        assert client.get(
            f"/api/writer/drafts/{draft.id}/revisions", headers=_auth(token)
        ).status_code == 404
        assert client.get(
            f"/api/writer/drafts/{draft.id}/edits/{prop['id']}", headers=_auth(token)
        ).status_code == 404


    def test_restore_oversized_revision_is_422_without_change(
        self, client, db_session, monkeypatch
    ):
        token = _signup(client)
        uid = _uid(db_session)
        draft = _make_draft(db_session, uid, "current")
        revision = WriterDraftRevision(
            user_id=uid,
            draft_id=draft.id,
            content="x" * 50,
            content_hash=writer.content_hash("x" * 50),
            origin="initial",
        )
        db_session.add(revision)
        db_session.commit()
        db_session.refresh(revision)
        monkeypatch.setattr(writer, "MAX_CONTENT", 20)
        r = client.post(
            f"/api/writer/drafts/{draft.id}/revisions/{revision.id}/restore",
            json={},
            headers=_auth(token),
        )
        assert r.status_code == 422, r.text
        db_session.refresh(draft)
        assert draft.content == "current"
        assert (
            db_session.query(WriterDraftRevision)
            .filter(WriterDraftRevision.draft_id == draft.id)
            .count()
        ) == 1

    def test_reject_failed_save_keeps_proposal_pending_and_retry_works(
        self, client, db_session, monkeypatch
    ):
        token = _signup(client)
        uid = _uid(db_session)
        base = "Base content"
        draft = _make_draft(db_session, uid, base)
        _mock_ai(monkeypatch, text="Changed content")
        prop = _propose(client, token, draft.id, writer.content_hash(base)).json()

        def boom(self):
            raise RuntimeError("disk full")

        monkeypatch.setattr(SASession, "commit", boom)
        r = client.post(
            f"/api/writer/drafts/{draft.id}/edits/{prop['id']}/reject",
            headers=_auth(token),
        )
        assert r.status_code == 500, r.text
        assert "still pending" in r.json()["detail"].lower()
        monkeypatch.undo()
        db_session.expire_all()
        assert db_session.get(WriterEditProposal, prop["id"]).status == "pending"
        retry = client.post(
            f"/api/writer/drafts/{draft.id}/edits/{prop['id']}/reject",
            headers=_auth(token),
        )
        assert retry.status_code == 200
        assert retry.json() == {"ok": True, "status": "rejected"}

    def test_source_associations_unchanged_across_propose_reject_restore(
        self, client, db_session, monkeypatch
    ):
        token = _signup(client)
        uid = _uid(db_session)
        doc = _make_doc(db_session, uid, title="Keep Me", text="Do not change")
        base = f"Original [note:{doc.id}]"
        draft = _make_draft(db_session, uid, base, source_ids=[doc.id])
        before_ids = draft.source_document_ids
        before_snapshot = draft.source_snapshot_json
        before_doc = (
            doc.extracted_text,
            doc.title,
            doc.content_hash,
            doc.status,
            doc.char_count,
            doc.updated_at,
        )
        writer.record_revision(db_session, uid, draft.id, base, "initial")
        db_session.commit()
        _mock_ai(monkeypatch, text=f"Changed [note:{doc.id}]")
        prop = _propose(client, token, draft.id, writer.content_hash(base)).json()
        reject = client.post(
            f"/api/writer/drafts/{draft.id}/edits/{prop['id']}/reject",
            headers=_auth(token),
        )
        assert reject.status_code == 200
        db_session.refresh(draft)
        assert (draft.source_document_ids, draft.source_snapshot_json) == (
            before_ids,
            before_snapshot,
        )
        # Change current content and restore the initial revision.
        upd = client.put(
            f"/api/writer/drafts/{draft.id}",
            json={"content": "Different", "base_content_hash": writer.content_hash(base)},
            headers=_auth(token),
        )
        assert upd.status_code == 200
        rev = (
            db_session.query(WriterDraftRevision)
            .filter(WriterDraftRevision.draft_id == draft.id)
            .order_by(WriterDraftRevision.id.asc())
            .first()
        )
        restore = client.post(
            f"/api/writer/drafts/{draft.id}/revisions/{rev.id}/restore",
            json={"base_content_hash": writer.content_hash("Different")},
            headers=_auth(token),
        )
        assert restore.status_code == 200, restore.text
        db_session.refresh(draft)
        db_session.refresh(doc)
        assert (draft.source_document_ids, draft.source_snapshot_json) == (
            before_ids,
            before_snapshot,
        )
        assert (
            doc.extracted_text,
            doc.title,
            doc.content_hash,
            doc.status,
            doc.char_count,
            doc.updated_at,
        ) == before_doc


# ---------------------------------------------------------------------------
# Ownership / isolation
# ---------------------------------------------------------------------------


class TestOwnership:
    def test_foreign_user_gets_404_for_all_edit_and_revision_routes(
        self, client, db_session, monkeypatch
    ):
        token_a = _signup(client, "own-a", "owna@test.com")
        token_b = _signup(client, "own-b", "ownb@test.com")
        uid_a = _uid(db_session, "owna@test.com")
        base = "Base content"
        draft = _make_draft(db_session, uid_a, base)
        writer.record_revision(db_session, uid_a, draft.id, base, "initial")
        db_session.commit()
        rev = (
            db_session.query(WriterDraftRevision)
            .filter(WriterDraftRevision.draft_id == draft.id)
            .first()
        )
        _mock_ai(monkeypatch, text="Changed content")
        prop = _propose(client, token_a, draft.id, writer.content_hash(base)).json()
        hunk_ids = [h["id"] for h in prop["hunks"]]

        assert _propose(client, token_b, draft.id, writer.content_hash(base)).status_code == 404
        assert client.get(
            f"/api/writer/drafts/{draft.id}/edits/{prop['id']}", headers=_auth(token_b)
        ).status_code == 404
        assert _accept(client, token_b, draft.id, prop["id"], hunk_ids).status_code == 404
        assert client.post(
            f"/api/writer/drafts/{draft.id}/edits/{prop['id']}/reject",
            headers=_auth(token_b),
        ).status_code == 404
        assert client.get(
            f"/api/writer/drafts/{draft.id}/revisions", headers=_auth(token_b)
        ).status_code == 404
        assert client.get(
            f"/api/writer/drafts/{draft.id}/revisions/{rev.id}", headers=_auth(token_b)
        ).status_code == 404
        assert client.post(
            f"/api/writer/drafts/{draft.id}/revisions/{rev.id}/restore",
            json={},
            headers=_auth(token_b),
        ).status_code == 404
        assert client.put(
            f"/api/writer/drafts/{draft.id}",
            json={"content": "x", "base_content_hash": writer.content_hash(base)},
            headers=_auth(token_b),
        ).status_code == 404

    def test_proposal_is_scoped_to_its_own_draft(self, client, db_session, monkeypatch):
        token = _signup(client)
        uid = _uid(db_session)
        draft1 = _make_draft(db_session, uid, "One")
        draft2 = _make_draft(db_session, uid, "Two")
        _mock_ai(monkeypatch, text="Changed one")
        prop = _propose(client, token, draft1.id, writer.content_hash("One")).json()
        r = client.get(
            f"/api/writer/drafts/{draft2.id}/edits/{prop['id']}", headers=_auth(token)
        )
        assert r.status_code == 404
        assert client.post(
            f"/api/writer/drafts/{draft2.id}/edits/{prop['id']}/accept",
            json={"hunk_ids": [h["id"] for h in prop["hunks"]]},
            headers=_auth(token),
        ).status_code == 404
        assert client.post(
            f"/api/writer/drafts/{draft2.id}/edits/{prop['id']}/reject",
            headers=_auth(token),
        ).status_code == 404

    def test_unknown_revision_and_cross_draft_revision_are_404(
        self, client, db_session
    ):
        token = _signup(client)
        uid = _uid(db_session)
        d1 = _make_draft(db_session, uid, "One")
        d2 = _make_draft(db_session, uid, "Two")
        writer.record_revision(db_session, uid, d1.id, "One", "initial")
        db_session.commit()
        rev = (
            db_session.query(WriterDraftRevision)
            .filter(WriterDraftRevision.draft_id == d1.id)
            .first()
        )
        assert client.get(
            f"/api/writer/drafts/{d1.id}/revisions/999999", headers=_auth(token)
        ).status_code == 404
        assert client.get(
            f"/api/writer/drafts/{d2.id}/revisions/{rev.id}", headers=_auth(token)
        ).status_code == 404
        assert client.post(
            f"/api/writer/drafts/{d2.id}/revisions/{rev.id}/restore",
            json={},
            headers=_auth(token),
        ).status_code == 404
