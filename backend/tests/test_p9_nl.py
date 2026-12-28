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
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.config import settings
from app.database import Base
from app.models import (
    Course,
    Exam,
    KbDocument,
    KbGenerationLog,
    LearningPlan,
    LearningTask,
    SubjectProfile,
    Task,
    Topic,
    User,
    WorkflowRun,
    WorkflowStep,
)
from app.models.kb.autonomy import ActionAudit, Approval, AutomationRule
from app.services import ai_client
from app.services.autonomy import executor, nl, policy, registry, runs
from app.services.autonomy.workflows import WORKFLOW_BY_KEY, WORKFLOWS
from app.services.kb import budget as budget_service
from app.services.kb import context as context_service
from app.services.kb.day_window import local_today
from app.services.kb.pipeline import re_chunk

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


# ===========================================================================
# P9-E part 2: full NL pipeline, steps 1-7 (PHASE9 §2.8; Gate 1, Gate 6)
# ===========================================================================

#: Gate 6 tallies from the six example-command pipeline runs below.
_NL_GATE6: list[dict] = []


def _prepare_rule(db, uid: int, workflow_key: str, max_level: int = 2) -> None:
    scope = f"workflow:{workflow_key}"
    row = (
        db.query(AutomationRule)
        .filter(AutomationRule.user_id == uid, AutomationRule.scope == scope)
        .first()
    )
    if row is None:
        db.add(AutomationRule(user_id=uid, scope=scope, enabled=True, max_level=max_level))
    else:
        row.enabled = True
        row.max_level = max_level
    db.commit()


def _complete_seed_tasks(db, uid: int) -> None:
    db.query(Task).filter(Task.user_id == uid, Task.status != "Completed").update(
        {"status": "Completed"}, synchronize_session=False
    )
    db.commit()


def _seed_for_workflow(db, uid: int, workflow_key: str) -> None:
    """Minimal owner state a workflow's fixed template needs to run with a model off."""
    _complete_seed_tasks(db, uid)
    if workflow_key == "daily_startup":
        _prepare_rule(db, uid, workflow_key, 2)
        db.add(Task(user_id=uid, title="NL daily task", due_date=local_today(), status="Not started", priority_tag="High"))
        db.commit()
    elif workflow_key == "missed_task_recovery":
        _prepare_rule(db, uid, workflow_key, 2)
        db.add(
            Task(
                user_id=uid,
                title="NL overdue task",
                due_date=local_today() - timedelta(days=2),
                status="Not started",
                priority_tag="High",
            )
        )
        db.commit()
    elif workflow_key == "adaptive_study_planning":
        _prepare_rule(db, uid, workflow_key, 2)
        plan = LearningPlan(user_id=uid, goal="NL adaptive plan", status="generated", plan_json="{}")
        db.add(plan)
        db.flush()
        db.add(
            LearningTask(
                plan_id=plan.id,
                user_id=uid,
                phase=1,
                sort_order=0,
                title="NL adaptive task",
                est_time="30 min",
                done=False,
            )
        )
        db.commit()
    elif workflow_key == "exam_preparation":
        _prepare_rule(db, uid, workflow_key, 2)
        today = local_today()
        subject_id = 701
        course = Course(title="NL exam course", user_id=uid, curriculum_subject_id=subject_id)
        db.add(course)
        db.flush()
        db.add(
            SubjectProfile(
                user_id=uid,
                curriculum_subject_id=subject_id,
                status="confirmed",
                parsed_json=json.dumps(
                    {
                        "title": "NL syllabus",
                        "units": [
                            {"title": "U1", "deadlines": [(today + timedelta(days=10)).isoformat()]}
                        ],
                    }
                ),
            )
        )
        db.add(
            Topic(
                user_id=uid,
                subject_id=subject_id,
                name="NL exam topic",
                normalized_name="nl exam topic",
                status="confirmed",
                difficulty="H",
                first_pass_mins=30,
            )
        )
        db.add(
            Exam(
                title="NL exam",
                course_id=course.id,
                date=today + timedelta(days=10),
                status="Not started",
            )
        )
        db.commit()
    elif workflow_key == "weekly_review":
        _prepare_rule(db, uid, workflow_key, 1)
    elif workflow_key == "second_brain_research":
        _prepare_rule(db, uid, workflow_key, 2)
        doc = KbDocument(
            user_id=uid,
            title="NL research notes",
            doc_type="md",
            status="unchanged",
            extracted_text="Research notes about neural networks and their training dynamics.",
            char_count=66,
        )
        db.add(doc)
        db.commit()
        re_chunk(db, doc)
        db.commit()
    else:  # pragma: no cover - parametrized only over the six frozen workflows
        raise AssertionError(workflow_key)


