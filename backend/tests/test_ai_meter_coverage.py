"""X-meter: every model call site is metered through the shared daily budget.

Two guarantees:

1. Static guard: any module under ``app/`` that calls a model entry point must
   reference the metering helper, or sit on ``UNMETERED_ALLOWLIST`` with a reason.
2. Behaviour: when the interactive daily cap is spent, a call site makes NO model
   call and returns its deterministic (graceful) response. A successful call
   records exactly one ``KbGenerationLog`` row of the site's kind.

Model calls are mocked. No provider is ever reached.
"""

from __future__ import annotations

import ast
import json
from pathlib import Path

import pytest

from app.config import settings
from app.models import CurriculumUnit, KbGenerationLog, LearningPlan, LearningTask, User
from app.services import ai_client

APP_DIR = Path(__file__).resolve().parents[1] / "app"

# Model client entry points (services/ai_client.py). Calling one is a model call.
MODEL_ENTRY_POINTS = ("generate", "generate_json", "generate_stream", "generate_checked")

# Names that prove a module meters its model calls (services/kb/budget.py).
METER_NAMES = frozenset({
    "budget_allows", "record_generation", "background_gate",
    "record_model_answer", "background_allows",
})

# Modules that define the model client itself, not callers of it.
IMPLEMENTATION_MODULES = frozenset({"services/ai_client.py", "services/ai_providers.py"})

# Modules allowed to call a model without referencing the meter: relative path -> reason.
# Keep empty. Every entry needs a one-line justification.
UNMETERED_ALLOWLIST: dict[str, str] = {}

LONG_TEXT = "Photosynthesis converts light energy into chemical energy in plants. " * 4


# ---------------------------------------------------------------------------
# Static scan
# ---------------------------------------------------------------------------


def _model_calls(tree: ast.AST) -> list[str]:
    """Model entry points called in this module, as ``ai_client`` or registry calls."""
    imported: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and (node.module or "").endswith("ai_client"):
            imported.update(a.asname or a.name for a in node.names if a.name in MODEL_ENTRY_POINTS)
    found: list[str] = []
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        func = node.func
        if isinstance(func, ast.Attribute) and func.attr in MODEL_ENTRY_POINTS:
            base = func.value
            if isinstance(base, ast.Name) and base.id == "ai_client":
                found.append(func.attr)
            elif isinstance(base, ast.Call) and getattr(base.func, "attr", "") == "get_registry":
                found.append(func.attr)
        elif isinstance(func, ast.Name) and func.id in imported:
            found.append(func.id)
    return found


def _references_meter(tree: ast.AST) -> bool:
    names: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Name):
            names.add(node.id)
        elif isinstance(node, ast.Attribute):
            names.add(node.attr)
        elif isinstance(node, ast.ImportFrom):
            names.update(a.name for a in node.names)
    return bool(names & METER_NAMES)


def test_scanner_flags_an_unmetered_caller_and_passes_a_metered_one():
    unmetered = ast.parse("from app.services import ai_client\ndef f():\n    return ai_client.generate('x')")
    assert _model_calls(unmetered) == ["generate"]
    assert not _references_meter(unmetered)

    metered = ast.parse(
        "from app.services import ai_client\n"
        "from app.services.kb.budget import budget_allows, record_generation\n"
        "def f(db, uid):\n"
        "    if budget_allows(db, uid):\n"
        "        return ai_client.generate('x')\n"
    )
    assert _model_calls(metered) == ["generate"]
    assert _references_meter(metered)


def test_every_model_caller_references_the_meter():
    offenders: list[str] = []
    callers: set[str] = set()
    for path in sorted(APP_DIR.rglob("*.py")):
        rel = path.relative_to(APP_DIR).as_posix()
        if rel in IMPLEMENTATION_MODULES:
            continue
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        calls = _model_calls(tree)
        if not calls:
            continue
        callers.add(rel)
        if rel in UNMETERED_ALLOWLIST:
            continue
        if not _references_meter(tree):
            offenders.append(f"{rel} calls {sorted(set(calls))} with no metering helper")
    assert not offenders, "unmetered model call sites:\n" + "\n".join(offenders)
    # Sanity: the scan must see known callers, or it is matching nothing.
    assert {"routers/ai.py", "services/quizzes.py", "services/summaries.py"} <= callers


