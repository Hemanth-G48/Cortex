"""Streaming AI chat tests (token / done / error SSE events + history trim).

Hermetic: ``ai_client`` is monkeypatched; no real model is ever called.
"""
from __future__ import annotations

import json

import pytest

from app.routers import ai as ai_router
from app.services import ai_client


def _parse_sse(text: str) -> list[tuple[str, dict]]:
    events: list[tuple[str, dict]] = []
    for block in text.strip().split("\n\n"):
        if not block.strip():
            continue
        name = "message"
        payload = None
        for line in block.splitlines():
            if line.startswith("event:"):
                name = line[6:].strip()
            elif line.startswith("data:"):
                payload = json.loads(line[5:].strip())
        if payload is not None:
            events.append((name, payload))
    return events


def test_chat_stream_yields_token_then_done(client, monkeypatch):
    monkeypatch.setattr(ai_client, "ai_available", lambda: True)

    def fake_stream(prompt, max_tokens=600, temperature=0.7, model=None, history=None):
        yield "Hello "
        yield "world"
        yield "!"

    monkeypatch.setattr(ai_client, "generate_stream", fake_stream)
    resp = client.post("/api/ai/chat/stream", json={"message": "hi"})
    assert resp.status_code == 200
    assert resp.headers["content-type"].startswith("text/event-stream")
    events = _parse_sse(resp.text)
    tokens = [p["text"] for n, p in events if n == "token"]
    assert tokens == ["Hello ", "world", "!"]
    done = [p for n, p in events if n == "done"]
    assert len(done) == 1
    assert done[0]["message"] == "Hello world!"
    assert done[0]["should_generate_plan"] is False


def test_chat_stream_history_trimmed_to_last_6(client, monkeypatch):
    monkeypatch.setattr(ai_client, "ai_available", lambda: True)
    captured = {}

    def fake_stream(prompt, max_tokens=600, temperature=0.7, model=None, history=None):
        captured["prompt"] = prompt
        captured["history"] = history
        yield "ok"

    monkeypatch.setattr(ai_client, "generate_stream", fake_stream)
    history = [{"role": "user", "content": f"turn-{i}"} for i in range(10)]
    resp = client.post("/api/ai/chat/stream", json={"message": "next", "history": history})
    assert resp.status_code == 200
    # History is flattened into the prompt (same form as POST /chat), trimmed
    # to the last 6 turns: turn-4 is the oldest kept, turn-0..turn-3 dropped.
    assert "turn-0" not in captured["prompt"]
    assert "turn-3" not in captured["prompt"]
    assert "turn-4" in captured["prompt"]
    assert "turn-9" in captured["prompt"]


def test_chat_stream_fallback_tokens_when_ai_unavailable(client, monkeypatch):
    monkeypatch.setattr(ai_client, "ai_available", lambda: False)
    resp = client.post("/api/ai/chat/stream", json={"message": "hello"})
    assert resp.status_code == 200
    events = _parse_sse(resp.text)
    tokens = [p["text"] for n, p in events if n == "token"]
    assert tokens, "fallback reply must still stream as token events"
    done = [p for n, p in events if n == "done"]
    assert len(done) == 1
    assert done[0]["message"] == "".join(tokens)
    assert "Hey!" in done[0]["message"]


def test_chat_stream_error_event_on_provider_failure(client, monkeypatch):
    monkeypatch.setattr(ai_client, "ai_available", lambda: True)

    def boom(prompt, max_tokens=600, temperature=0.7, model=None, history=None):
        yield "partial "
        raise RuntimeError("provider exploded")

    monkeypatch.setattr(ai_client, "generate_stream", boom)
    resp = client.post("/api/ai/chat/stream", json={"message": "hi"})
    assert resp.status_code == 200
    events = _parse_sse(resp.text)
    assert any(n == "error" for n, _ in events), events


def test_chat_stream_generator_stops_on_cancel(client, monkeypatch):
    """Cancelling (closing the generator early) must stop the provider
    stream — the generator's finally/close path is exercised, no crash."""
    monkeypatch.setattr(ai_client, "ai_available", lambda: True)
    stopped = {"closed": False}

    def fake_stream(prompt, max_tokens=600, temperature=0.7, model=None, history=None):
        try:
            yield "one "
            yield "two "
            yield "three"
        finally:
            stopped["closed"] = True

    monkeypatch.setattr(ai_client, "generate_stream", fake_stream)
    with client.stream("POST", "/api/ai/chat/stream", json={"message": "hi"}) as resp:
        assert resp.status_code == 200
        it = resp.iter_text()
        first = next(it)
        assert "token" in first or "one" in first
    # After the client disconnects/exits, the server generator is closed.
    # TestClient drives the ASGI app synchronously, so by now the token
    # source must have been closed (GeneratorExit propagated) rather than
    # left dangling — and certainly must not raise.
    assert stopped["closed"] is True


def test_chat_history_trimmed_on_non_streaming_route_too(client, monkeypatch):
    """The shared ChatRequest carries history; the non-stream route trims
    to the last 6 before building its prompt (asserted via captured prompt)."""
    monkeypatch.setattr(ai_client, "ai_available", lambda: True)
    captured = {}

    def fake_generate(prompt, max_tokens=600, temperature=0.7, model=None):
        captured["prompt"] = prompt
        return "trimmed reply"

    monkeypatch.setattr(ai_client, "generate", fake_generate)
    history = [{"role": "user", "content": f"turn-{i}"} for i in range(10)]
    resp = client.post("/api/ai/chat", json={"message": "next", "history": history})
    assert resp.status_code == 200
    assert resp.json()["message"] == "trimmed reply"
    # Only the last 6 turns (turn-4 .. turn-9) may appear in the prompt.
    assert "turn-0" not in captured["prompt"]
    assert "turn-9" in captured["prompt"]
    assert "turn-4" in captured["prompt"]


def test_non_stream_chat_unchanged_shape(client, monkeypatch):
    monkeypatch.setattr(ai_client, "ai_available", lambda: False)
    resp = client.post("/api/ai/chat", json={"message": "hello"})
    assert resp.status_code == 200
    data = resp.json()
    assert "Hey!" in data["message"]
    assert data["should_generate_plan"] is False
    assert data["ai_used"] is False


def test_ai_client_generate_stream_openai_compat(monkeypatch, tmp_path):
    """ai_client.generate_stream drives the OpenAI-compatible SSE path:
    stream=True payload, delta.content tokens yielded in order."""
    import httpx

    from app.services import ai_providers

    captured = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["json"] = json.loads(request.content or b"{}")
        body = (
            'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n'
            'data: {"choices":[{"delta":{"content":"lo"}}]}\n\n'
            "data: [DONE]\n\n"
        )
        return httpx.Response(200, content=body, headers={"Content-Type": "text/event-stream"})

    path = tmp_path / "providers-stream.json"
    reg = ai_providers.ProviderRegistry(path=path)
    reg.create(
        name="Stream Provider", provider_type="custom",
        base_url="http://mock.local/v1", api_key="test-key", model="test-model",
    )
    monkeypatch.setattr(ai_providers, "get_registry", lambda: reg)
    monkeypatch.setattr(ai_client, "ai_available", lambda: True)

    def _client(config, timeout=ai_providers.DEFAULT_TIMEOUT):
        return httpx.Client(
            base_url=config.base_url.rstrip("/"), timeout=timeout,
            transport=httpx.MockTransport(handler),
        )

    monkeypatch.setattr(ai_providers, "_client", _client)
    tokens = list(ai_client.generate_stream("hello"))
    assert tokens == ["Hel", "lo"]
    assert captured["json"]["stream"] is True