def _spy_nl_execution(monkeypatch) -> dict:
    calls = {"execute_run": 0, "invokes": []}
    original_execute = executor.execute_run

    def spy_execute(db, run_id, **kwargs):
        calls["execute_run"] += 1
        return original_execute(db, run_id, **kwargs)

    original_invoke = policy.invoke_tool

    def spy_invoke(db, ctx, name, inputs=None):
        calls["invokes"].append((ctx.run_id, ctx.step_id, name, ctx.workflow_key))
        return original_invoke(db, ctx, name, inputs)

    monkeypatch.setattr(executor, "execute_run", spy_execute)
    monkeypatch.setattr(policy, "invoke_tool", spy_invoke)
    return calls


def _approve_and_resume_pending(db, uid: int, run_id: int) -> list[int]:
    rows = (
        db.query(Approval)
        .filter(Approval.run_id == run_id, Approval.status == "pending")
        .order_by(Approval.id.asc())
        .populate_existing()
        .all()
    )
    assert rows, "run awaits approval without a pending approval row"
    granted = []
    for row in rows:
        data = policy.approve_approval(
            db, uid, approval_id=int(row.id), inputs_hash=row.inputs_hash
        )
        assert data["ok"] is True
        granted.append(int(data["approval_id"]))
    runs.resume(db, uid, run_id, dispatch=True)
    return granted


def _drive_nl_run(db, uid: int, run_id: int, *, max_rounds: int = 30):
    for _ in range(max_rounds):
        run = runs.get_run(db, run_id)
        assert run is not None
        if run.status == "awaiting_approval":
            _approve_and_resume_pending(db, uid, run_id)
            continue
        if run.status in ("queued", "planning"):
            runs.start_run(db, run_id, user_id=uid, dispatch=True)
            continue
        break
    run = runs.get_run(db, run_id)
    assert run is not None
    return run


#: The six spec example commands plus one exam paraphrase (the examples alone do not
#: include an exam command; part 1 noted 3 exam paraphrases in the 20-paraphrase fixture).
PIPELINE_CASES: tuple[tuple[str, str], ...] = EXAMPLE_CASES + (
    ("Help me prepare for my exam", "exam_preparation"),
)


