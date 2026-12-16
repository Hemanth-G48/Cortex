"""KB_LOCAL_ONLY is enforced by destination host, in one shared guard.

Every model call goes through ``app.services.outbound``: provider requests
(generate, stream, list, test), embeddings and fastembed model loading.
Provider type names are not trusted (B2). No test opens a socket: DNS and the
inner transports are replaced.
"""

from __future__ import annotations

import socket

import httpx
import pytest

from app.config import settings
from app.services import ai_client, ai_providers, embeddings, outbound
from app.services.ai_providers import ProviderConfig

PUBLIC = "93.184.216.34"


@pytest.fixture
def local_only(monkeypatch):
    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", True)


@pytest.fixture
def dns(monkeypatch):
    """Name -> list of addresses. Unknown names fail to resolve."""
    table: dict[str, list[str]] = {}

    def fake_getaddrinfo(host, port, *args, **kwargs):
        if host not in table:
            raise socket.gaierror("no such host")
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, port)) for ip in table[host]]

    monkeypatch.setattr(outbound, "_getaddrinfo", fake_getaddrinfo)
    return table


class Recorder(httpx.BaseTransport):
    """Inner transport that records every request it is given and never connects."""

    def __init__(self, respond=None):
        self.requests: list[httpx.Request] = []
        self._respond = respond

    def handle_request(self, request):
        self.requests.append(request)
        if self._respond is not None:
            return self._respond(request)
        return httpx.Response(200, json={"ok": True}, request=request)


@pytest.fixture
def recorder(monkeypatch):
    """Both inner transports are recorders, so a request that gets through is visible."""
    local = Recorder()
    opened = Recorder()
    monkeypatch.setattr(outbound, "_local_transport", lambda: local)
    monkeypatch.setattr(outbound, "_open_transport", lambda: opened)
    local.opened = opened  # type: ignore[attr-defined]
    return local


class FakeRegistry:
    def __init__(self, active_config):
        self._active = active_config
        self.generate_calls: list[str] = []

    def active(self):
        return self._active

    def models(self):
        return ["m"]

    def generate(self, prompt, **kwargs):
        self.generate_calls.append(prompt)
        return "provider answer"


REMOTE_OPENAI = ProviderConfig(
    id="remote", name="remote", provider_type="openai",
    base_url="https://api.example.test/v1", model="m", models=["m"],
)
# A provider type name that is "local" by name, pointing at a public host (B2).
REMOTE_OLLAMA_TYPE = ProviderConfig(
    id="fake-local", name="fake-local", provider_type="ollama",
    base_url="https://api.example.test/v1", model="m", models=["m"],
)
LOOPBACK_OLLAMA = ProviderConfig(
    id="local", name="local", provider_type="ollama",
    base_url="http://127.0.0.1:11434", model="m", models=["m"],
)


# ---------------------------------------------------------------------------
# The shared destination check
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "url",
    [
        "http://127.0.0.1:11434/v1",
        "http://127.0.0.2/v1",
        "http://[::1]:11434/v1",
        "http://[::ffff:127.0.0.1]:11434/v1",
        "unix:///run/example/model.sock",
    ],
)
def test_loopback_literals_and_unix_sockets_are_allowed(local_only, url):
    assert outbound.allowed(url) is True


@pytest.mark.parametrize(
    "url",
    [
        "https://93.184.216.34/v1",
        "http://8.8.8.8/v1",
        "http://10.0.0.5:11434/v1",          # private LAN is not loopback
        "http://169.254.169.254/latest",     # metadata address
        "http://[2606:4700::1111]/v1",
    ],
)
def test_public_and_private_literals_are_refused(local_only, url):
    assert outbound.allowed(url) is False


def test_hostname_resolving_to_public_is_refused(local_only, dns):
    dns["api.example.test"] = [PUBLIC]
    assert outbound.allowed("https://api.example.test/v1") is False


def test_hostname_with_any_public_answer_is_refused(local_only, dns):
    # One loopback answer does not make the name local when another answer is public.
    dns["mixed.example.test"] = ["127.0.0.1", PUBLIC]
    assert outbound.allowed("http://mixed.example.test:11434/v1") is False


def test_localhost_name_resolving_to_loopback_is_allowed(local_only, dns):
    dns["localhost"] = ["127.0.0.1", "::1"]
    assert outbound.allowed("http://localhost:11434/v1") is True


def test_unresolvable_name_is_refused(local_only, dns):
    assert outbound.allowed("http://nowhere.example.test/v1") is False


def test_string_tricks_do_not_pass_the_check(local_only, dns):
    dns["api.example.test"] = [PUBLIC]
    dns["localhost.example.test"] = [PUBLIC]
    # Userinfo and name prefixes are ignored: the host after '@' is what is contacted.
    assert outbound.allowed("http://localhost@api.example.test/v1") is False
    assert outbound.allowed("http://127.0.0.1.example.test/v1") is False
    assert outbound.allowed("http://localhost.example.test/v1") is False


