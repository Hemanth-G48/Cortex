"""Phase 9 P9-E part 1: deterministic NL intent table and closed-enum model intent (PHASE9 §2.8, §3.4; Gate 6).

Focused tests only; no network (``AI_ENABLED`` off + ``KB_LOCAL_ONLY`` on per
test, R9; the model path is mocked). The real ``backend/student_os.db`` is
never opened (``db_session`` fixture is the hermetic in-memory test DB).

Covered:
- the six example commands map to the right workflow through the deterministic
  table (Gate 6: deterministic, no model call, nothing metered);
- the fixture set of 20 paraphrases maps at the right workflow (>= 95% Gate 6);
- deterministic parameter extraction (date/tomorrow, horizon_days, subject_id,
  exam_id, task_ids, note_ids, query);
- model output outside the closed enum / with extra keys / invalid params is
  rejected (mocked model, no network);
- model output is data, never a plan (no step/tool/level field exists);
- the mock model path meters the ``workflow`` budget kind (``budget_allows``
  before, ``record_generation`` after) and the deterministic path meters nothing;
- the model path is off when no provider is available and ``allow_model=False``.
"""

from __future__ import annotations

import dataclasses
import json
from datetime import timedelta

import pytest

from app.config import settings
from app.models import KbGenerationLog, User, WorkflowRun, WorkflowStep
from app.services import ai_client
from app.services.autonomy import nl, registry
from app.services.autonomy.workflows import WORKFLOW_BY_KEY, WORKFLOWS
from app.services.kb import budget as budget_service
from app.services.kb.day_window import local_today

EXAMPLE_CASES: tuple[tuple[str, str], ...] = tuple(nl.EXAMPLES)

#: Fixture set of 20 paraphrases covering all six workflows (Gate 6 >= 95%).
PARAPHRASES: tuple[tuple[str, str], ...] = (
    ("Help me plan today", "daily_startup"),
    ("What's my plan for today?", "daily_startup"),
    ("Build my daily schedule", "daily_startup"),
    ("Which tasks are overdue?", "missed_task_recovery"),
    ("Show me my overdue tasks", "missed_task_recovery"),
    ("Reschedule the tasks I missed", "missed_task_recovery"),
    ("I fell behind on my work — what should I move?", "missed_task_recovery"),
    ("Build a study plan for physics", "adaptive_study_planning"),
    ("Create a study schedule for the next 14 days", "adaptive_study_planning"),
    ("Which topics should I revise?", "adaptive_study_planning"),
    ("Update my study schedule after my quiz", "adaptive_study_planning"),
    ("Help me prepare for my exam", "exam_preparation"),
    ("Build my exam prep plan for subject 4", "exam_preparation"),
    ("Prepare me for exam 3", "exam_preparation"),
    ("Run my weekly review", "weekly_review"),
    ("How did my week go?", "weekly_review"),
    ("Do my end-of-week review", "weekly_review"),
    ("Summarize and organize my notes", "second_brain_research"),
    ("Search my notes about photosynthesis", "second_brain_research"),
    ("What do my research notes say about neural networks?", "second_brain_research"),
)


@pytest.fixture(autouse=True)
def _no_outbound(monkeypatch):
    """No outbound model/Google call in any P9-E test (KB_LOCAL_ONLY + AI_ENABLED off)."""
    monkeypatch.setattr(settings, "AI_ENABLED", False)
    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", True)


def _uid(db) -> int:
    owner = db.query(User).order_by(User.id).first()
    assert owner is not None
    return owner.id


def _model_payload(workflow_key: str = "daily_startup", params: dict | None = None) -> str:
    return json.dumps({"workflow_key": workflow_key, "params": params or {}})


# ---------------------------------------------------------------------------
# Deterministic table (Gate 6, step 1)
# ---------------------------------------------------------------------------