@pytest.mark.parametrize(
    "text, expected_workflow",
    PIPELINE_CASES,
    ids=[f"{i}-{key}" for i, (_text, key) in enumerate(PIPELINE_CASES)],
)
def test_nl_pipeline_example_starts_through_executor_and_verifies(
    db_session, monkeypatch, text, expected_workflow
):
    """Each of the six example commands runs steps 1-7 end to end through executor."""
    db = db_session
    uid = _uid(db)
    _seed_for_workflow(db, uid, expected_workflow)
    calls = _spy_nl_execution(monkeypatch)

    result = nl.run_nl_pipeline(db, uid, text)
    assert result["ok"] is True and result["error"] is None
    assert result["intent"]["workflow_key"] == expected_workflow
    assert result["intent"]["source"] == "deterministic"
    assert result["run_id"] is not None
    assert calls["execute_run"] >= 1, "NL request must start its run through executor"

    # step 3 context snapshot with provenance, freshness and per-section status
    context = result["context"]
    assert context is not None and context["section_count"] > 0
    assert "context.build_bundle" in context["provenance"]
    for info in context["sections"].values():
        assert {"status", "available", "empty", "item_count", "as_of", "freshness", "source_refs"} <= set(info)
    # step 4 plan: fixed template tools, levels from the registry
    template = WORKFLOW_BY_KEY[expected_workflow]
    plan_tools = [step["tool"] for step in result["plan"]["steps"]]
    assert plan_tools[: len(template.steps)] == list(template.tool_names()) or (
        plan_tools == list(template.tool_names())
    )
    for step in result["plan"]["steps"]:
        assert step["level"] == int(registry.get(step["tool"]).level)
    assert result["status"] in ("awaiting_approval", "completed")
    # step 5: a plan with L2 steps stops at awaiting_approval with pending approvals
    if any(step.level >= 2 for step in template.steps):
        assert result["status"] == "awaiting_approval"
        assert result["approvals_needed"], "L2 plans must expose the pending approvals"
    # step 6: every tool invocation is bound to the run and a workflow_steps row
    assert calls["invokes"]
    for run_id, step_id, tool_name, wf_key in calls["invokes"]:
        assert run_id == result["run_id"] and step_id is not None
        assert wf_key == expected_workflow and tool_name in registry.tool_names()

    # step 7: drive approvals to a terminal status and verify the report
    final = _drive_nl_run(db, uid, result["run_id"])
    assert final.status == "completed", (expected_workflow, final.status, final.error_code)
    report = nl.report_for_run(db, result["run_id"])
    assert report is not None and report["terminal"] is True
    assert report["status"] == "completed"
    assert report["hallucinated_completion"] is False
    assert report["all_mutating_verified"] is True
    assert report["mutating_steps"] == report["verified_mutating_steps"]
    for item in report["steps"]:
        assert item["status"] == "completed"
        assert item["verified"] is not None and item["verified"]["ok"] is True
        assert item["evidence_ids"]["audit_ids"], item
    assert [item["tool"] for item in report["steps"]] == plan_tools
    assert db.query(KbGenerationLog).filter_by(user_id=uid, kind="workflow").count() == 0
    request_run = runs.get_run(db, result["run_id"])
    assert request_run.request_text == text
    _NL_GATE6.append(
        {
            "workflow": expected_workflow,
            "status": final.status,
            "mutating": report["mutating_steps"],
            "verified": report["verified_mutating_steps"],
            "hallucinated": report["hallucinated_completion"],
        }
    )


def test_gate6_pipeline_summary_verify_and_hallucinated_completion_rates():
    """Gate 6 totals across the pipeline runs (run the whole module)."""
    if not _NL_GATE6:
        pytest.skip("aggregate evidence: run the whole test_p9_nl.py module")
    assert len(_NL_GATE6) == len(PIPELINE_CASES), "run the whole test_p9_nl.py module"
    assert {row["workflow"] for row in _NL_GATE6} == set(registry.WORKFLOW_KEYS)
    mutating = sum(row["mutating"] for row in _NL_GATE6)
    verified = sum(row["verified"] for row in _NL_GATE6)
    assert mutating > 0
    assert verified == mutating, f"{verified}/{mutating} mutating actions carry a verify result"
    completed = [row for row in _NL_GATE6 if row["status"] == "completed"]
    assert len(completed) == len(_NL_GATE6)
    hallucinated = sum(1 for row in _NL_GATE6 if row["hallucinated"])
    assert hallucinated == 0, "hallucinated-completion rate must be 0%"
    print(
        f"\nP9-E Gate 6: {verified}/{mutating} mutating actions verified; "
        f"{hallucinated}/{len(_NL_GATE6)} hallucinated completions"
    )