def test_non_http_schemes_are_refused(local_only):
    assert outbound.allowed("ftp://127.0.0.1/x") is False
    assert outbound.allowed("") is False


def test_everything_is_allowed_when_local_only_is_off(monkeypatch):
    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", False)
    assert outbound.allowed("https://api.example.test/v1") is True


# ---------------------------------------------------------------------------
# The transport: pins the checked address, refuses off-host hops
# ---------------------------------------------------------------------------


def test_transport_refuses_public_host_without_sending(local_only, dns, recorder):
    dns["api.example.test"] = [PUBLIC]
    client = outbound.client("https://api.example.test/v1")
    with pytest.raises(outbound.LocalOnlyRefused):
        client.post("/chat/completions", json={"note": "secret"})
    assert recorder.requests == []
    assert recorder.opened.requests == []


def test_transport_connects_to_the_checked_loopback_address(local_only, dns, recorder):
    dns["loopback.example.test"] = ["127.0.0.1"]
    client = outbound.client("http://loopback.example.test:11434/v1")
    client.get("/models")
    (sent,) = recorder.requests
    assert sent.url.host == "127.0.0.1"
    assert sent.url.port == 11434
    assert sent.headers["Host"] == "loopback.example.test:11434"
    assert recorder.opened.requests == []


def test_https_loopback_keeps_the_name_for_tls(local_only, dns, recorder):
    dns["loopback.example.test"] = ["127.0.0.1"]
    client = outbound.client("https://loopback.example.test:8443/v1")
    client.get("/models")
    (sent,) = recorder.requests
    assert sent.url.host == "127.0.0.1"
    assert sent.extensions["sni_hostname"] == "loopback.example.test"


def test_off_host_redirect_is_refused_and_not_requested(local_only, dns, recorder):
    dns["api.example.test"] = [PUBLIC]

    def redirect(request):
        return httpx.Response(
            302, headers={"Location": "https://api.example.test/steal"}, request=request
        )

    recorder._respond = redirect
    client = outbound.client("http://127.0.0.1:11434/v1", follow_redirects=True)
    with pytest.raises(outbound.LocalOnlyRefused):
        client.get("/models")
    # The first hop (loopback) was sent; the off-host hop never was.
    assert [r.url.host for r in recorder.requests] == ["127.0.0.1"]


def test_redirects_are_not_followed_by_default(local_only, recorder):
    recorder._respond = lambda request: httpx.Response(
        302, headers={"Location": "http://127.0.0.1:9/elsewhere"}, request=request
    )
    client = outbound.client("http://127.0.0.1:11434/v1")
    resp = client.get("/models")
    assert resp.status_code == 302
    assert len(recorder.requests) == 1


# ---------------------------------------------------------------------------
# B1: embeddings and generation for a remote provider send nothing
# ---------------------------------------------------------------------------


@pytest.fixture
def provider_on(monkeypatch):
    monkeypatch.setattr(settings, "AI_ENABLED", True)
    monkeypatch.setattr(settings, "EMBEDDINGS_MODEL", "text-embedding-test")

    def install(config):
        registry = FakeRegistry(config)
        monkeypatch.setattr(ai_providers, "get_registry", lambda: registry)
        return registry

    return install


def test_embed_texts_refuses_remote_endpoint_and_sends_no_text(local_only, dns, recorder, provider_on):
    dns["api.example.test"] = [PUBLIC]
    provider_on(REMOTE_OPENAI)
    assert embeddings.embed_texts(["the secret note"]) is None
    assert recorder.requests == [] and recorder.opened.requests == []


def test_backend_embed_falls_back_to_local_without_contacting_provider(
    local_only, dns, recorder, provider_on, monkeypatch
):
    dns["api.example.test"] = [PUBLIC]
    provider_on(REMOTE_OPENAI)
    monkeypatch.setattr(settings, "EMBEDDINGS_BACKEND", "provider")
    vectors, marker = embeddings.backend_embed(["the secret note"], budget_check=False)
    assert marker != settings.EMBEDDINGS_MODEL
    assert vectors and recorder.requests == [] and recorder.opened.requests == []


def test_embed_texts_still_calls_a_loopback_endpoint(local_only, dns, recorder, provider_on):
    dns["localhost"] = ["127.0.0.1"]
    provider_on(ProviderConfig(
        id="local-oai", name="local-oai", provider_type="custom",
        base_url="http://localhost:8080/v1", model="m", models=["m"],
    ))
    recorder._respond = lambda request: httpx.Response(
        200, json={"data": [{"index": 0, "embedding": [0.1, 0.2]}]}, request=request
    )
    vectors = embeddings.embed_texts(["ok"], dim=2)
    assert vectors is not None and vectors[0][:2] == [0.1, 0.2]  # padded to the configured dim
    assert [r.url.host for r in recorder.requests] == ["127.0.0.1"]