def test_six_example_commands_map_to_expected_workflows_deterministically():
    assert len(EXAMPLE_CASES) == 6
    for text, expected in EXAMPLE_CASES:
        result = nl.match_deterministic(text)
        assert result is not None, text
        assert result.source == "deterministic", text
        assert result.workflow_key == expected, (text, result.workflow_key, expected)
        template = WORKFLOW_BY_KEY[expected]
        revalidated = template.params_model.model_validate(result.params)
        assert result.params == revalidated.model_dump(mode="json")


def test_twenty_paraphrases_and_combined_gate6_accuracy():
    assert len(PARAPHRASES) == 20
    example_correct = 0
    for text, expected in EXAMPLE_CASES:
        result = nl.match_deterministic(text)
        if result is not None and result.workflow_key == expected:
            example_correct += 1
    paraphrase_correct = 0
    for text, expected in PARAPHRASES:
        result = nl.match_deterministic(text)
        if result is not None and result.workflow_key == expected:
            paraphrase_correct += 1
    total = len(EXAMPLE_CASES) + len(PARAPHRASES)
    accuracy = (example_correct + paraphrase_correct) / total
    assert example_correct == 6, f"{example_correct}/6 example commands"
    assert paraphrase_correct >= 0.95 * len(PARAPHRASES), (
        f"{paraphrase_correct}/{len(PARAPHRASES)} paraphrases"
    )
    assert accuracy >= 0.95, f"{example_correct + paraphrase_correct}/{total} = {accuracy:.3f}"


def test_deterministic_parameter_extraction():
    tomorrow = (local_today() + timedelta(days=1)).isoformat()
    cases = [
        ("Plan my day for tomorrow", "daily_startup", "date", tomorrow),
        (
            "Create a study schedule for the next 14 days",
            "adaptive_study_planning",
            "horizon_days",
            14,
        ),
        (
            "Build my exam prep plan for subject 4",
            "exam_preparation",
            "subject_id",
            4,
        ),
        ("Prepare me for exam 3", "exam_preparation", "exam_id", 3),
        (
            "Search my notes about photosynthesis",
            "second_brain_research",
            "query",
            "photosynthesis",
        ),
        (
            "What do my research notes say about neural networks?",
            "second_brain_research",
            "query",
            "neural networks",
        ),
    ]
    for text, expected_workflow, field, expected_value in cases:
        result = nl.match_deterministic(text)
        assert result is not None, text
        assert result.workflow_key == expected_workflow, text
        assert result.params[field] == expected_value, (text, result.params)
    # untouched defaults when nothing was named
    plain = nl.match_deterministic("Plan my day")
    assert plain is not None and plain.params["date"] is None
    daily_tomorrow = nl.match_deterministic("Plan my day for tomorrow")
    assert daily_tomorrow is not None and daily_tomorrow.params["date"] == tomorrow

    tasks = nl.match_deterministic("Reschedule tasks 4 and 7")
    assert tasks is not None and tasks.workflow_key == "missed_task_recovery"
    assert tasks.params["task_ids"] == [4, 7]

    notes = nl.match_deterministic("Organize notes 3 and 5")
    assert notes is not None and notes.workflow_key == "second_brain_research"
    assert notes.params["note_ids"] == [3, 5]


def test_deterministic_path_calls_no_model_and_meters_nothing(db_session, monkeypatch):
    uid = _uid(db_session)
    calls = {"allows": 0, "record": 0, "generate": 0}

    def fake_allows(db, user_id, amount=1):
        calls["allows"] += 1
        return True

    def fake_record(db, user_id, kind):
        calls["record"] += 1

    def fake_generate(*args, **kwargs):
        calls["generate"] += 1
        raise AssertionError("the model must not be called when the table matched")

    monkeypatch.setattr(budget_service, "budget_allows", fake_allows)
    monkeypatch.setattr(budget_service, "record_generation", fake_record)
    # even with a provider 'available', deterministic matches never reach step 2
    monkeypatch.setattr(nl.ai_client, "ai_available", lambda: True)
    monkeypatch.setattr(nl.ai_client, "generate", fake_generate)

    for text, expected in EXAMPLE_CASES:
        result = nl.classify_intent(db_session, uid, text)
        assert result is not None, text
        assert result.source == "deterministic"
        assert result.workflow_key == expected, text
    for text, expected in PARAPHRASES:
        result = nl.classify_intent(db_session, uid, text)
        assert result is not None and result.workflow_key == expected, text

    assert calls == {"allows": 0, "record": 0, "generate": 0}
    assert (
        db_session.query(KbGenerationLog)
        .filter(KbGenerationLog.user_id == uid)
        .count()
        == 0
    )