def test_nl_start_run_matches_frozen_p9f_router_interface(db_session, monkeypatch):
    """P9-F calls nl.start_run(db, uid, workflow_key, params, request_text=..., now=...)."""
    from datetime import datetime, timezone

    db = db_session
    uid = _uid(db)
    _seed_for_workflow(db, uid, "daily_startup")
    calls = _spy_nl_execution(monkeypatch)
    fixed_now = datetime(2031, 1, 2, 3, 4, 5, tzinfo=timezone.utc)
    runs_before = db.query(WorkflowRun).count()
    # invalid workflow / invalid params (incl. a supplied level) raise ValueError (router 422)
    with pytest.raises(ValueError):
        nl.start_run(db, uid, "bogus_workflow", {})
    with pytest.raises(ValueError):
        nl.start_run(db, uid, "daily_startup", {"level": 3})
    with pytest.raises(ValueError):
        nl.start_run(db, uid, "daily_startup", {"date": "not-a-date"})
    assert db.query(WorkflowRun).count() == runs_before

    run = nl.start_run(
        db, uid, "daily_startup", {}, request_text="Plan my day", now=fixed_now
    )
    assert isinstance(run, WorkflowRun)
    assert run.workflow_key == "daily_startup" and run.trigger == "user"
    assert run.request_text == "Plan my day"
    assert run.created_at is not None and run.created_at.year == 2031
    assert run.status == "awaiting_approval"
    # the fixed template plan was written through runs.create_run, not a model plan
    plan = json.loads(run.plan_json)
    assert [step["tool"] for step in plan] == [
        "context.bundle",
        "recommendations.list",
        "plan.propose_day",
        "plan.apply_day",
    ]
    assert [step.tool for step in db.query(WorkflowStep).filter_by(run_id=run.id).order_by(WorkflowStep.ordinal.asc()).all()] == [step["tool"] for step in plan]
    assert calls["execute_run"] >= 1, "start_run must dispatch through executor.execute_run for the run"
    assert calls["invokes"] and all(
        rid == int(run.id) and sid is not None for rid, sid, _tool, _wf in calls["invokes"]
    )
    final = _drive_nl_run(db, uid, int(run.id))
    assert final.status == "completed"
    report = nl.report_for_run(db, int(run.id))
    assert report is not None
    assert report["all_mutating_verified"] is True
    assert report["terminal"] is True


def test_nl_pipeline_context_unavailable_is_not_empty(db_session, monkeypatch):
    """Step 3: an unreadable section stays unavailable and is distinct from empty."""
    db = db_session
    uid = _uid(db)
    original_builders = context_service.SOURCE_BUILDERS

    def broken(db_, user_id):
        raise RuntimeError("simulated source outage")

    patched = tuple(
        (name, broken if name == "notes" else builder) for name, builder in original_builders
    )
    monkeypatch.setattr(context_service, "SOURCE_BUILDERS", patched)
    snapshot = nl.build_context_snapshot(db, uid)
    sections = snapshot["sections"]
    assert sections["notes"]["status"] == "unavailable"
    assert sections["notes"]["available"] is False
    assert sections["notes"]["empty"] is False
    assert sections["notes"]["item_count"] == 0
    assert "notes" in snapshot["unavailable_sections"]
    assert "notes" not in snapshot["empty_sections"]
    empty_names = [name for name, info in sections.items() if info["status"] == "empty"]
    assert empty_names, "the seeded DB must have at least one known-empty section"
    empty = sections[empty_names[0]]
    assert empty["status"] == "empty" and empty["available"] is True and empty["empty"] is True
    assert empty_names[0] in snapshot["empty_sections"]
    assert set(empty_names).isdisjoint(set(snapshot["unavailable_sections"]))
    assert "provenance" in snapshot and "freshness" in empty and "as_of" in empty


