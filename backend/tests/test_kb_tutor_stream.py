"""GAP-08 — AI Tutor streaming (SSE), solve mode, transcript reopen and session list.

Covers: SSE event order (sources, token..., done) and error events; nothing is persisted
when the provider fails mid-stream; a provider that cannot stream gets the deterministic
cited answer; solve mode returns and stores its steps; transcripts are owner-scoped; the
session list carries title, updated_at and message_count; the new tutor_messages columns
are added to an old schema without touching rows.
"""
from __future__ import annotations

import json

import pytest


@pytest.fixture(autouse=True)
def _disable_ai_by_default(monkeypatch):
    monkeypatch.setattr("app.config.settings.AI_ENABLED", False)


def _signup(client, db_session=None, uname="stream-user", email="stream@test.com"):
    resp = client.post(
        "/api/auth/signup",
        json={"name": "Stream", "username": uname, "email": email, "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    token = resp.json()["token"]
    if db_session is not None:
        db_session.commit()  # durable across the retrieval-heavy requests that follow (see test_kb_tutor)
    return token


def _auth(token):
    return {"Authorization": f"Bearer {token}"}


def _scan_md(client, token, root, texts):
    for i, text in enumerate(texts):
        (root / f"doc{i}.md").write_text(text)
    resp = client.post(
        "/api/kb/sources",
        json={"name": "Vault", "source_type": "vault_folder", "root_path": str(root)},
        headers=_auth(token),
    )
    assert resp.status_code == 201, resp.text
    src = resp.json()
    scan = client.post(f"/api/kb/sources/{src['id']}/scan", headers=_auth(token))
    assert scan.status_code == 200, scan.text
    return src


def _events(body: str) -> list[tuple[str, dict]]:
    out = []
    for block in body.split("\n\n"):
        if not block.strip():
            continue
        name = data = None
        for line in block.splitlines():
            if line.startswith("event: "):
                name = line[len("event: "):]
            elif line.startswith("data: "):
                data = json.loads(line[len("data: "):])
        out.append((name, data))
    return out


def _stream(client, token, body):
    resp = client.post("/api/kb/tutor/chat/stream", json=body, headers=_auth(token))
    assert resp.status_code == 200, resp.text
    assert resp.headers["content-type"].startswith("text/event-stream")
    return _events(resp.text)


def _ai_on(monkeypatch, generate=None, stream=None):
    monkeypatch.setattr("app.config.settings.AI_ENABLED", True)
    monkeypatch.setattr("app.services.ai_client.ai_available", lambda: True)
    if generate is not None:
        monkeypatch.setattr("app.services.ai_client.generate", generate)
    if stream is not None:
        monkeypatch.setattr("app.services.ai_client.generate_stream", stream)


def _solve_model(prompt, max_tokens=800, **_kwargs):
    if "Plan how to answer" in prompt:
        return json.dumps({"steps": [{"goal": "Find the definition"}]})
    if "Work on this step" in prompt:
        return "The notes define it."
    return "Linear regression fits a line [source: doc0.md]."


class TestSolveMode:
    def test_solve_mode_returns_and_stores_its_steps(self, client, db_session, tmp_path, monkeypatch):
        from app.models import TutorMessage

        token = _signup(client, db_session)
        _scan_md(client, token, tmp_path, ["Linear regression predicts a continuous target from features."])
        _ai_on(monkeypatch, generate=_solve_model)
        r = client.post("/api/kb/tutor/chat", json={"message": "What is linear regression?", "mode": "solve"},
                        headers=_auth(token))
        assert r.status_code == 200, r.text
        data = r.json()
        assert data["mode"] == "solve"
        assert data["steps"][0]["goal"] == "Find the definition" and data["steps"][0]["status"] == "done"
        assert "[source:" in data["answer"]
        stored = db_session.query(TutorMessage).filter_by(session_id=data["session_id"], role="assistant").one()
        assert stored.mode == "solve"
        assert json.loads(stored.state_json)["steps"][0]["result"] == "The notes define it."

    def test_solve_mode_without_ai_gives_the_cited_fallback_and_no_steps(self, client, db_session, tmp_path):
        token = _signup(client, db_session)
        _scan_md(client, token, tmp_path, ["Linear regression predicts a continuous target from features."])
        r = client.post("/api/kb/tutor/chat", json={"message": "What is linear regression?", "mode": "solve"},
                        headers=_auth(token))
        data = r.json()
        assert data["mode"] == "solve" and data["steps"] == [] and data["ai_used"] is False
        assert "[source:" in data["answer"]

    def test_default_mode_is_chat(self, client, db_session):
        token = _signup(client, db_session)
        assert client.post("/api/kb/tutor/chat", json={"message": "hi"}, headers=_auth(token)).json()["mode"] == "chat"

    def test_unknown_mode_is_rejected(self, client, db_session):
        token = _signup(client, db_session)
        r = client.post("/api/kb/tutor/chat", json={"message": "hi", "mode": "essay"}, headers=_auth(token))
        assert r.status_code == 422


class TestStreaming:
    def test_events_are_sources_then_tokens_then_done(self, client, db_session, tmp_path, monkeypatch):
        token = _signup(client, db_session)
        _scan_md(client, token, tmp_path, ["Linear regression predicts a continuous target from features."])
        _ai_on(monkeypatch, generate=lambda prompt, max_tokens=800, **kw: "",
               stream=lambda prompt, **kw: iter(["Linear ", "regression ", "[source: doc0.md]"]))
        events = _stream(client, token, {"message": "What is linear regression?"})
        names = [n for n, _ in events]
        assert names[0] == "sources" and names[-1] == "done"
        assert names[1:-1] == ["token", "token", "token"]
        assert events[0][1]["sources"] and events[0][1]["empty_retrieval"] is False
        done = events[-1][1]
        assert done["answer"] == "Linear regression [source: doc0.md]"
        assert done["ai_used"] is True and done["mode"] == "chat"
        assert done["cited"] is True

    def test_stream_persists_the_turn_once_it_completes(self, client, db_session, tmp_path, monkeypatch):
        from app.models import TutorMessage

        token = _signup(client, db_session)
        _scan_md(client, token, tmp_path, ["Linear regression predicts a continuous target from features."])
        _ai_on(monkeypatch, generate=lambda prompt, max_tokens=800, **kw: "",
               stream=lambda prompt, **kw: iter(["A line [source: doc0.md]"]))
        events = _stream(client, token, {"message": "What is linear regression?"})
        session_id = events[-1][1]["session_id"]
        rows = db_session.query(TutorMessage).filter_by(session_id=session_id).order_by(TutorMessage.id).all()
        assert [m.role for m in rows] == ["user", "assistant"]

    def test_provider_failure_mid_stream_emits_error_and_saves_nothing(self, client, db_session, tmp_path, monkeypatch):
        from app.models import TutorMessage

        token = _signup(client, db_session)
        _scan_md(client, token, tmp_path, ["Linear regression predicts a continuous target from features."])

        def broken(prompt, **kw):
            yield "Linear "
            raise RuntimeError("provider went away")

        _ai_on(monkeypatch, generate=lambda prompt, max_tokens=800, **kw: "", stream=broken)
        events = _stream(client, token, {"message": "What is linear regression?"})
        names = [n for n, _ in events]
        assert "error" in names and "done" not in names
        assert db_session.query(TutorMessage).count() == 0

    def test_provider_without_streaming_gets_the_cited_fallback_word_by_word(self, client, db_session, tmp_path, monkeypatch):
        token = _signup(client, db_session)
        _scan_md(client, token, tmp_path, ["Linear regression predicts a continuous target from features."])
        _ai_on(monkeypatch, generate=lambda prompt, max_tokens=800, **kw: "", stream=lambda prompt, **kw: iter([]))
        events = _stream(client, token, {"message": "What is linear regression?"})
        tokens = [p["text"] for n, p in events if n == "token"]
        assert len(tokens) > 3
        done = events[-1][1]
        assert done["ai_used"] is False and "[source:" in done["answer"]

    def test_empty_retrieval_streams_the_capture_prompt(self, client, db_session):
        token = _signup(client, db_session)
        events = _stream(client, token, {"message": "Explain neural networks"})
        assert events[0][1]["empty_retrieval"] is True
        assert "don't have this in your Second Brain" in events[-1][1]["answer"]

    def test_solve_stream_includes_the_steps_in_done(self, client, db_session, tmp_path, monkeypatch):
        token = _signup(client, db_session)
        _scan_md(client, token, tmp_path, ["Linear regression predicts a continuous target from features."])
        _ai_on(monkeypatch, generate=_solve_model, stream=lambda prompt, **kw: iter([]))
        events = _stream(client, token, {"message": "What is linear regression?", "mode": "solve"})
        done = events[-1][1]
        assert done["mode"] == "solve" and done["steps"][0]["status"] == "done"

    def test_unknown_session_is_404_before_any_stream_starts(self, client, db_session):
        token = _signup(client, db_session)
        r = client.post("/api/kb/tutor/chat/stream", json={"message": "hi", "session_id": 987654},
                        headers=_auth(token))
        assert r.status_code == 404


class TestTranscript:
    def test_transcript_lists_the_turns_in_order_for_the_owner(self, client, db_session):
        token = _signup(client, db_session)
        first = client.post("/api/kb/tutor/chat", json={"message": "first question"}, headers=_auth(token)).json()
        client.post("/api/kb/tutor/chat", json={"message": "second", "session_id": first["session_id"]},
                    headers=_auth(token))
        r = client.get(f"/api/kb/tutor/sessions/{first['session_id']}", headers=_auth(token))
        assert r.status_code == 200, r.text
        body = r.json()
        assert [m["role"] for m in body["items"]] == ["user", "assistant", "user", "assistant"]
        assert body["items"][0]["content"] == "first question"
        assert body["items"][0]["mode"] == "chat" and body["items"][0]["steps"] is None

    def test_transcript_is_404_for_another_user_and_for_unknown_ids(self, client, db_session):
        token_a = _signup(client, db_session, "tr-a", "tr-a@test.com")
        token_b = _signup(client, db_session, "tr-b", "tr-b@test.com")
        sid = client.post("/api/kb/tutor/chat", json={"message": "private"}, headers=_auth(token_a)).json()["session_id"]
        assert client.get(f"/api/kb/tutor/sessions/{sid}", headers=_auth(token_b)).status_code == 404
        assert client.get("/api/kb/tutor/sessions/987654", headers=_auth(token_a)).status_code == 404

    def test_session_list_has_title_updated_at_and_message_count(self, client, db_session):
        token = _signup(client, db_session)
        sid = client.post("/api/kb/tutor/chat", json={"message": "Explain osmosis please"}, headers=_auth(token)).json()["session_id"]
        client.post("/api/kb/tutor/chat", json={"message": "and diffusion", "session_id": sid}, headers=_auth(token))
        items = client.get("/api/kb/tutor/sessions", headers=_auth(token)).json()["items"]
        item = next(i for i in items if i["id"] == sid)
        assert item["title"] == "Explain osmosis please"
        assert item["message_count"] == 4
        assert item["updated_at"] is not None


class TestSchemaAdditions:
    def test_old_tutor_messages_table_gains_mode_and_state(self, monkeypatch):
        import app.database as database
        from app.database import Base
        from sqlalchemy import create_engine, inspect, text
        from sqlalchemy.pool import StaticPool
        import app.models  # noqa: F401

        engine = create_engine("sqlite://", poolclass=StaticPool)
        Base.metadata.create_all(bind=engine, tables=[t for t in Base.metadata.sorted_tables if t.name != "tutor_messages"])
        with engine.begin() as conn:
            conn.execute(text(
                "CREATE TABLE tutor_messages (id INTEGER PRIMARY KEY, session_id INTEGER, user_id INTEGER, "
                "role VARCHAR(10), content TEXT, sources TEXT, created_at DATETIME)"
            ))
            conn.execute(text("INSERT INTO tutor_messages (id, session_id, user_id, role, content) "
                              "VALUES (1, 1, 1, 'user', 'kept')"))
        monkeypatch.setattr(database, "engine", engine)
        database.migrate_schema()
        cols = {c["name"] for c in inspect(engine).get_columns("tutor_messages")}
        assert {"mode", "state_json"} <= cols
        with engine.connect() as conn:
            row = conn.execute(text("SELECT content, mode FROM tutor_messages WHERE id = 1")).one()
        assert row.content == "kept" and row.mode is None