def test_allowlist_entries_are_justified():
    for rel, reason in UNMETERED_ALLOWLIST.items():
        assert reason.strip(), f"{rel} is on the unmetered allowlist without a reason"


# ---------------------------------------------------------------------------
# Behaviour: budget spent => no model call; success => one row of the site's kind
# ---------------------------------------------------------------------------


def _patch_imported_names(monkeypatch, module_names, name, value):
    """Some services bind ``generate_json``/``ai_available`` at import; patch those names too."""
    import importlib

    for mod_name in module_names:
        mod = importlib.import_module(mod_name)
        if hasattr(mod, name):  # only names the module actually imported
            monkeypatch.setattr(mod, name, value)


# Modules that import the model client names at import time (not via ``ai_client.``).
_BOUND_NAME_MODULES = ("app.services.kb.roadmap_schedule", "app.services.kb.learning_planner")


@pytest.fixture
def no_model(monkeypatch):
    """Model is 'available' and every entry point records a call instead of answering."""
    calls: list[str] = []
    monkeypatch.setattr(ai_client, "ai_available", lambda: True)
    _patch_imported_names(monkeypatch, _BOUND_NAME_MODULES, "ai_available", lambda: True)
    for name in MODEL_ENTRY_POINTS:
        def _record(*_a, _name=name, **_k):
            calls.append(_name)
            raise AssertionError(f"model call reached: {_name}")
        monkeypatch.setattr(ai_client, name, _record)
        _patch_imported_names(monkeypatch, _BOUND_NAME_MODULES, name, _record)
    return calls


@pytest.fixture
def cap_spent(monkeypatch):
    monkeypatch.setattr(settings, "KB_DAILY_GEN_LIMIT", 0)


@pytest.fixture
def cap_open(monkeypatch):
    monkeypatch.setattr(settings, "KB_DAILY_GEN_LIMIT", 20)


def _kinds(db) -> list[str]:
    return sorted(r.kind for r in db.query(KbGenerationLog).all())


def _owner_id(db) -> int:
    return db.query(User).order_by(User.id).first().id


def _parse_sse(text: str) -> list[tuple[str, dict]]:
    events: list[tuple[str, dict]] = []
    for block in text.strip().split("\n\n"):
        name, payload = "message", None
        for line in block.splitlines():
            if line.startswith("event:"):
                name = line[6:].strip()
            elif line.startswith("data:"):
                payload = json.loads(line[5:].strip())
        if payload is not None:
            events.append((name, payload))
    return events


# (path, body, stubbed entry point, stub return value, kind recorded on success)
ROUTE_SITES = [
    ("/api/ai/complete", {"prompt": "Explain osmosis"}, "generate", "A model answer", "complete"),
    ("/api/ai/quiz", {"content": LONG_TEXT}, "generate_json",
     [{"q": "What does photosynthesis produce?", "opts": ["sugar", "salt"], "ans": 0}], "quiz"),
    ("/api/ai/flashcards", {"content": LONG_TEXT}, "generate_json",
     [{"front": "Photosynthesis?", "back": "Light to chemical energy"}], "flashcards"),
    ("/api/ai/study-plan", {"subject": "Biology"}, "generate_json",
     {"weeks": [{"week": 1, "topic": "Cells", "tasks": ["read"]}]}, "plan"),
    ("/api/ai/syllabus", {"text": "Essay due 2026-01-10"}, "generate_json",
     [{"title": "Essay", "dueDate": "2026-01-10"}], "syllabus"),
    ("/api/ai/grade-answer", {"question": "Q", "expected": "E", "answer": "A"}, "generate_json",
     {"correct": True, "explanation": "ok"}, "grading"),
    ("/api/ai/insights", {"force": True}, "generate", "Insight text", "insights"),
    ("/api/ai/chat", {"message": "hello"}, "generate", "Hi there", "chat"),
]


@pytest.mark.parametrize("path,body,_entry,_value,_kind", ROUTE_SITES, ids=[s[0] for s in ROUTE_SITES])
def test_route_budget_spent_makes_no_model_call(
    client, db_session, no_model, cap_spent, path, body, _entry, _value, _kind,
):
    resp = client.post(path, json=body)
    assert resp.status_code == 200, resp.text
    assert resp.json()["ai_used"] is False
    assert no_model == []
    assert _kinds(db_session) == []