def test_nl_pipeline_model_intent_metered_validated_and_rejected(db_session, monkeypatch):
    """Step 2: only {workflow_key, params}; metered under `workflow`; rejected is not a plan."""
    db = db_session
    uid = _uid(db)
    _seed_for_workflow(db, uid, "daily_startup")
    order: list[tuple] = []

    def fake_allows(db_, user_id, amount=1):
        order.append(("budget_allows", user_id))
        return True

    def fake_record(db_, user_id, kind):
        order.append(("record_generation", user_id, kind))
        db.add(KbGenerationLog(user_id=user_id, kind=kind))
        db.flush()

    def good_generator(prompt: str) -> str:
        order.append(("mock_model", prompt))
        return json.dumps({"workflow_key": "daily_startup", "params": {}})

    def provider_spy(*args, **kwargs):
        raise AssertionError("the injected generator must be used, not the provider")

    monkeypatch.setattr(budget_service, "budget_allows", fake_allows)
    monkeypatch.setattr(budget_service, "record_generation", fake_record)
    monkeypatch.setattr(nl.ai_client, "generate", provider_spy)

    result = nl.run_nl_pipeline(
        db, uid, "please arrange something vague and unusual", generator=good_generator
    )
    assert result["ok"] is True
    assert result["intent"]["source"] == "model"
    assert result["intent"]["workflow_key"] == "daily_startup"
    assert result["run_id"] is not None
    assert [item[0] for item in order] == [
        "budget_allows",
        "mock_model",
        "record_generation",
    ]
    assert order[2][1] == uid and order[2][2] == "workflow"
    assert db.query(KbGenerationLog).filter_by(user_id=uid, kind="workflow").count() == 1
    _drive_nl_run(db, uid, result["run_id"])

    # model output outside the closed enum / shape is rejected, spends budget, writes no run
    before_runs = db.query(WorkflowRun).count()
    before_steps = db.query(WorkflowStep).count()
    order.clear()

    def bad_generator(prompt: str) -> str:
        order.append(("mock_model", prompt))
        return json.dumps({"workflow_key": "settings.write", "params": {}, "level": 3})

    rejected = nl.run_nl_pipeline(
        db, uid, "another vague request that does not match", generator=bad_generator
    )
    assert rejected["ok"] is False and rejected["run_id"] is None
    assert rejected["error"]["reason"] == "intent_rejected"
    assert rejected["error"]["detail"] == "unexpected_keys"
    assert [item[0] for item in order] == [
        "budget_allows",
        "mock_model",
        "record_generation",
    ]
    assert db.query(WorkflowRun).count() == before_runs
    assert db.query(WorkflowStep).count() == before_steps

    # an enum-valid but unknown workflow key is rejected too (closed enum)
    order.clear()

    def enum_bad_generator(prompt: str) -> str:
        order.append(("mock_model", prompt))
        return json.dumps({"workflow_key": "delete_everything", "params": {}})

    rejected_enum = nl.run_nl_pipeline(
        db, uid, "yet another unmatched request", generator=enum_bad_generator
    )
    assert rejected_enum["ok"] is False
    assert rejected_enum["error"]["detail"] == "workflow_not_allowed"
    assert db.query(WorkflowRun).count() == before_runs

    # off without a provider and no injection: unmatched text is a clean refusal, no spend
    order.clear()
    no_provider = nl.run_nl_pipeline(db, uid, "unmatched text with no provider available")
    assert no_provider["ok"] is False and no_provider["run_id"] is None
    assert no_provider["error"]["reason"] == "no_matching_workflow"
    assert order == []
    assert db.query(WorkflowRun).count() == before_runs


def test_nl_pipeline_deterministic_path_zero_model_calls_and_zero_meter(db_session, monkeypatch):
    db = db_session
    uid = _uid(db)
    _seed_for_workflow(db, uid, "daily_startup")
    calls = {"allows": 0, "record": 0, "generate": 0}

    def fake_allows(db_, user_id, amount=1):
        calls["allows"] += 1
        return True

    def fake_record(db_, user_id, kind):
        calls["record"] += 1

    def fake_generate(*args, **kwargs):
        calls["generate"] += 1
        raise AssertionError("deterministic match must not call the model")

    monkeypatch.setattr(budget_service, "budget_allows", fake_allows)
    monkeypatch.setattr(budget_service, "record_generation", fake_record)
    monkeypatch.setattr(nl.ai_client, "generate", fake_generate)
    result = nl.run_nl_pipeline(db, uid, "Plan my day")
    assert result["ok"] is True and result["intent"]["source"] == "deterministic"
    assert calls == {"allows": 0, "record": 0, "generate": 0}
    assert db.query(KbGenerationLog).filter_by(user_id=uid, kind="workflow").count() == 0


