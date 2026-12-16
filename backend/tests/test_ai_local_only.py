"""W6a-4 — KB_LOCAL_ONLY refuses remote AI providers in the client facade.

The registry is a fake, so no test opens a socket. Hosts use the reserved
``example.com`` (remote) and loopback (local) forms.
"""

from __future__ import annotations

import pytest

from app.config import settings
from app.services import ai_client, ai_providers
from app.services.ai_providers import ProviderConfig

REMOTE = ProviderConfig(
    id="remote", name="remote", provider_type="openai",
    base_url="https://api.example.com/v1", model="m", models=["m"],
)
LOCAL = ProviderConfig(
    id="local", name="local", provider_type="custom",
    base_url="http://127.0.0.1:11434/v1", model="m", models=["m"],
)


class FakeRegistry:
    def __init__(self, active_config):
        self._active = active_config
        self.generate_calls: list[str] = []
        self.stream_calls: list[str] = []

    def active(self):
        return self._active

    def models(self):
        return ["m"]

    def generate(self, prompt, **kwargs):
        self.generate_calls.append(prompt)
        return "model reply"

    def generate_stream(self, prompt, **kwargs):
        self.stream_calls.append(prompt)
        yield "token"


@pytest.fixture()
def registry(monkeypatch):
    monkeypatch.setattr(settings, "AI_ENABLED", True)

    def install(config):
        fake = FakeRegistry(config)
        monkeypatch.setattr(ai_providers, "get_registry", lambda: fake)
        return fake

    return install


def test_local_only_refuses_remote_provider(registry, monkeypatch):
    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", True)
    fake = registry(REMOTE)
    assert ai_client.generate("hello") is None
    assert fake.generate_calls == []


def test_local_only_refuses_remote_stream(registry, monkeypatch):
    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", True)
    fake = registry(REMOTE)
    assert list(ai_client.generate_stream("hello")) == []
    assert fake.stream_calls == []


def test_local_only_allows_local_provider(registry, monkeypatch):
    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", True)
    fake = registry(LOCAL)
    assert ai_client.generate("hello") == "model reply"
    assert fake.generate_calls == ["hello"]


def test_local_only_off_keeps_current_behaviour(registry, monkeypatch):
    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", False)
    fake = registry(REMOTE)
    assert ai_client.generate("hello") == "model reply"
    assert fake.generate_calls == ["hello"]


def test_local_only_refuses_even_if_availability_check_is_bypassed(registry, monkeypatch):
    # The gate is in generate itself, not only in ai_available.
    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", True)
    monkeypatch.setattr(ai_client, "ai_available", lambda: True)
    fake = registry(REMOTE)
    assert ai_client.generate("hello") is None
    assert fake.generate_calls == []


def test_local_only_defaults_to_off():
    assert settings.KB_LOCAL_ONLY is False