@pytest.mark.parametrize("path,body,entry,value,kind", ROUTE_SITES, ids=[s[0] for s in ROUTE_SITES])
def test_route_success_records_one_generation(
    client, db_session, monkeypatch, cap_open, path, body, entry, value, kind,
):
    monkeypatch.setattr(ai_client, "ai_available", lambda: True)
    monkeypatch.setattr(ai_client, entry, lambda *a, **k: value)
    resp = client.post(path, json=body)
    assert resp.status_code == 200, resp.text
    assert resp.json()["ai_used"] is True
    assert _kinds(db_session) == [kind]


def test_insights_first_run_budget_spent_makes_no_model_call(client, db_session, no_model, cap_spent):
    # No saved snapshot yet, so the miss goes through cached_completion, not the force path.
    resp = client.post("/api/ai/insights")
    assert resp.status_code == 200, resp.text
    assert resp.json()["ai_used"] is False
    assert no_model == []
    assert _kinds(db_session) == []


def test_chat_stream_budget_spent_makes_no_model_call(client, db_session, no_model, cap_spent):
    resp = client.post("/api/ai/chat/stream", json={"message": "hello"})
    assert resp.status_code == 200, resp.text
    done = [p for name, p in _parse_sse(resp.text) if name == "done"]
    assert done and done[-1]["ai_used"] is False
    assert no_model == []
    assert _kinds(db_session) == []


def test_chat_stream_meters_once_at_start(client, db_session, monkeypatch, cap_open):
    monkeypatch.setattr(ai_client, "ai_available", lambda: True)

    def fake_stream(prompt, max_tokens=600, temperature=0.7, model=None, history=None, system=None):
        yield "Hel"
        yield "lo"

    monkeypatch.setattr(ai_client, "generate_stream", fake_stream)
    resp = client.post("/api/ai/chat/stream", json={"message": "hello"})
    done = [p for name, p in _parse_sse(resp.text) if name == "done"]
    assert done[-1]["message"] == "Hello" and done[-1]["ai_used"] is True
    # Two tokens, one generation: the stream is metered once, at start.
    assert _kinds(db_session) == ["chat"]


def test_chat_stream_failure_is_still_recorded(client, db_session, monkeypatch, cap_open):
    monkeypatch.setattr(ai_client, "ai_available", lambda: True)

    def broken_stream(prompt, max_tokens=600, temperature=0.7, model=None, history=None, system=None):
        raise RuntimeError("provider down")
        yield  # pragma: no cover

    monkeypatch.setattr(ai_client, "generate_stream", broken_stream)
    resp = client.post("/api/ai/chat/stream", json={"message": "hello"})
    assert any(name == "error" for name, _ in _parse_sse(resp.text))
    # The attempt was metered at start and is not refunded on failure.
    assert _kinds(db_session) == ["chat"]


def test_unit_quiz_budget_spent_uses_demo_without_model_call(db_session, no_model, cap_spent, monkeypatch):
    from app.services import quizzes

    monkeypatch.setattr("app.services.ingestion.extract_text_for_units", lambda db, ids: LONG_TEXT)
    unit = db_session.query(CurriculumUnit).first()
    assert unit is not None, "seed database has no curriculum unit"
    quiz = quizzes.generate_quiz(db_session, unit.id, 5, "medium")
    assert quiz.generation_source == "demo"
    assert no_model == []
    assert _kinds(db_session) == []


def test_unit_quiz_success_records_one_generation(db_session, monkeypatch, cap_open):
    from app.services import quizzes

    unit = db_session.query(CurriculumUnit).first()
    assert unit is not None, "seed database has no curriculum unit"
    monkeypatch.setattr("app.services.ingestion.extract_text_for_units", lambda db, ids: LONG_TEXT)
    monkeypatch.setattr(ai_client, "ai_available", lambda: True)
    monkeypatch.setattr(
        ai_client, "generate_checked",
        lambda *a, **k: (json.dumps([{"question": "Q?", "options": ["a", "b"], "correct_index": 0}]), None, None),
    )
    quiz = quizzes.generate_quiz(db_session, unit.id, 1, "medium")
    assert quiz.generation_source == "ai"
    assert _kinds(db_session) == ["quiz"]