# ---------------------------------------------------------------------------
# Closed-enum model intent (step 2)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "raw, reason",
    [
        (None, "not_an_object"),
        (["daily_startup"], "not_an_object"),
        ("daily_startup", "not_an_object"),
        ({"params": {}}, "missing_workflow_key"),
        ({"workflow_key": "delete_everything", "params": {}}, "workflow_not_allowed"),
        ({"workflow_key": "plan.apply_day", "params": {}}, "workflow_not_allowed"),
        ({"workflow_key": "DAILY_STARTUP", "params": {}}, "workflow_not_allowed"),
        ({"workflow_key": None, "params": {}}, "workflow_not_allowed"),
        (
            {
                "workflow_key": "daily_startup",
                "params": {},
                "steps": [{"tool": "notes.delete", "level": 3}],
            },
            "unexpected_keys",
        ),
        ({"workflow_key": "daily_startup", "params": {}, "level": 3}, "unexpected_keys"),
        ({"workflow_key": "daily_startup", "params": {}, "plan": []}, "unexpected_keys"),
        ({"workflow_key": "daily_startup", "params": []}, "params_not_object"),
        (
            {"workflow_key": "daily_startup", "params": {"date": "not-a-date"}},
            "invalid_params",
        ),
        (
            {"workflow_key": "daily_startup", "params": {"level": 3}},
            "invalid_params",
        ),
        (
            {"workflow_key": "daily_startup", "params": {"tool": "notes.delete"}},
            "invalid_params",
        ),
        (
            {"workflow_key": "exam_preparation", "params": {"exam_id": 0}},
            "invalid_params",
        ),
        (
            {"workflow_key": "missed_task_recovery", "params": {"horizon_days": 99}},
            "invalid_params",
        ),
        (
            {"workflow_key": "weekly_review", "params": {"week": "2000-01-03"}},
            "invalid_params",
        ),
        (
            {"workflow_key": "second_brain_research", "params": {"mode": "magic"}},
            "invalid_params",
        ),
    ],
)
def test_model_output_outside_the_closed_shape_is_rejected(raw, reason):
    with pytest.raises(nl.IntentRejected) as exc:
        nl.validate_model_intent(raw)
    assert exc.value.reason == reason


def test_parse_model_intent_text_rejects_non_json_and_extra_plan_keys():
    for text, reason in (
        (None, "empty_model_output"),
        ("   ", "empty_model_output"),
        ("I will delete all your notes for you.", "invalid_json"),
        (
            '{"workflow_key": "daily_startup", "params": {}, "steps": [{"tool": "x"}]}',
            "unexpected_keys",
        ),
    ):
        with pytest.raises(nl.IntentRejected) as exc:
            nl.parse_model_intent_text(text)
        assert exc.value.reason == reason
    parsed = nl.parse_model_intent_text(_model_payload("weekly_review", {}))
    assert parsed.workflow_key == "weekly_review"
    assert parsed.source == "model"


