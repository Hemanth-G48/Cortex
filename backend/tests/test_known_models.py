"""Bug 6: built-in Anthropic model names must be current (not Claude 3.x)."""
from __future__ import annotations

from app.services.ai_providers import KNOWN_MODELS


def test_anthropic_known_models_current():
    models = KNOWN_MODELS.get("anthropic", [])
    assert models, "anthropic KNOWN_MODELS must be non-empty"
    for name in ("claude-sonnet-5-5", "claude-haiku-5-5", "claude-opus-5-5"):
        assert name in models
    assert not any(m.startswith("claude-3") for m in models)
