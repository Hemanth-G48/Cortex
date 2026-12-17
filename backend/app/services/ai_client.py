"""AI client facade — provider-agnostic, local-first.

The rest of the application talks to *this* module (``ai_available``,
``ai_models``, ``generate``, ``generate_json``, ``extract_json``). Since the
provider registry refactor, these functions resolve the active provider from
``app.services.ai_providers`` — a local JSON registry of configurable
providers (Ollama, LM Studio, OpenAI, Anthropic, Google, custom OpenAI-
compatible endpoints) with the legacy ``AI_BASE_URL``/``AI_MODEL`` env config
as the implicit default provider.

The public API is unchanged, so every existing caller keeps working:
``AI_ENABLED=false`` short-circuits to deterministic fallbacks, network
failures return ``None``, and ``extract_json`` still robustly parses model
output.
"""
from __future__ import annotations

import json
import logging
import re

from app.config import settings
from app.services import ai_providers, outbound

logger = logging.getLogger(__name__)

DEFAULT_TIMEOUT = 60.0


def ai_available() -> bool:
    """True when an AI provider is configured, enabled, and reachable.

    Preserves the legacy strictness (a base URL AND a model are required, the
    same way the old env check required ``AI_BASE_URL and AI_MODEL``): an
    enabled-but-incomplete registry entry (empty base URL, or no model and no
    known models) must not report AI as available — ``generate`` would fail.
    The legacy env fallback model list only counts for the env provider, which
    always carries ``AI_MODEL`` as its configured model.
    """
    if not settings.AI_ENABLED:
        return False
    active = ai_providers.get_registry().active()
    if active is None:
        return False
    if _local_only_refuses():
        return False
    return bool(active.base_url and (active.model or active.models))


def _local_only_refuses() -> bool:
    """KB_LOCAL_ONLY: True when the active provider's host is not local (resolved, not by
    type name), or there is no provider. The transport enforces the same rule on every hop."""
    if not outbound.local_only_on():
        return False
    active = ai_providers.get_registry().active()
    return active is None or not outbound.allowed(active.base_url)


def ai_models() -> list[str]:
    """Ordered model list of the active provider (or env fallbacks)."""
    if not settings.AI_ENABLED:
        return list(settings.ai_model_list)
    return ai_providers.get_registry().models() or list(settings.ai_model_list)


def extract_json(text: str | None) -> object | None:
    """Extract a JSON value (object or array) from model output.

    Handles ```json fences, plain JSON, leading prose and trailing prose.
    Port of Shiori's ``parseJSONBlock`` with extra resilience.
    """
    if not text:
        return None

    stripped = text.strip()

    # Direct parse first (fast path).
    try:
        return json.loads(stripped)
    except json.JSONDecodeError:
        pass

    # Strip markdown code fences.
    fenced = re.search(r"```(?:json)?\s*([\s\S]*?)```", stripped)
    if fenced:
        try:
            return json.loads(fenced.group(1).strip())
        except json.JSONDecodeError:
            pass

    # First complete {...} or [...] block.
    for opener, closer in (("{", "}"), ("[", "]")):
        start = stripped.find(opener)
        if start == -1:
            continue
        depth = 0
        in_string = False
        escape = False
        for i in range(start, len(stripped)):
            ch = stripped[i]
            if in_string:
                if escape:
                    escape = False
                elif ch == "\\":
                    escape = True
                elif ch == '"':
                    in_string = False
                continue
            if ch == '"':
                in_string = True
            elif ch == opener:
                depth += 1
            elif ch == closer:
                depth -= 1
                if depth == 0:
                    try:
                        return json.loads(stripped[start : i + 1])
                    except json.JSONDecodeError:
                        break
    return None