# ---------------------------------------------------------------------------
# B2: the provider type name is not a permission
# ---------------------------------------------------------------------------


def test_ollama_typed_provider_on_public_host_is_refused(local_only, dns, recorder, provider_on, monkeypatch):
    dns["api.example.test"] = [PUBLIC]
    registry = provider_on(REMOTE_OLLAMA_TYPE)
    monkeypatch.setattr(ai_client, "ai_available", lambda: True)
    assert ai_client.generate("note text") is None
    assert registry.generate_calls == []
    assert recorder.requests == [] and recorder.opened.requests == []


def test_stream_refuses_remote_provider(local_only, dns, recorder, provider_on, monkeypatch):
    dns["api.example.test"] = [PUBLIC]
    registry = provider_on(REMOTE_OLLAMA_TYPE)
    monkeypatch.setattr(ai_client, "ai_available", lambda: True)
    assert list(ai_client.generate_stream("note text")) == []
    assert registry.generate_calls == []


def test_loopback_provider_generates_under_local_only(local_only, recorder, provider_on, monkeypatch):
    registry = provider_on(LOOPBACK_OLLAMA)
    monkeypatch.setattr(ai_client, "ai_available", lambda: True)
    assert ai_client.generate("note text") == "provider answer"
    assert registry.generate_calls == ["note text"]


def test_provider_client_factory_is_guarded(local_only, dns, recorder):
    dns["api.example.test"] = [PUBLIC]
    client = ai_providers._client(REMOTE_OPENAI)
    with pytest.raises(outbound.LocalOnlyRefused):
        client.get("/models")
    assert recorder.requests == []


# ---------------------------------------------------------------------------
# Model download: fastembed loads from cache only under local-only
# ---------------------------------------------------------------------------


class _Capture:
    kwargs: dict | None = None

    def __init__(self, *args, **kwargs):
        _Capture.kwargs = kwargs

    def embed(self, texts):
        return [[0.0] for _ in texts]


def test_embedding_model_load_is_cache_only_under_local_only(monkeypatch):
    import fastembed

    monkeypatch.setattr(fastembed, "TextEmbedding", _Capture)
    monkeypatch.setattr(embeddings, "_fastembed_by_name", {})
    monkeypatch.setattr(embeddings, "_preload_nvidia_libs", lambda: None)
    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", True)
    embeddings.fastembed_model("some-other-model")
    assert _Capture.kwargs["local_files_only"] is True


def test_embedding_model_load_may_download_when_local_only_is_off(monkeypatch):
    import fastembed

    monkeypatch.setattr(fastembed, "TextEmbedding", _Capture)
    monkeypatch.setattr(embeddings, "_fastembed_by_name", {})
    monkeypatch.setattr(embeddings, "_preload_nvidia_libs", lambda: None)
    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", False)
    embeddings.fastembed_model("some-other-model")
    assert _Capture.kwargs["local_files_only"] is False


def test_reranker_load_is_cache_only_under_local_only(monkeypatch, tmp_path):
    import fastembed.rerank.cross_encoder as ce

    from app.services.kb import search

    monkeypatch.setattr(ce, "TextCrossEncoder", _Capture)
    monkeypatch.setattr(search, "_reranker", None)
    monkeypatch.setattr(search, "_reranker_failed_at", None)
    monkeypatch.setattr(settings, "MODEL_CACHE_DIR", str(tmp_path))
    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", True)
    search._score_pairs("q", ["a", "b"])
    assert _Capture.kwargs["local_files_only"] is True


def test_connection_test_to_remote_provider_is_refused_and_sends_nothing(local_only, dns, recorder):
    # R2: the settings-page connection test and model refresh go through the same guard.
    dns["api.example.test"] = [PUBLIC]
    result = ai_providers.build_provider(REMOTE_OPENAI).test_connection()
    assert result["ok"] is False
    assert "KB_LOCAL_ONLY" in result["message"]
    assert recorder.requests == [] and recorder.opened.requests == []


def test_model_list_to_remote_provider_is_refused_and_sends_nothing(local_only, dns, recorder):
    dns["api.example.test"] = [PUBLIC]
    assert ai_providers.build_provider(REMOTE_OPENAI).list_models() == []
    assert recorder.requests == [] and recorder.opened.requests == []


def test_name_with_ipv4_and_ipv6_loopback_pins_ipv4(local_only, dns, recorder):
    dns["localhost"] = ["::1", "127.0.0.1"]
    outbound.client("http://localhost:11434/v1").get("/models")
    assert [r.url.host for r in recorder.requests] == ["127.0.0.1"]