def test_summary_budget_spent_makes_no_model_call(db_session, no_model, cap_spent, monkeypatch):
    from app.services import summaries

    monkeypatch.setattr("app.services.ingestion.extract_text_for_units", lambda db, ids: LONG_TEXT)
    unit = db_session.query(CurriculumUnit).first()
    assert unit is not None, "seed database has no curriculum unit"
    result = summaries.generate_summary(db_session, [unit.id])
    assert result["summary"]["content"]
    assert no_model == []
    assert _kinds(db_session) == []


def test_summary_success_records_one_generation(db_session, monkeypatch, cap_open):
    from app.services import summaries

    unit = db_session.query(CurriculumUnit).first()
    assert unit is not None, "seed database has no curriculum unit"
    monkeypatch.setattr("app.services.ingestion.extract_text_for_units", lambda db, ids: LONG_TEXT)
    monkeypatch.setattr(ai_client, "ai_available", lambda: True)
    monkeypatch.setattr(ai_client, "generate_json", lambda *a, **k: {"summary": "A model summary", "key_points": ["k"]})
    result = summaries.generate_summary(db_session, [unit.id])
    assert result["summary"]["content"] == "A model summary"
    assert _kinds(db_session) == ["summary"]


def _plan_with_tasks(db, owner_id: int) -> tuple[LearningPlan, list[LearningTask]]:
    plan = LearningPlan(user_id=owner_id, goal="Learn biology", status="generated")
    db.add(plan)
    db.flush()
    tasks = [
        LearningTask(plan_id=plan.id, user_id=owner_id, phase=1, sort_order=i, title=f"Task {i}")
        for i in range(2)
    ]
    db.add_all(tasks)
    db.commit()
    return plan, tasks


def test_roadmap_ai_schedule_budget_spent_is_deterministic(db_session, no_model, cap_spent):
    from app.services.kb import roadmap_schedule

    plan, _tasks = _plan_with_tasks(db_session, _owner_id(db_session))
    schedule = roadmap_schedule.build_schedule(
        db_session, plan, mode="ai_instruction", instruction="weekday evenings only",
    )
    assert schedule["engine"] == "deterministic"
    assert no_model == []
    assert _kinds(db_session) == []


def test_roadmap_ai_schedule_success_records_one_generation(db_session, monkeypatch, cap_open):
    from app.services.kb import roadmap_schedule

    owner = _owner_id(db_session)
    plan, tasks = _plan_with_tasks(db_session, owner)
    monkeypatch.setattr(ai_client, "ai_available", lambda: True)
    stub = lambda *a, **k: {"days": [{"day": 1, "note": "", "task_ids": [t.id for t in tasks]}]}  # noqa: E731
    monkeypatch.setattr(ai_client, "generate_json", stub)
    _patch_imported_names(monkeypatch, _BOUND_NAME_MODULES, "ai_available", lambda: True)
    _patch_imported_names(monkeypatch, _BOUND_NAME_MODULES, "generate_json", stub)
    schedule = roadmap_schedule.build_schedule(
        db_session, plan, mode="ai_instruction", instruction="weekday evenings only",
    )
    assert schedule["engine"] == "ai"
    assert _kinds(db_session) == ["plan"]


def test_learning_plan_budget_spent_is_deterministic(db_session, no_model, cap_spent):
    from app.services.kb import learning_planner

    owner = _owner_id(db_session)
    plan = LearningPlan(user_id=owner, goal="Learn biology", status="discovered")
    db_session.add(plan)
    db_session.commit()
    sources = [{
        "resource_id": "r1", "section": "Intro", "path_id": "bio", "path_title": "Biology", "path_difficulty": "easy",
        "title": "Cells course", "url": "https://example.com/cells", "resource_type": "course",
        "difficulty": "easy", "crawl_status": "ok",
    }]
    payload, engine = learning_planner._build_layer2(db_session, plan, sources, [], [], {})
    assert engine == "deterministic"
    assert payload.get("phases") is not None
    assert no_model == []
    assert _kinds(db_session) == []