def generate(
    prompt: str,
    max_tokens: int = 2048,
    temperature: float = 0.7,
    model: str | None = None,
    system: str | None = None,
) -> str | None:
    """Send a request to the active provider and return text, or None on failure.

    Callers fall back to deterministic local generators when this returns
    None (AI disabled or unreachable).
    """
    if not ai_available() or _local_only_refuses():
        return None
    try:
        return ai_providers.get_registry().generate(
            prompt, max_tokens=max_tokens, temperature=temperature, model=model, system=system
        )
    except Exception as exc:  # noqa: BLE001 — registry must never raise
        logger.warning("AI generate failed: %s", exc)
        return None


def generate_json(
    prompt: str,
    max_tokens: int = 2048,
    temperature: float = 0.7,
    model: str | None = None,
) -> object | None:
    """Call the active provider and parse the response as JSON. None on failure."""
    text = generate(prompt, max_tokens=max_tokens, temperature=temperature, model=model)
    return extract_json(text)


def generate_stream(
    prompt: str,
    max_tokens: int = 2048,
    temperature: float = 0.7,
    model: str | None = None,
    history=None,
    system: str | None = None,
):
    """Yield reply tokens from the active provider as they arrive.

    OpenAI-compatible path only (the default provider type); Anthropic and
    Google providers have no streaming implementation, so this yields
    nothing for them and callers should use their deterministic fallback.
    Returns an iterator — closing it early (client cancel) closes the
    upstream provider stream. Network/provider failures propagate to the
    caller so the chat route can emit an ``error`` SSE event.
    """
    if not ai_available() or _local_only_refuses():
        return
    yield from ai_providers.get_registry().generate_stream(
        prompt, max_tokens=max_tokens, temperature=temperature,
        model=model, history=history, system=system,
    )


def ai_status() -> tuple[str, str | None]:
    """Classify the AI configuration without making a network call.

    Returns ``(state, detail)`` where state is one of:

    - ``disabled``      — ``AI_ENABLED=false`` (features use local fallbacks)
    - ``unconfigured``  — enabled but no provider is active/configured
    - ``invalid_config``— an active provider is missing its base URL or model
    - ``ready``         — a request can be attempted

    The distinction matters for Feature 4a: disabled/unconfigured produces the
    labelled plain draft, while a configured-but-broken provider is an
    actionable error (never a silent switch to a local fallback).
    """
    if not settings.AI_ENABLED:
        return "disabled", "AI is turned off (AI_ENABLED=false)."
    active = ai_providers.get_registry().active()
    if active is None:
        return "unconfigured", "No AI provider is configured."
    if not active.base_url:
        return "invalid_config", f"Provider '{active.name}' has no base URL."
    if not (active.model or active.models):
        return "invalid_config", f"Provider '{active.name}' has no model selected."
    return "ready", None


def generate_checked(
    prompt: str,
    max_tokens: int = 2048,
    temperature: float = 0.7,
    model: str | None = None,
) -> tuple[str | None, str | None, str | None]:
    """Like ``generate`` but returns ``(text, error_kind, error_message)``.

    Reuses the provider registry (one request, no retry duplication) and maps
    the provider's recorded failure to a stable kind so callers can give an
    actionable error:

    ``disabled``, ``invalid_config``, ``unavailable``, ``rate_limit``,
    ``timeout``, ``auth``, ``interrupted``, ``malformed_output``,
    ``empty_output``, or ``http_error``.

    ``text`` is non-empty on success (kind/message are then ``None``). This
    never raises and never switches providers.
    """
    state, detail = ai_status()
    if state == "disabled":
        return None, "disabled", detail
    if state == "unconfigured":
        return None, "unavailable", detail
    if state == "invalid_config":
        return None, "invalid_config", detail

    active = ai_providers.get_registry().active()
    chosen = model or (active.model if active and active.model else None)
    if not chosen and active and active.models:
        chosen = active.models[0]

    ai_providers.clear_generate_error()
    text = generate(
        prompt, max_tokens=max_tokens, temperature=temperature, model=chosen
    )
    if text:
        return text, None, None
    err = ai_providers.last_generate_error() or {}
    kind = str(err.get("kind") or "unavailable")
    message = str(err.get("message") or "The AI provider returned no output.")
    return None, kind, message