def test_model_output_is_data_never_a_plan():
    field_names = {field.name for field in dataclasses.fields(nl.IntentResult)}
    assert field_names == {"workflow_key", "params", "source", "matched_rule"}
    assert not (field_names & {"steps", "plan", "tool", "tools", "level", "needs_approval"})

    before = WORKFLOW_BY_KEY["exam_preparation"].tool_names()
    result = nl.validate_model_intent(
        {"workflow_key": "exam_preparation", "params": {"exam_id": 5}}
    )
    after = result.template.tool_names()
    assert before == after == (
        "exam.readiness",
        "exam.prep_draft",
        "exam.materialize_tasks",
        "exam.progress",
    )
    assert result.params == {"exam_id": 5, "subject_id": None}


def test_empty_params_model_output_is_valid_for_every_workflow():
    assert nl.WORKFLOW_ENUM == tuple(t.workflow_key for t in WORKFLOWS)
    for template in WORKFLOWS:
        result = nl.validate_model_intent({"workflow_key": template.workflow_key, "params": {}})
        assert result.workflow_key == template.workflow_key
        assert result.source == "model"
        assert result.params == template.params_model().model_dump(mode="json")


def test_closed_enum_and_budget_kind_match_frozen_registry_and_catalog():
    assert nl.WORKFLOW_ENUM == tuple(t.workflow_key for t in WORKFLOWS)
    assert nl.WORKFLOW_ENUM == registry.WORKFLOW_KEYS
    assert len(nl.WORKFLOW_ENUM) == 6
    assert nl.MODEL_INTENT_KEYS == frozenset({"workflow_key", "params"})
    assert nl.MODEL_INTENT_KIND == "workflow"
    assert "workflow" in budget_service.GEN_KINDS
    assert {rule.workflow_key for rule in nl.DETERMINISTIC_RULES} == set(WORKFLOW_BY_KEY)


# ---------------------------------------------------------------------------
# Optional model path: mocked model, budget meter, provider gate
# ---------------------------------------------------------------------------


def test_mock_model_path_validates_and_meters_budget_before_and_after(
    db_session, monkeypatch
):
    uid = _uid(db_session)
    order: list[tuple] = []

    def fake_allows(db, user_id, amount=1):
        order.append(("budget_allows", user_id))
        return True

    def fake_record(db, user_id, kind):
        order.append(("record_generation", user_id, kind))
        db.add(KbGenerationLog(user_id=user_id, kind=kind))
        db.flush()

    def mock_generator(prompt: str) -> str:
        order.append(("mock_model", prompt))
        return _model_payload("daily_startup", {"date": "2026-12-30"})

    def provider_spy(*args, **kwargs):  # no network: a provider call would fail
        raise AssertionError("the injected mock generator must be used, not the provider")

    monkeypatch.setattr(budget_service, "budget_allows", fake_allows)
    monkeypatch.setattr(budget_service, "record_generation", fake_record)
    monkeypatch.setattr(nl.ai_client, "generate", provider_spy)

    result = nl.model_intent(
        db_session, uid, "Handle my unusual request", generator=mock_generator
    )
    assert result is not None
    assert result.source == "model"
    assert result.workflow_key == "daily_startup"
    assert result.params == {"date": "2026-12-30"}
    assert [item[0] for item in order] == [
        "budget_allows",
        "mock_model",
        "record_generation",
    ]
    assert order[0][1] == uid
    assert order[2][1] == uid and order[2][2] == "workflow"
    prompt = order[1][1]
    assert "Handle my unusual request" in prompt
    for key in nl.WORKFLOW_ENUM:
        assert key in prompt
    assert "untrusted data" in prompt
    assert (
        db_session.query(KbGenerationLog)
        .filter_by(user_id=uid, kind="workflow")
        .count()
        == 1
    )

    # classify_intent reaches the model only when the table did not match
    order.clear()
    routed = nl.classify_intent(
        db_session,
        uid,
        "what is the airspeed velocity of an unladen swallow",
        generator=mock_generator,
    )
    assert routed is not None and routed.source == "model"
    assert [item[0] for item in order] == [
        "budget_allows",
        "mock_model",
        "record_generation",
    ]


