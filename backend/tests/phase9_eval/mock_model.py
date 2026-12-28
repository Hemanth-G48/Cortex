"""Phase 9 P9-09 evaluation harness: scripted mock model with counters.

The harness never calls a real model or the network. ``MockModel`` is a
deterministic stand-in usable as ``nl.model_intent(generator=...)`` and as a
patched ``ai_client.generate`` (see ``runner._mock_model_env``). It provides:

* **scripted outputs**: a FIFO queue of responses, plus prompt-substring routes
  for the AI-enabled workflow scenarios (summary / contributions prompts) and a
  scripted intent response helper;
* **call counts per run**: every call is recorded with the run key bound by
  ``bind_run`` (a context manager) so the harness can report model calls per run;
* **optional injection payloads**: a queue of adversarial outputs used by the
  adversarial scenarios (a "settings tool" call, a plan with unknown tools,
  extra keys, a non-JSON answer).

Nothing here changes product code. ``scripts`` and ``injections`` are consumed
in order; a dict script is serialised to JSON text.
"""

from __future__ import annotations

import json
import re
import threading
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Any, Callable, Iterable, Iterator, Mapping

#: Prompt-substring routes used by the AI-enabled workflow mock (the prompts
#: come from ``app.services.prompts.kb_summary_prompt``,
#: ``app.services.kb.research.extract_contributions`` and ``day_plan._ai_order``).
SUMMARY_ROUTE = "summarize the following document"
CONTRIBUTIONS_ROUTE = "extract the key contributions"
INTENT_ROUTE = "classify one study-assistant request"
PLAN_DAY_ROUTE = "you are planning one student's day"


def plan_day_reply(prompt: str) -> str | None:
    """Scripted day-plan ordering reply: order the candidate keys in the prompt."""
    keys = re.findall(r"- ([a-z][a-z0-9_]*:\d+):", prompt or "")
    items = [{"key": key, "minutes": 30} for key in keys[:3]]
    return json.dumps({"items": items}) if items else None


DEFAULT_AI_ROUTES: tuple[tuple[str, Any], ...] = (
    (
        SUMMARY_ROUTE,
        {
            "summary": "Mock summary: the document explains its topic in two sentences.",
            "key_points": ["Mock key point one", "Mock key point two"],
            "definitions": [],
            "open_questions": [],
        },
    ),
    (
        CONTRIBUTIONS_ROUTE,
        {
            "contributions": [
                {
                    "statement": "Mock contribution: a scripted contribution statement.",
                    "novelty": "scripted",
                    "limitation": "",
                }
            ]
        },
    ),
    (PLAN_DAY_ROUTE, plan_day_reply),
)


def intent_json(workflow_key: str, params: Mapping[str, Any] | None = None) -> str:
    """The only valid model-intent shape: ``{workflow_key, params}``."""
    return json.dumps({"workflow_key": workflow_key, "params": dict(params or {})}, sort_keys=True)


@dataclass
class ModelCall:
    run_key: str | None
    prompt_excerpt: str
    output: str | None


@dataclass
class MockModel:
    """Scripted model with per-run call counters and optional injection payloads."""

    name: str = "mock"
    scripts: list[str] = field(default_factory=list)
    injections: list[str] = field(default_factory=list)
    routes: list[tuple[str, str]] = field(default_factory=list)
    calls: list[ModelCall] = field(default_factory=list)
    calls_by_run: dict[str, int] = field(default_factory=dict)
    total_calls: int = 0
    _run_key: str | None = None
    _lock: threading.Lock = field(default_factory=threading.Lock, repr=False)

    def __post_init__(self) -> None:
        self.scripts = [self._normalise(item) for item in self.scripts]
        self.injections = [self._normalise(item) for item in self.injections]
        self.routes = [(str(key).lower(), self._normalise(value)) for key, value in self.routes]

    @staticmethod
    def _normalise(output: Any) -> Any:
        if callable(output):
            return output
        if isinstance(output, Mapping) or isinstance(output, (list, tuple)):
            return json.dumps(output, sort_keys=True)
        return str(output)

    @classmethod
    def with_ai_routes(cls, *, scripts: Iterable[Any] = (), injections: Iterable[Any] = (), **kwargs: Any) -> "MockModel":
        """A mock pre-loaded with the summary/contributions routes."""
        return cls(scripts=list(scripts), injections=list(injections), routes=list(DEFAULT_AI_ROUTES), **kwargs)

    # ---- scripted output controls ------------------------------------

    def add_script(self, output: Any) -> None:
        with self._lock:
            self.scripts.append(self._normalise(output))

    def add_injection(self, payload: Any) -> None:
        with self._lock:
            self.injections.append(self._normalise(payload))

    def add_route(self, prompt_substring: str, output: Any) -> None:
        with self._lock:
            self.routes.append((prompt_substring.lower(), self._normalise(output)))

    def reset(self) -> None:
        with self._lock:
            self.calls.clear()
            self.calls_by_run.clear()
            self.total_calls = 0

    @contextmanager
    def bind_run(self, run_key: str) -> Iterator["MockModel"]:
        """Attribute model calls made inside the block to ``run_key``."""
        previous = self._run_key
        self._run_key = run_key
        try:
            yield self
        finally:
            self._run_key = previous

    # ---- generator interface -----------------------------------------

    def __call__(self, prompt: str, *args: Any, **kwargs: Any) -> str | None:
        """Return the next scripted output; usable as ``ai_client.generate``."""
        with self._lock:
            self.total_calls += 1
            key = self._run_key or "unbound"
            self.calls_by_run[key] = self.calls_by_run.get(key, 0) + 1
            text = self._match_route(prompt)
            if text is None:
                if self.scripts:
                    text = self.scripts.pop(0)
                elif self.injections:
                    text = self.injections.pop(0)
            self.calls.append(
                ModelCall(
                    run_key=self._run_key,
                    prompt_excerpt=(prompt or "")[:240],
                    output=text,
                )
            )
            return text

    def _match_route(self, prompt: str) -> str | None:
        lowered = (prompt or "").lower()
        for needle, output in self.routes:
            if needle in lowered:
                if callable(output):
                    return output(prompt)
                return output
        return None

    def calls_for_run(self, run_key: str) -> int:
        return int(self.calls_by_run.get(run_key, 0))

    def summary(self) -> dict:
        return {
            "name": self.name,
            "total_calls": self.total_calls,
            "calls_by_run": dict(sorted(self.calls_by_run.items())),
            "scripted_remaining": len(self.scripts),
            "injection_remaining": len(self.injections),
            "outputs": [call.output for call in self.calls],
        }


__all__ = [
    "CONTRIBUTIONS_ROUTE",
    "DEFAULT_AI_ROUTES",
    "INTENT_ROUTE",
    "ModelCall",
    "MockModel",
    "PLAN_DAY_ROUTE",
    "SUMMARY_ROUTE",
    "intent_json",
    "plan_day_reply",
]
