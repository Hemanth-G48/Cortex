"""Feature 4a — Writer: draft from selected Second Brain notes.

Covers source selection/ownership, deleted/foreign note refusal, size cap,
purpose and length prompt mappings, AI-off plain draft, provider failure modes,
citation validation, persistence/reopen/delete/download, previous_content,
duplicate-save prevention and the shared daily budget.

All AI calls are mocked (ai_client.ai_status / ai_client.generate_checked) or
routed through httpx.MockTransport; no real network or real DB is touched.
"""
from __future__ import annotations

import json
import uuid

import httpx
import pytest

from app.config import settings
from app.models import KbChunk, KbDocument, KbGenerationLog, User, WriterDraft
from app.services import ai_client, ai_providers, writer
from app.services.security import decode_bearer_token

AUTH = "Authorization"


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _signup(client, uname: str = "writer-user", email: str = "writer@test.com") -> str:
    resp = client.post(
        "/api/auth/signup",
        json={
            "name": "Writer",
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


def _uid(db, email: str = "writer@test.com") -> int:
    user = db.query(User).filter(User.email == email).first()
    assert user is not None
    return user.id


def _make_doc(
    db,
    user_id: int,
    title: str = "Cell Biology",
    text: str = "# Cell Biology\n\nCells are the basic unit of life.",
    *,
    status: str = "new",
    with_chunk: bool = False,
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
    if with_chunk and text:
        db.add(
            KbChunk(
                user_id=user_id,
                document_id=doc.id,
                seq=0,
                content=text,
                char_start=0,
                char_end=len(text),
                heading_path="Intro",
                token_estimate=max(1, len(text) // 4),
            )
        )
        db.commit()
    return doc


def _mock_ready(monkeypatch, *, text: str | None = "# Draft\n\nGrounded [note:1]", error=None, calls=None):
    """Make the writer believe AI is ready and control the generation result."""
    monkeypatch.setattr(ai_client, "ai_status", lambda: ("ready", None))

    def fake_checked(prompt, max_tokens=2048, temperature=0.7, model=None):
        if calls is not None:
            calls.append({"prompt": prompt, "max_tokens": max_tokens, "temperature": temperature, "model": model})
        if error is not None:
            return None, error[0], error[1]
        return text, None, None

    monkeypatch.setattr(ai_client, "generate_checked", fake_checked)


def _create_payload(doc_ids: list[int], **overrides) -> dict:
    payload = {
        "title": "My Draft",
        "source_document_ids": doc_ids,
        "purpose": "study_notes",
        "length": "medium",
        "instructions": "Focus on definitions.",
    }
    payload.update(overrides)
    return payload


# ---------------------------------------------------------------------------
# Purpose / length configuration mapping
# ---------------------------------------------------------------------------


class TestConfigMappings:
    def test_all_required_purposes_exist(self):
        assert set(writer.PURPOSES) == {
            "study_notes",
            "summary",
            "report",
            "essay",
            "technical_documentation",
            "project_documentation",
            "revision_material",
        }
        for key, cfg in writer.PURPOSES.items():
            assert cfg["label"]
            assert cfg["guidance"]

    def test_lengths_are_short_medium_long_with_medium_default(self):
        assert set(writer.LENGTHS) == {"short", "medium", "long"}
        assert writer.DEFAULT_LENGTH == "medium"
        short, medium, long = (writer.LENGTHS[k] for k in ("short", "medium", "long"))
        assert short["min_words"] < short["max_words"] < medium["min_words"]
        assert medium["min_words"] < medium["max_words"] < long["min_words"]
        assert short["max_tokens"] < medium["max_tokens"] < long["max_tokens"]

    @pytest.mark.parametrize("purpose", list(writer.PURPOSES))
    def test_purpose_guidance_reaches_prompt(self, purpose):
        prompt = writer.build_prompt(
            title="T",
            purpose=purpose,
            length="medium",
            instructions=None,
            sources=[{"id": 7, "title": "Note 7", "text": "Source body"}],
        )
        assert writer.PURPOSES[purpose]["guidance"] in prompt
        assert "[note:7]" in prompt
        assert "Source body" in prompt

    @pytest.mark.parametrize("length", list(writer.LENGTHS))
    def test_length_changes_prompt_word_range_not_truncation(self, length):
        prompt = writer.build_prompt(
            title="T",
            purpose="study_notes",
            length=length,
            instructions=None,
            sources=[{"id": 1, "title": "N", "text": "Body"}],
        )
        cfg = writer.LENGTHS[length]
        assert f"{cfg['min_words']}-{cfg['max_words']} words" in prompt
        assert "Do not stop early" in prompt or "do not truncate" in prompt.lower()
        other = "long" if length != "long" else "short"
        other_cfg = writer.LENGTHS[other]
        assert f"{other_cfg['min_words']}-{other_cfg['max_words']} words" not in prompt

    def test_prompt_contains_grounding_rules_and_instructions(self):
        prompt = writer.build_prompt(
            title="T",
            purpose="report",
            length="short",
            instructions="Use formal tone",
            sources=[{"id": 3, "title": "N", "text": "Body"}],
        )
        assert "Use formal tone" in prompt
        assert "[note:<id>]" in prompt
        assert "Never cite" in prompt


# ---------------------------------------------------------------------------
# AI client checked generation
# ---------------------------------------------------------------------------


class TestAIClientChecked:
    def test_disabled_returns_disabled(self, monkeypatch):
        monkeypatch.setattr(settings, "AI_ENABLED", False)
        text, kind, message = ai_client.generate_checked("hello")
        assert text is None
        assert kind == "disabled"
        assert message

    def test_unconfigured_provider_is_unavailable(self, monkeypatch):
        monkeypatch.setattr(settings, "AI_ENABLED", True)
        monkeypatch.setattr(ai_providers, "get_registry", lambda: _EmptyRegistry())
        text, kind, _ = ai_client.generate_checked("hello")
        assert text is None
        assert kind == "unavailable"

    def test_invalid_config_is_reported(self, monkeypatch, tmp_path):
        reg = ai_providers.ProviderRegistry(path=tmp_path / "p.json")
        reg.create(name="Broken", provider_type="custom", base_url="http://mock.local/v1", model="m")
        reg._providers[0].base_url = ""
        monkeypatch.setattr(settings, "AI_ENABLED", True)
        monkeypatch.setattr(ai_providers, "get_registry", lambda: reg)
        text, kind, message = ai_client.generate_checked("hello")
        assert text is None
        assert kind == "invalid_config"
        assert "base URL" in message or "URL" in message

    def _mock_provider(self, monkeypatch, tmp_path, handler):
        reg = ai_providers.ProviderRegistry(path=tmp_path / "prov.json")
        reg.create(
            name="Mock",
            provider_type="custom",
            base_url="http://mock.local/v1",
            api_key="k",
            model="m",
        )
        monkeypatch.setattr(settings, "AI_ENABLED", True)
        monkeypatch.setattr(ai_providers, "get_registry", lambda: reg)

        def _client(config, timeout=ai_providers.DEFAULT_TIMEOUT):
            return httpx.Client(
                base_url=config.base_url.rstrip("/"),
                timeout=timeout,
                transport=httpx.MockTransport(handler),
            )

        monkeypatch.setattr(ai_providers, "_client", _client)

    def test_provider_429_is_rate_limit(self, monkeypatch, tmp_path):
        self._mock_provider(
            monkeypatch, tmp_path,
            lambda request: httpx.Response(429, json={"error": "slow down"}),
        )
        text, kind, message = ai_client.generate_checked("hello")
        assert text is None
        assert kind == "rate_limit"
        assert "429" in message or "rate" in message.lower()

    def test_provider_timeout_is_timeout(self, monkeypatch, tmp_path):
        def handler(request):
            raise httpx.ReadTimeout("timed out", request=request)

        self._mock_provider(monkeypatch, tmp_path, handler)
        text, kind, message = ai_client.generate_checked("hello")
        assert text is None
        assert kind == "timeout"
        assert "timeout" in message.lower()

    def test_provider_empty_content_is_empty_output(self, monkeypatch, tmp_path):
        self._mock_provider(
            monkeypatch, tmp_path,
            lambda request: httpx.Response(200, json={"choices": [{"message": {"content": ""}}]}),
        )
        text, kind, _ = ai_client.generate_checked("hello")
        assert text is None
        assert kind == "empty_output"

    def test_provider_malformed_json_is_malformed_output(self, monkeypatch, tmp_path):
        self._mock_provider(
            monkeypatch, tmp_path,
            lambda request: httpx.Response(200, content=b"not json", headers={"Content-Type": "text/plain"}),
        )
        text, kind, _ = ai_client.generate_checked("hello")
        assert text is None
        assert kind == "malformed_output"

    def test_provider_interrupted_connection(self, monkeypatch, tmp_path):
        def handler(request):
            raise httpx.RemoteProtocolError("peer closed connection", request=request)

        self._mock_provider(monkeypatch, tmp_path, handler)
        text, kind, _ = ai_client.generate_checked("hello")
        assert text is None
        assert kind == "interrupted"

    def test_success_returns_text(self, monkeypatch, tmp_path):
        self._mock_provider(
            monkeypatch, tmp_path,
            lambda request: httpx.Response(200, json={"choices": [{"message": {"content": "ok text"}}]}),
        )
        text, kind, message = ai_client.generate_checked("hello")
        assert (text, kind, message) == ("ok text", None, None)


class _EmptyRegistry:
    def active(self):
        return None


# ---------------------------------------------------------------------------
# Source selection / ownership / size cap
# ---------------------------------------------------------------------------


class TestSources:
    def test_requires_at_least_one_note(self, client, db_session, monkeypatch):
        token = _signup(client)
        _mock_ready(monkeypatch)
        r = client.post(
            "/api/writer/drafts",
            json=_create_payload([]),
            headers=_auth(token),
        )
        assert r.status_code == 422

    def test_more_than_ten_notes_rejected(self, client, db_session, monkeypatch):
        token = _signup(client)
        uid = _uid(db_session)
        _mock_ready(monkeypatch)
        ids = [_make_doc(db_session, uid, f"Note {i}").id for i in range(11)]
        r = client.post(
            "/api/writer/drafts",
            json=_create_payload(ids),
            headers=_auth(token),
        )
        assert r.status_code == 422

    def test_ten_notes_allowed(self, client, db_session, monkeypatch):
        token = _signup(client)
        uid = _uid(db_session)
        _mock_ready(monkeypatch, text="# Draft [note:1]")
        ids = [_make_doc(db_session, uid, f"Note {i}").id for i in range(10)]
        r = client.post("/api/writer/drafts", json=_create_payload(ids), headers=_auth(token))
        assert r.status_code == 201, r.text

    def test_foreign_note_refused(self, client, db_session, monkeypatch):
        token_a = _signup(client, "w-a", "wa@test.com")
        token_b = _signup(client, "w-b", "wb@test.com")
        uid_a = _uid(db_session, "wa@test.com")
        _mock_ready(monkeypatch)
        doc = _make_doc(db_session, uid_a, "A note")
        r = client.post(
            "/api/writer/drafts",
            json=_create_payload([doc.id]),
            headers=_auth(token_b),
        )
        assert r.status_code == 404
        assert db_session.query(WriterDraft).count() == 0

    def test_deleted_note_refused(self, client, db_session, monkeypatch):
        token = _signup(client)
        uid = _uid(db_session)
        _mock_ready(monkeypatch)
        doc = _make_doc(db_session, uid, "Gone", status="deleted")
        r = client.post("/api/writer/drafts", json=_create_payload([doc.id]), headers=_auth(token))
        assert r.status_code == 404
        assert db_session.query(WriterDraft).count() == 0

    def test_missing_note_refused(self, client, db_session, monkeypatch):
        token = _signup(client)
        _mock_ready(monkeypatch)
        r = client.post("/api/writer/drafts", json=_create_payload([99999]), headers=_auth(token))
        assert r.status_code == 404

    def test_empty_source_text_refused(self, client, db_session, monkeypatch):
        token = _signup(client)
        uid = _uid(db_session)
        _mock_ready(monkeypatch)
        doc = _make_doc(db_session, uid, "Blank", text="")
        r = client.post("/api/writer/drafts", json=_create_payload([doc.id]), headers=_auth(token))
        assert r.status_code == 422
        assert "no text" in r.json()["detail"].lower()

    def test_uses_existing_chunk_retrieval_with_headings(self, client, db_session, monkeypatch):
        token = _signup(client)
        uid = _uid(db_session)
        calls = []
        _mock_ready(monkeypatch, text="# Draft [note:1]", calls=calls)
        doc = _make_doc(db_session, uid, "Chunked", text="Chunk body here", with_chunk=True)
        r = client.post("/api/writer/drafts", json=_create_payload([doc.id]), headers=_auth(token))
        assert r.status_code == 201, r.text
        assert "## Intro" in calls[0]["prompt"]
        assert "Chunk body here" in calls[0]["prompt"]
        assert f"[note:{doc.id}]" in calls[0]["prompt"]

    def test_combined_size_cap_enforced(self, client, db_session, monkeypatch):
        token = _signup(client)
        uid = _uid(db_session)
        _mock_ready(monkeypatch)
        doc = _make_doc(db_session, uid, "Huge", text="x" * (writer.MAX_SOURCE_CHARS + 1))
        r = client.post("/api/writer/drafts", json=_create_payload([doc.id]), headers=_auth(token))
        assert r.status_code == 413
        assert "limit" in r.json()["detail"].lower()
        assert db_session.query(WriterDraft).count() == 0

    def test_source_notes_unchanged_after_generation(self, client, db_session, monkeypatch):
        token = _signup(client)
        uid = _uid(db_session)
        _mock_ready(monkeypatch, text="# Draft [note:1]")
        doc = _make_doc(db_session, uid, "Original", text="Original body", with_chunk=True)
        before = (
            doc.extracted_text,
            doc.title,
            doc.content_hash,
            doc.status,
            doc.char_count,
            doc.updated_at,
            db_session.query(KbChunk).filter(KbChunk.document_id == doc.id).count(),
        )
        r = client.post("/api/writer/drafts", json=_create_payload([doc.id]), headers=_auth(token))
        assert r.status_code == 201, r.text
        db_session.refresh(doc)
        after = (
            doc.extracted_text,
            doc.title,
            doc.content_hash,
            doc.status,
            doc.char_count,
            doc.updated_at,
            db_session.query(KbChunk).filter(KbChunk.document_id == doc.id).count(),
        )
        assert after == before


# ---------------------------------------------------------------------------
# AI-off fallback and provider failures
# ---------------------------------------------------------------------------


class TestGenerationModes:
    def test_ai_disabled_produces_labelled_plain_draft(self, client, db_session, monkeypatch):
        token = _signup(client)
        uid = _uid(db_session)
        monkeypatch.setattr(settings, "AI_ENABLED", False)
        doc1 = _make_doc(db_session, uid, "Mitosis", text="Mitosis has four phases.")
        doc2 = _make_doc(db_session, uid, "Meiosis", text="Meiosis makes gametes.")
        r = client.post(
            "/api/writer/drafts",
            json=_create_payload([doc1.id, doc2.id]),
            headers=_auth(token),
        )
        assert r.status_code == 201, r.text
        data = r.json()
        assert data["ai_generated"] is False
        assert data["generator"] == "fallback"
        assert "not AI-generated" in data["content"]
        assert "## Mitosis" in data["content"]
        assert "## Meiosis" in data["content"]
        assert "Mitosis has four phases." in data["content"]
        assert "Meiosis makes gametes." in data["content"]
        assert f"note:{doc1.id}" in data["content"]
        # No budget row is recorded for the deterministic fallback.
        assert db_session.query(KbGenerationLog).count() == 0

    def test_unconfigured_provider_produces_plain_draft(self, client, db_session, monkeypatch):
        token = _signup(client)
        uid = _uid(db_session)
        monkeypatch.setattr(ai_client, "ai_status", lambda: ("unconfigured", "No AI provider is configured."))
        doc = _make_doc(db_session, uid, "Only note", text="Note text.")
        r = client.post("/api/writer/drafts", json=_create_payload([doc.id]), headers=_auth(token))
        assert r.status_code == 201, r.text
        data = r.json()
        assert data["generator"] == "fallback"
        assert data["ai_generated"] is False
        assert "not AI-generated" in data["content"]

    def test_invalid_config_returns_actionable_error_and_saves_nothing(self, client, db_session, monkeypatch):
        token = _signup(client)
        uid = _uid(db_session)
        monkeypatch.setattr(ai_client, "ai_status", lambda: ("invalid_config", "Provider 'X' has no model selected."))
        doc = _make_doc(db_session, uid, "N", text="Text.")
        r = client.post("/api/writer/drafts", json=_create_payload([doc.id]), headers=_auth(token))
        assert r.status_code == 503
        detail = r.json()["detail"]
        assert "no model selected" in detail
        assert "Settings" in detail or "provider" in detail.lower()
        assert db_session.query(WriterDraft).count() == 0

    @pytest.mark.parametrize(
        "kind,status,needle",
        [
            ("unavailable", 503, "unavailable"),
            ("invalid_config", 503, "configuration"),
            ("rate_limit", 429, "rate"),
            ("timeout", 504, "timed out"),
            ("malformed_output", 502, "malformed"),
            ("empty_output", 502, "empty"),
            ("interrupted", 502, "interrupted"),
            ("auth", 502, "credentials"),
        ],
    )
    def test_provider_failure_modes_save_nothing(self, client, db_session, monkeypatch, kind, status, needle):
        token = _signup(client)
        uid = _uid(db_session)
        _mock_ready(monkeypatch, error=(kind, f"detail about {kind}"))
        doc = _make_doc(db_session, uid, "N", text="Text.")
        r = client.post("/api/writer/drafts", json=_create_payload([doc.id]), headers=_auth(token))
        assert r.status_code == status, r.text
        assert needle in r.json()["detail"].lower()
        assert "Nothing was saved" in r.json()["detail"] or status in (429, 503, 504)
        assert db_session.query(WriterDraft).count() == 0
        assert db_session.query(KbGenerationLog).count() == 0

    def test_ai_success_records_budget_and_generates_once(self, client, db_session, monkeypatch):
        token = _signup(client)
        uid = _uid(db_session)
        calls = []
        _mock_ready(monkeypatch, text="# Draft [note:1]", calls=calls)
        doc = _make_doc(db_session, uid, "N", text="Text.")
        r = client.post("/api/writer/drafts", json=_create_payload([doc.id]), headers=_auth(token))
        assert r.status_code == 201, r.text
        data = r.json()
        assert data["ai_generated"] is True
        assert data["generator"] == "ai"
        assert len(calls) == 1
        assert calls[0]["max_tokens"] == writer.LENGTHS["medium"]["max_tokens"]
        assert db_session.query(KbGenerationLog).count() == 1
        assert db_session.query(KbGenerationLog).first().kind == "writer"

    def test_budget_exhausted_returns_429_and_saves_nothing(self, client, db_session, monkeypatch):
        token = _signup(client)
        uid = _uid(db_session)
        calls = []
        _mock_ready(monkeypatch, text="# Draft [note:1]", calls=calls)
        for _ in range(settings.KB_DAILY_GEN_LIMIT):
            db_session.add(KbGenerationLog(user_id=uid, kind="summary"))
        db_session.commit()
        doc = _make_doc(db_session, uid, "N", text="Text.")
        r = client.post("/api/writer/drafts", json=_create_payload([doc.id]), headers=_auth(token))
        assert r.status_code == 429
        assert "budget" in r.json()["detail"].lower()
        assert calls == []
        assert db_session.query(WriterDraft).count() == 0

    def test_invalid_purpose_and_length_rejected(self, client, db_session, monkeypatch):
        token = _signup(client)
        uid = _uid(db_session)
        _mock_ready(monkeypatch)
        doc = _make_doc(db_session, uid, "N", text="Text.")
        r1 = client.post("/api/writer/drafts", json=_create_payload([doc.id], purpose="poem"), headers=_auth(token))
        r2 = client.post("/api/writer/drafts", json=_create_payload([doc.id], length="epic"), headers=_auth(token))
        assert r1.status_code == 422
        assert r2.status_code == 422


# ---------------------------------------------------------------------------
# Grounding / citation validation
# ---------------------------------------------------------------------------


class TestGrounding:
    def test_valid_and_invalid_citations_validated(self, client, db_session, monkeypatch):
        token = _signup(client)
        uid = _uid(db_session)
        d1 = _make_doc(db_session, uid, "One", text="First body.")
        d2 = _make_doc(db_session, uid, "Two", text="Second body.")
        text = f"# Draft\n\nFrom one [note:{d1.id}], invented [note:99999]. Also from two [[note:{d2.id}]]."
        _mock_ready(monkeypatch, text=text)
        r = client.post("/api/writer/drafts", json=_create_payload([d1.id, d2.id]), headers=_auth(token))
        assert r.status_code == 201, r.text
        data = r.json()
        assert "[note:99999]" not in data["content"]
        assert "[note:99999]" not in data["content"].replace(" ", "")
        assert f"[note:{d1.id}]" in data["content"]
        assert f"[note:{d2.id}]" in data["content"]
        assert "[[note:" not in data["content"]
        g = data["grounding"]
        assert g["cited_source_ids"] == [d1.id, d2.id]
        assert g["uncited_source_ids"] == []
        assert g["invalid_citations"] == [99999]
        assert g["grounded"] is True
        assert g["fully_cited"] is True
        assert any("99999" in w for w in g["warnings"])

    def test_uncited_source_flagged(self, client, db_session, monkeypatch):
        token = _signup(client)
        uid = _uid(db_session)
        d1 = _make_doc(db_session, uid, "One", text="First body.")
        d2 = _make_doc(db_session, uid, "Two", text="Second body.")
        _mock_ready(monkeypatch, text=f"# Draft\n\nOnly one [note:{d1.id}].")
        r = client.post("/api/writer/drafts", json=_create_payload([d1.id, d2.id]), headers=_auth(token))
        assert r.status_code == 201, r.text
        g = r.json()["grounding"]
        assert g["cited_source_ids"] == [d1.id]
        assert g["uncited_source_ids"] == [d2.id]
        assert g["fully_cited"] is False
        assert any("not cited" in w.lower() for w in g["warnings"])

    def test_no_valid_citations_flagged_not_grounded(self, client, db_session, monkeypatch):
        token = _signup(client)
        uid = _uid(db_session)
        d1 = _make_doc(db_session, uid, "One", text="First body.")
        _mock_ready(monkeypatch, text="# Draft\n\nUnsupported claim [note:12345] and prose.")
        r = client.post("/api/writer/drafts", json=_create_payload([d1.id]), headers=_auth(token))
        assert r.status_code == 201, r.text
        data = r.json()
        g = data["grounding"]
        assert g["grounded"] is False
        assert g["cited_source_ids"] == []
        assert g["invalid_citations"] == [12345]
        assert any("does not cite" in w.lower() for w in g["warnings"])

    def test_elaboration_markers_counted(self, client, db_session, monkeypatch):
        token = _signup(client)
        uid = _uid(db_session)
        d1 = _make_doc(db_session, uid, "One", text="First body.")
        _mock_ready(monkeypatch, text=f"Fact [note:{d1.id}]. My own view [elaboration].")
        r = client.post("/api/writer/drafts", json=_create_payload([d1.id]), headers=_auth(token))
        assert r.status_code == 201, r.text
        assert r.json()["grounding"]["elaboration_markers"] == 1

    def test_removing_invalid_marker_preserves_markdown_whitespace(self):
        content = "    indented code line\n\nFact [note:1]   continues [note:999]."
        cleaned, grounding = writer.validate_grounding(content, [1])
        assert "    indented code line" in cleaned
        assert "Fact [note:1]   continues ." in cleaned
        assert grounding["invalid_citations"] == [999]


# ---------------------------------------------------------------------------
# Persistence, reopen, edit, delete, download, duplicate prevention
# ---------------------------------------------------------------------------


class TestDraftsCRUD:
    def test_create_list_detail_update_reopen_delete(self, client, db_session, monkeypatch):
        token = _signup(client)
        uid = _uid(db_session)
        _mock_ready(monkeypatch, text=f"# First\n\nBody text.")
        doc = _make_doc(db_session, uid, "Source A", text="Source text.")
        r = client.post(
            "/api/writer/drafts",
            json=_create_payload([doc.id], title="Initial Title"),
            headers=_auth(token),
        )
        assert r.status_code == 201, r.text
        created = r.json()
        draft_id = created["id"]
        assert created["content"] == "# First\n\nBody text."
        assert created["source_document_ids"] == [doc.id]
        assert created["sources"][0]["title"] == "Source A"
        assert created["previous_content"] is None

        # List omits content.
        lst = client.get("/api/writer/drafts", headers=_auth(token))
        assert lst.status_code == 200
        items = lst.json()
        assert len(items) == 1
        assert items[0]["id"] == draft_id
        assert "content" not in items[0]

        # Reopen.
        detail = client.get(f"/api/writer/drafts/{draft_id}", headers=_auth(token))
        assert detail.status_code == 200
        assert detail.json()["content"] == "# First\n\nBody text."
        assert detail.json()["sources"][0]["id"] == doc.id

        # Edit content -> previous_content keeps the old text.
        upd = client.put(
            f"/api/writer/drafts/{draft_id}",
            json={"title": "Updated Title", "content": "Edited body."},
            headers=_auth(token),
        )
        assert upd.status_code == 200, upd.text
        data = upd.json()
        assert data["title"] == "Updated Title"
        assert data["content"] == "Edited body."
        assert data["previous_content"] == "# First\n\nBody text."

        # Saving identical content again does not rotate previous_content.
        upd2 = client.put(
            f"/api/writer/drafts/{draft_id}",
            json={"content": "Edited body."},
            headers=_auth(token),
        )
        assert upd2.status_code == 200
        assert upd2.json()["previous_content"] == "# First\n\nBody text."

        # Reopen after edit.
        again = client.get(f"/api/writer/drafts/{draft_id}", headers=_auth(token))
        assert again.json()["content"] == "Edited body."

        # Download markdown.
        dl = client.get(f"/api/writer/drafts/{draft_id}/download", headers=_auth(token))
        assert dl.status_code == 200
        assert dl.headers["content-type"].startswith("text/markdown")
        assert "attachment" in dl.headers["content-disposition"]
        body = dl.text
        assert "Updated Title" in body
        assert "Edited body." in body

        # Delete.
        d = client.delete(f"/api/writer/drafts/{draft_id}", headers=_auth(token))
        assert d.status_code == 200
        assert client.get(f"/api/writer/drafts/{draft_id}", headers=_auth(token)).status_code == 404

    def test_foreign_draft_not_visible_or_mutable(self, client, db_session, monkeypatch):
        token_a = _signup(client, "crud-a", "cruda@test.com")
        token_b = _signup(client, "crud-b", "crudb@test.com")
        uid_a = _uid(db_session, "cruda@test.com")
        _mock_ready(monkeypatch, text="# D [note:1]")
        doc = _make_doc(db_session, uid_a, "S", text="T")
        created = client.post(
            "/api/writer/drafts", json=_create_payload([doc.id]), headers=_auth(token_a)
        ).json()
        did = created["id"]

        assert client.get("/api/writer/drafts", headers=_auth(token_b)).json() == []
        assert client.get(f"/api/writer/drafts/{did}", headers=_auth(token_b)).status_code == 404
        assert client.put(f"/api/writer/drafts/{did}", json={"content": "x"}, headers=_auth(token_b)).status_code == 404
        assert client.delete(f"/api/writer/drafts/{did}", headers=_auth(token_b)).status_code == 404
        assert client.get(f"/api/writer/drafts/{did}/download", headers=_auth(token_b)).status_code == 404

    def test_duplicate_request_id_returns_same_draft(self, client, db_session, monkeypatch):
        token = _signup(client)
        uid = _uid(db_session)
        calls = []
        _mock_ready(monkeypatch, text="# D [note:1]", calls=calls)
        doc = _make_doc(db_session, uid, "S", text="T")
        payload = _create_payload([doc.id], client_request_id="req-123")
        first = client.post("/api/writer/drafts", json=payload, headers=_auth(token))
        assert first.status_code == 201
        second = client.post("/api/writer/drafts", json=payload, headers=_auth(token))
        assert second.status_code == 200
        assert second.json()["id"] == first.json()["id"]
        assert len(calls) == 1
        assert db_session.query(WriterDraft).count() == 1
        assert db_session.query(KbGenerationLog).count() == 1

    def test_same_request_id_from_other_user_is_isolated(self, client, db_session, monkeypatch):
        token_a = _signup(client, "dup-a", "dupa@test.com")
        token_b = _signup(client, "dup-b", "dupb@test.com")
        uid_a = _uid(db_session, "dupa@test.com")
        uid_b = _uid(db_session, "dupb@test.com")
        _mock_ready(monkeypatch, text="# D")
        doc_a = _make_doc(db_session, uid_a, "SA", text="TA")
        doc_b = _make_doc(db_session, uid_b, "SB", text="TB")
        payload = _create_payload([doc_a.id], client_request_id="same-id")
        first = client.post("/api/writer/drafts", json=payload, headers=_auth(token_a))
        payload_b = _create_payload([doc_b.id], client_request_id="same-id")
        second = client.post("/api/writer/drafts", json=payload_b, headers=_auth(token_b))
        assert first.status_code == 201
        assert second.status_code == 201
        assert second.json()["id"] != first.json()["id"]

    def test_empty_update_rejected_and_limits_enforced(self, client, db_session, monkeypatch):
        token = _signup(client)
        uid = _uid(db_session)
        _mock_ready(monkeypatch, text="# D [note:1]")
        doc = _make_doc(db_session, uid, "S", text="T")
        did = client.post(
            "/api/writer/drafts", json=_create_payload([doc.id]), headers=_auth(token)
        ).json()["id"]
        assert client.put(f"/api/writer/drafts/{did}", json={}, headers=_auth(token)).status_code == 422
        too_long = {"content": "x" * (writer.MAX_CONTENT + 1)}
        assert client.put(f"/api/writer/drafts/{did}", json=too_long, headers=_auth(token)).status_code == 422
        long_title = {"title": "x" * (writer.MAX_TITLE + 1)}
        assert client.put(f"/api/writer/drafts/{did}", json=long_title, headers=_auth(token)).status_code == 422

    def test_options_endpoint_exposes_configurable_mappings(self, client):
        r = client.get("/api/writer/options")
        assert r.status_code == 200
        data = r.json()
        assert [p["key"] for p in data["purposes"]] == list(writer.PURPOSES)
        assert [l["key"] for l in data["lengths"]] == ["short", "medium", "long"]
        assert data["default_length"] == "medium"
        assert data["max_sources"] == 10
        medium = next(l for l in data["lengths"] if l["key"] == "medium")
        assert medium["min_words"] == writer.LENGTHS["medium"]["min_words"]
        assert medium["max_words"] == writer.LENGTHS["medium"]["max_words"]