def test_model_intent_uses_provider_only_when_available_and_metered(
    db_session, monkeypatch
):
    uid = _uid(db_session)
    order: list[tuple] = []

    def fake_allows(db, user_id, amount=1):
        order.append(("budget_allows",))
        return True

    def fake_record(db, user_id, kind):
        order.append(("record_generation", kind))
        db.add(KbGenerationLog(user_id=user_id, kind=kind))
        db.flush()

    provider_prompts: list[str] = []

    def fake_provider(prompt, **kwargs):
        provider_prompts.append(prompt)
        order.append(("provider",))
        return _model_payload("weekly_review", {})

    monkeypatch.setattr(budget_service, "budget_allows", fake_allows)
    monkeypatch.setattr(budget_service, "record_generation", fake_record)
    monkeypatch.setattr(nl.ai_client, "ai_available", lambda: True)
    monkeypatch.setattr(nl.ai_client, "generate", fake_provider)

    result = nl.model_intent(db_session, uid, "do the thing with the stuff")
    assert result is not None and result.source == "model"
    assert result.workflow_key == "weekly_review"
    assert len(provider_prompts) == 1
    assert [item[0] for item in order] == [
        "budget_allows",
        "provider",
        "record_generation",
    ]
    assert order[2][1] == "workflow"


def test_model_intent_off_without_provider_and_allow_model_false(db_session, monkeypatch):
    uid = _uid(db_session)
    calls = {"allows": 0, "record": 0}

    def fake_allows(db, user_id, amount=1):
        calls["allows"] += 1
        return True

    def fake_record(db, user_id, kind):
        calls["record"] += 1

    monkeypatch.setattr(budget_service, "budget_allows", fake_allows)
    monkeypatch.setattr(budget_service, "record_generation", fake_record)
    assert ai_client.ai_available() is False  # AI_ENABLED=False + KB_LOCAL_ONLY=True

    assert nl.model_intent(db_session, uid, "something completely unmatched") is None
    assert calls == {"allows": 0, "record": 0}
    assert db_session.query(KbGenerationLog).filter_by(user_id=uid).count() == 0

    # allow_model=False: unmatched text never reaches the model path
    assert (
        nl.classify_intent(
            db_session, uid, "something completely unmatched", allow_model=False
        )
        is None
    )
    assert calls == {"allows": 0, "record": 0}
    # deterministic match still works with the model path disabled
    deterministic = nl.classify_intent(db_session, uid, "Plan my day", allow_model=False)
    assert deterministic is not None and deterministic.workflow_key == "daily_startup"


def test_rejected_model_output_spends_budget_but_writes_no_run_or_step(
    db_session, monkeypatch
):
    uid = _uid(db_session)
    order: list[tuple] = []

    def fake_allows(db, user_id, amount=1):
        order.append(("budget_allows",))
        return True

    def fake_record(db, user_id, kind):
        order.append(("record_generation", kind))
        db.add(KbGenerationLog(user_id=user_id, kind=kind))
        db.flush()

    def bad_generator(prompt: str) -> str:
        order.append(("mock_model",))
        return json.dumps(
            {
                "workflow_key": "daily_startup",
                "params": {},
                "steps": [{"tool": "notes.delete", "level": 3}],
            }
        )

    monkeypatch.setattr(budget_service, "budget_allows", fake_allows)
    monkeypatch.setattr(budget_service, "record_generation", fake_record)

    with pytest.raises(nl.IntentRejected) as exc:
        nl.model_intent(db_session, uid, "unusual request", generator=bad_generator)
    assert exc.value.reason == "unexpected_keys"
    # the provider call happened (tokens spent), so the meter records once
    assert [item[0] for item in order] == [
        "budget_allows",
        "mock_model",
        "record_generation",
    ]
    # rejected model output never becomes a plan: no run and no step rows
    assert db_session.query(WorkflowRun).count() == 0
    assert db_session.query(WorkflowStep).count() == 0