def test_nl_pipeline_planning_failure_reports_error_and_writes_no_run(db_session):
    db = db_session
    uid = _uid(db)
    before_runs = db.query(WorkflowRun).count()
    # no learning plan exists -> adaptive workflow cannot be planned; clear error, no run
    adaptive = nl.run_nl_pipeline(db, uid, "Find the topics I need to revise")
    assert adaptive["ok"] is False and adaptive["run_id"] is None
    assert adaptive["intent"]["workflow_key"] == "adaptive_study_planning"
    assert adaptive["error"]["reason"] == "planning_failed"
    assert adaptive["error"]["detail"] == "learning_plan_not_found"
    assert adaptive["context"] is not None
    # no notes exist -> research workflow cannot be planned
    research = nl.run_nl_pipeline(db, uid, "Organize my research notes")
    assert research["ok"] is False and research["error"]["detail"] == "no_notes"
    # empty text / unmatched without a model are clean refusals
    assert nl.run_nl_pipeline(db, uid, "   ")["error"]["reason"] == "empty_request"
    assert nl.run_nl_pipeline(db, uid, "zzzz unmatched qqqq", allow_model=False)["error"]["reason"] == "no_matching_workflow"
    assert db.query(WorkflowRun).count() == before_runs
    assert db.query(WorkflowStep).count() == 0


# ---------------------------------------------------------------------------
# F1: model-intent metering commits before the run unit (real record_generation)
# ---------------------------------------------------------------------------


def _f1_file_db(tmp_path, name: str):
    """File-backed SQLite DB with one owner row (the request session is closed/rolled back)."""
    engine = create_engine(
        f"sqlite:///{tmp_path / (name + '.db')}",
        connect_args={"check_same_thread": False, "timeout": 30},
    )
    Base.metadata.create_all(bind=engine)
    Session = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    seed = Session()
    owner = User(name="owner", email="owner@f1.local", password_hash="x", role="student")
    seed.add(owner)
    seed.flush()
    uid = int(owner.id)
    seed.commit()
    seed.close()
    return engine, Session, uid


def test_f1_nl_pipeline_model_intent_persists_run_and_meter_after_session_closes(tmp_path):
    """F1: the real record_generation row and the run survive the request session close."""
    engine, Session, uid = _f1_file_db(tmp_path, "f1-pipeline")
    seed = Session()
    _prepare_rule(seed, uid, "daily_startup", 2)
    seed.add(
        Task(
            user_id=uid,
            title="F1 pipeline task",
            due_date=local_today(),
            status="Not started",
            priority_tag="High",
        )
    )
    seed.commit()
    seed.close()

    db = Session()
    try:
        result = nl.run_nl_pipeline(
            db,
            uid,
            "please arrange something vague and unusual",
            generator=lambda prompt: _model_payload("daily_startup", {}),
        )
        assert result["ok"] is True, result
        run_id = result["run_id"]
        assert run_id is not None
    finally:
        db.close()  # closes the request session; any uncommitted transaction rolls back

    check = Session()
    try:
        run = check.get(WorkflowRun, run_id)
        assert run is not None, "the run must be committed before the session closes (F1)"
        assert run.workflow_key == "daily_startup"
        meter = (
            check.query(KbGenerationLog)
            .filter_by(user_id=uid, kind="workflow")
            .all()
        )
        assert len(meter) == 1, "the workflow generation row must be durable (F1)"
    finally:
        check.close()
        engine.dispose()


def test_f1_rejected_model_output_leaves_metered_generation_row_durable(tmp_path):
    """F1: a spent model call still counts when the model output is rejected."""
    engine, Session, uid = _f1_file_db(tmp_path, "f1-rejected")
    seed = Session()
    _prepare_rule(seed, uid, "daily_startup", 2)
    seed.commit()
    seed.close()

    def bad_generator(prompt: str) -> str:
        return json.dumps({"workflow_key": "settings.write", "params": {}, "level": 3})

    db = Session()
    try:
        result = nl.run_nl_pipeline(
            db, uid, "another vague request that does not match", generator=bad_generator
        )
        assert result["ok"] is False and result["run_id"] is None
        assert result["error"]["reason"] == "intent_rejected"
    finally:
        db.close()

    check = Session()
    try:
        assert (
            check.query(KbGenerationLog).filter_by(user_id=uid, kind="workflow").count() == 1
        ), "the rejected call still spent a model call and must stay metered (F1)"
        assert check.query(WorkflowRun).count() == 0
        assert check.query(WorkflowStep).count() == 0
    finally:
        check.close()
        engine.dispose()
